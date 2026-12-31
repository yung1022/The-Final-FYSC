// Keep the frontend on its local host and route API requests to Cloudflare.
// OAuth links use the Worker too, while returnTo points back to this frontend.
(function () {
  var workerOrigin = 'https://the-final-fysc-api.curtisyung1022.workers.dev';
  var hostname = window.location.hostname;
  var isLocalHost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
  var apiOrigin = isLocalHost ? window.location.origin : workerOrigin;
  var nativeFetch = window.fetch.bind(window);
  window.FYSC_API_URL = function (path) {
    var rawPath = String(path || '').replace(/^\/+/, '');
    var apiPath = rawPath.startsWith('api/') ? '/' + rawPath : '/api/' + rawPath;
    var url = new URL(apiOrigin + apiPath);
    if (url.pathname === '/api/discord/login' && apiOrigin === workerOrigin) {
      url.searchParams.set('returnTo', window.location.pathname + window.location.search);
    }
    return url.toString();
  };

  // Keep production API traffic on the Worker. Local development uses its
  // own same-origin API routes without a discovery request.
  window.fetch = function (input, options) {
    var requestUrl = input instanceof Request
      ? new URL(input.url)
      : new URL(String(input), window.location.href);
    var isApiPath = requestUrl.pathname === '/api' || requestUrl.pathname.startsWith('/api/');
    if (!isApiPath || isLocalHost) return nativeFetch(input, options);
    var workerUrl = workerOrigin + requestUrl.pathname + requestUrl.search;
    if (requestUrl.pathname === '/api/discord/login') {
      var loginUrl = new URL(workerUrl);
      loginUrl.searchParams.set('returnTo', window.location.pathname + window.location.search);
      workerUrl = loginUrl.toString();
    }
    return nativeFetch(input instanceof Request ? new Request(workerUrl, input) : workerUrl, options);
  };

  // OAuth returns with a one-minute signed token in the fragment. Fragments are
  // not sent in HTTP requests/referrers; keep it only in first-party storage.
  var hash = new URLSearchParams(window.location.hash.slice(1));
  var sessionToken = hash.get('fysc_session');
  var sessionReturnTo = hash.get('returnTo') || window.location.pathname;
  if (sessionToken) {
    try { window.localStorage.setItem('fysc_worker_session', sessionToken); } catch (_) {}
    hash.delete('fysc_session');
    hash.delete('returnTo');
    var cleanHash = hash.toString();
    window.history.replaceState(null, '', window.location.pathname + window.location.search + (cleanHash ? '#' + cleanHash : ''));
    if (sessionReturnTo !== window.location.pathname && sessionReturnTo.startsWith('/') && !sessionReturnTo.startsWith('//')) {
      window.location.replace(sessionReturnTo);
    }
  }

  // Paths that need the Discord session on a GET. Everything else is public,
  // and skipping the Authorization header on public GETs avoids the CORS
  // preflight (OPTIONS 204) the custom header would otherwise trigger.
  var AUTH_GET_PATHS = /^\/api\/(discord\/me|connect\/generate|leaderboard\/nationality|daily-fysc\/admin|daily-fysc\/stream-status|traffic)(\?|$)/;

  function fetchWithToken(path, options, token) {
    var requestOptions = Object.assign({}, options || {});
    var headers = new Headers(requestOptions.headers || {});
    var pathOnly = String(path || '').split('?')[0];
    var isAuthGet = /^GET$/i.test(requestOptions.method || 'GET') && AUTH_GET_PATHS.test('/' + String(pathOnly).replace(/^\/+/, ''));
    if (token && (isAuthGet || (requestOptions.method && !/^(GET|HEAD)$/i.test(requestOptions.method)))) {
      headers.set('Authorization', 'Bearer ' + token);
    }
    requestOptions.headers = headers;
    requestOptions.credentials = 'omit';
    return window.fetch(window.FYSC_API_URL(path), requestOptions);
  }

  // Tiny response cache for public GETs: repeated polls (10s battle/leaderboard
  // timers) and page-to-page navigation reuse the last response for a few
  // seconds instead of burning a Worker request each time.
  //
  // A Response body can only be consumed once, so the cache stores the parsed
  // body (not the Response itself) and hands each caller a fresh Response.
  // Returning the same Response to two callers (e.g. overlapping polls on a
  // page) is what made the second `response.json()` throw "body stream already
  // read".
  var GET_CACHE_MS = 5000;
  var getCache = new Map(); // key: path -> { at, promise<entry> }

  function cacheKey(path) {
    return String(path || '');
  }

  // Entry shape: { status, statusText, headers: [[name, value], ...], bodyText }
  // bodyText is captured eagerly (once) so any number of callers can read it.
  function snapshotResponse(response) {
    return response.clone().text().then(function (bodyText) {
      var headers = [];
      response.headers.forEach(function (value, name) {
        headers.push([name, value]);
      });
      return {
        status: response.status,
        statusText: response.statusText,
        headers: headers,
        bodyText: bodyText,
      };
    });
  }

  function responseFromSnapshot(entry) {
    var headers = new Headers();
    entry.headers.forEach(function (pair) {
      try { headers.set(pair[0], pair[1]); } catch (_) {}
    });
    var status = entry.status;
    // Response with a null body is required for statuses that cannot carry one.
    var body = status === 204 || status === 205 || status === 304 ? null : entry.bodyText;
    return new Response(body, {
      status: status,
      statusText: entry.statusText,
      headers: headers,
    });
  }

  window.FYSC_FETCH = function (path, options) {
    var options_ = options || {};
    var method = String(options_.method || 'GET').toUpperCase();
    // Only cache anonymous GETs. Authenticated endpoints (admin, discord/me,
    // nationality, stream-status) must never be served from the short-lived
    // cache — otherwise a GET right after a POST returns the stale pre-POST
    // body and the UI looks like the action never happened.
    var needsAuth = AUTH_GET_PATHS.test('/' + String(path || '').split('?')[0].replace(/^\/+/, ''));
    var isCacheableGet = method === 'GET' && !options_.headers && !needsAuth;

    if (isCacheableGet) {
      var key = cacheKey(path);
      var cached = getCache.get(key);
      if (cached && Date.now() - cached.at < GET_CACHE_MS) {
        return cached.promise.then(function (entry) {
          return responseFromSnapshot(entry);
        });
      }
    }

    var token = null;
    try { token = window.localStorage.getItem('fysc_worker_session'); } catch (_) {}
    var responsePromise = fetchWithToken(path, options_, token).then(function (response) {
      // A 401 here means the stored session is stale. Drop it and retry once
      // as a guest so public endpoints (leaderboard, nationality, odometer,
      // ...) keep working instead of breaking the whole site.
      if (response.status !== 401 || !token) return response;
      try { window.localStorage.removeItem('fysc_worker_session'); } catch (_) {}
      return fetchWithToken(path, options_, null);
    });

    if (!isCacheableGet) {
      return responsePromise;
    }

    // Cache the body text so every caller (including overlapping/duplicate
    // requests) can create its own readable Response.
    var snapshotPromise = responsePromise.then(snapshotResponse);

    getCache.set(cacheKey(path), { at: Date.now(), promise: snapshotPromise });
    return snapshotPromise.then(function (entry) {
      return responseFromSnapshot(entry);
    });
  };
})();
