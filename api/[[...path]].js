// Catch-all for any direct Vercel API request.
// The API runs exclusively on Cloudflare Workers. This exists only to
// return a hard 410 Gone so clients stop hitting Vercel entirely.
module.exports = (req, res) => {
  res.status(410).setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store, max-age=0, must-revalidate');
  res.setHeader('CDN-Cache-Control', 'no-store');
  res.end(JSON.stringify({
    error: 'gone',
    message: 'The Vercel API has been retired. Use the Cloudflare API instead.',
    endpoint: 'https://the-final-fysc-api.curtisyung1022.workers.dev/api'
  }));
};
