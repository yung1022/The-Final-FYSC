// Keep the frontend on its local host and route API requests to Cloudflare.
// OAuth links use the Worker too, while returnTo points back to this frontend.
(function () {
  var workerOrigin = 'https://the-final-fysc-api.curtisyung1022.workers.dev';
  // The local sample host (dev-server.py) serves its own /api endpoints AND a
  // sample-only probe the real Worker never serves. The probe runs ASYNC (a
  // synchronous XHR here froze the whole page while the single-threaded dev
  // server worked), and every API fetch simply waits for the decision first.
  var routingReady = null;
  var sampleOrigin = null;
  function detectRouting() {
    if (routingReady) return routingReady;
    // IMPORTANT: probe via nativeFetch — calling window.fetch here would
    // re-enter this shim and recurse until the stack overflows. Absolute
    // URL so the probe never resolves against a cross-origin input. The
    // probe races a 1.5s timeout: if the sample host is slow or unreachable
    // we default to Worker routing instead of stalling every API call.
    var probe = nativeFetch(window.location.origin + '/api/sample-probe', { cache: 'no-store' })
      .then(function (response) {
        if (!response.ok) return null;
        return response.json().catch(function () { return null; });
      })
      .then(function (body) {
        if (body && body.sample === true) sampleOrigin = window.location.origin;
      })
      .catch(function () { /* not the sample host; keep Worker routing */ });
    var timeout = new Promise(function (resolve) { setTimeout(resolve, 1500); });
    routingReady = Promise.race([probe, timeout]);
    return routingReady;
  }
  window.FYSC_API_URL = function (path) {
    var rawPath = String(path || '').replace(/^\/+/, '');
    var apiPath = rawPath.startsWith('api/') ? '/' + rawPath : '/api/' + rawPath;
    var origin = sampleOrigin || workerOrigin;
    var url = new URL(origin + apiPath);
    if (url.pathname === '/api/discord/login' && origin === workerOrigin) {
      url.searchParams.set('returnTo', window.location.pathname + window.location.search);
    }
    return url.toString();
  };

  // Keep even legacy fetch('/api/...') calls on the routed origin, rather than
  // falling through to a Vercel function or another same-origin API handler.
  var nativeFetch = window.fetch.bind(window);
  window.fetch = function (input, options) {
    var requestUrl = input instanceof Request
      ? new URL(input.url)
      : new URL(String(input), window.location.href);
    var isApiPath = requestUrl.pathname === '/api' || requestUrl.pathname.startsWith('/api/');
    if (!isApiPath) return nativeFetch(input, options);
    // Wait for the async probe, then route: same-origin on the sample host,
    // Worker everywhere else.
    return detectRouting().then(function () {
      if (sampleOrigin) {
        // Sample host: every API request lands here, regardless of which
        // origin the caller named.
        if (requestUrl.origin === sampleOrigin) return nativeFetch(input, options);
        var sampleUrl = sampleOrigin + requestUrl.pathname + requestUrl.search;
        return nativeFetch(input instanceof Request ? new Request(sampleUrl, input) : sampleUrl, options);
      }
      var workerUrl = workerOrigin + requestUrl.pathname + requestUrl.search;
      if (requestUrl.pathname === '/api/discord/login' && requestUrl.origin !== workerOrigin) {
        var loginUrl = new URL(workerUrl);
        loginUrl.searchParams.set('returnTo', window.location.pathname + window.location.search);
        workerUrl = loginUrl.toString();
      }
      return nativeFetch(input instanceof Request ? new Request(workerUrl, input) : workerUrl, options);
    });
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
  var AUTH_GET_PATHS = /^\/api\/(discord\/me|connect\/generate|leaderboard\/nationality)(\?|$)/;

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
  var GET_CACHE_MS = 5000;
  var getCache = new Map(); // key: path -> { at, promise }

  function cacheKey(path) {
    return String(path || '');
  }

  window.FYSC_FETCH = function (path, options) {
    var options_ = options || {};
    var method = String(options_.method || 'GET').toUpperCase();
    var isCacheableGet = method === 'GET' && !options_.headers; // custom headers (e.g. Authorization) skip the cache

    if (isCacheableGet) {
      var key = cacheKey(path);
      var cached = getCache.get(key);
      if (cached && Date.now() - cached.at < GET_CACHE_MS) return cached.promise;
    }

    var token = null;
    try { token = window.localStorage.getItem('fysc_worker_session'); } catch (_) {}
    var promise = fetchWithToken(path, options_, token).then(function (response) {
      // A 401 here means the stored session is stale. Drop it and retry once
      // as a guest so public endpoints (leaderboard, nationality, odometer,
      // ...) keep working instead of breaking the whole site.
      if (response.status !== 401 || !token) return response;
      try { window.localStorage.removeItem('fysc_worker_session'); } catch (_) {}
      return fetchWithToken(path, options_, null);
    });

    if (isCacheableGet) getCache.set(cacheKey(path), { at: Date.now(), promise: promise });
    return promise;
  };
})();
