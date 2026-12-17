// Shared frontend configuration for the API-only Cloudflare Worker.
// Override this global before this script is loaded if you use a different
// Worker custom domain (for example from a Vercel preview deployment).
(function () {
  var workerOrigin = window.FYSC_API_ORIGIN || 'https://the-final-fysc-api.workers.dev';
  window.FYSC_API_ORIGIN = workerOrigin.replace(/\/$/, '');
  window.FYSC_API_URL = function (path) {
    var normalizedPath = String(path || '').replace(/^\/+/, '');
    return window.FYSC_API_ORIGIN + '/' + normalizedPath;
  };
})();
