# The-Final-FYSC
Based on Roblox FYSC: Finale


## Local frontend with Cloudflare Workers API
Run and host the frontend locally; all browser API requests go directly to the Cloudflare Worker. The root `vercel.json` is only relevant if you separately choose to host the frontend on Vercel. Data remains in the existing Firebase Realtime Database.

### Prerequisites
- Node.js 22 or newer (Wrangler 4 requires a current Node runtime).
- A Cloudflare account authenticated with Wrangler: `npx wrangler login`.
- The Firebase Realtime Database URL currently used by this project, and the Discord OAuth app credentials if Discord linking is enabled.

### Run the frontend locally
From the repository root, start a static server:

```powershell
npx serve .
```

Open the local URL printed by `serve` (default `http://localhost:3000`). Your pages and static assets are served locally; `api-config.js` sends browser API requests to the deployed Cloudflare Worker. There is no need to run the Worker locally for normal frontend use. To run the API locally for Worker development, use `npm run worker:dev` separately and change the API origin in `api-config.js` temporarily.

### Configure production secrets
From the repository root, set these values interactively (Wrangler will prompt for secret values):

```powershell
npx wrangler secret put FIREBASE_DB_URL --config worker/wrangler.jsonc
npx wrangler secret put DISCORD_SESSION_SECRET --config worker/wrangler.jsonc
npx wrangler secret put DISCORD_CLIENT_ID --config worker/wrangler.jsonc
npx wrangler secret put DISCORD_CLIENT_SECRET --config worker/wrangler.jsonc
npx wrangler secret put DISCORD_REDIRECT_URI --config worker/wrangler.jsonc
```

Set `DISCORD_REDIRECT_URI` to `https://<your-worker-host>/api/discord/callback` and add the same URL to Discord's OAuth2 redirect allowlist. Set Worker `FRONTEND_ORIGIN` to the frontend origin you use in the browser (for local development, typically `http://localhost:<port>`). Add that origin to Worker `CORS_ORIGINS` so browser API calls are accepted. Set `DISCORD_SESSION_SECRET` as a Cloudflare secret. Keep the Firebase URL and rules unchanged; never commit secret values.

`FIREBASE_DB_URL`, Discord values, and `FRONTEND_ORIGIN` are Worker bindings. For the local setup, use your frontend's exact local origin for `FRONTEND_ORIGIN` and include it in `CORS_ORIGINS` (the checked-in example uses `http://localhost:3000`). The Worker issues a signed, short-lived bearer session in the URL fragment; the local frontend stores it and attaches it to API calls. The Worker uses origin-allowlisted CORS; API data requests do not require third-party cookies.

### Deploy
```powershell
npm run worker:deploy
```

This deploys only the API Worker; it does not host or upload frontend files. It routes the repository API handlers and runs the forecast refresh on the six-hour cron. Verify `https://<worker-host>/api/leaderboard/top50`. The Worker URL is configured in `api-config.js`; update it there if you use a custom domain.

The deployed endpoints include `/api/leaderboard` (including `top50`, per-user, weather, nationality, counter and cooldown routes), `/api/connect/generate`, `/api/connect/:connectId`, `/api/discord/{login,callback,me}`, and `/api/yt/post/:channelId`.

Serve the repository root with a local static web server (rather than opening HTML pages with `file://`, which can block browser requests). The default configuration expects `http://localhost:3000`; if your server uses another port or hostname, update the Worker's `FRONTEND_ORIGIN` and `CORS_ORIGINS` to that exact origin. If you use a different API Worker host, update its URL in `api-config.js`.
