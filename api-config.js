// Route every browser API request directly to the Cloudflare Worker. The
// same URL is used for API links such as OAuth redirects.
(function () {
  var workerOrigin = 'https://the-final-fysc-api.workers.dev';
  window.FYSC_API_URL = function (path) {
    var rawPath = String(path || '').replace(/^\/+/, '');
    var apiPath = rawPath.startsWith('api/') ? '/' + rawPath : '/api/' + rawPath;
    return workerOrigin + apiPath;
  };

  // Keep even legacy fetch('/api/...') calls on the Worker, rather than falling
  // through to a Vercel function or another same-origin API handler.
  var nativeFetch = window.fetch.bind(window);
  window.fetch = function (input, options) {
    var requestUrl = input instanceof Request
      ? new URL(input.url)
      : new URL(String(input), window.location.href);
    var isApiPath = requestUrl.pathname === '/api' || requestUrl.pathname.startsWith('/api/');
    if (!isApiPath) return nativeFetch(input, options);

    // Redirect every /api request, even if a caller explicitly uses a Vercel
    // or other origin URL, so API traffic can never reach a Vercel function.
    var workerUrl = workerOrigin + requestUrl.pathname + requestUrl.search;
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

  window.FYSC_FETCH = function (path, options) {
    var requestOptions = Object.assign({}, options || {});
    var headers = new Headers(requestOptions.headers || {});
    var token = null;
    try { token = window.localStorage.getItem('fysc_worker_session'); } catch (_) {}
    if (token) headers.set('Authorization', 'Bearer ' + token);
    requestOptions.headers = headers;
    requestOptions.credentials = 'omit';
    return window.fetch(window.FYSC_API_URL(path), requestOptions);
  };
})();
