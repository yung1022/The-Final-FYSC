# The-Final-FYSC
Based on Roblox FYSC: Finale


## Cloudflare Workers API with Vercel frontend
Vercel continues to host the repository's frontend pages and static assets. The root `vercel.json` proxies every `/api/*` request to the API-only Cloudflare Worker, so root-level Vercel API functions are bypassed. The separate `leaderboard/vercel.json` only applies if `leaderboard/` is deployed as its own Vercel project. Browser pages also call the Worker directly using `FYSC_API_ORIGIN`. Data remains in the existing Firebase Realtime Database.

### Prerequisites
- Node.js 22 or newer (Wrangler 4 requires a current Node runtime).
- A Cloudflare account authenticated with Wrangler: `npx wrangler login`.
- The Firebase Realtime Database URL currently used by this project, and the Discord OAuth app credentials if Discord linking is enabled.

### Local development
```powershell
npm install
npm run worker:dev
```

Wrangler prints its local API URL (usually `http://localhost:8787`). Test an endpoint such as `/api/leaderboard/top50`; non-API paths intentionally return 404. Firebase-backed routes need the existing Firebase binding configured locally.

### Configure production secrets
From the repository root, set these values interactively (Wrangler will prompt for secret values):

```powershell
npx wrangler secret put FIREBASE_DB_URL --config worker/wrangler.jsonc
npx wrangler secret put DISCORD_SESSION_SECRET --config worker/wrangler.jsonc
npx wrangler secret put DISCORD_CLIENT_ID --config worker/wrangler.jsonc
npx wrangler secret put DISCORD_CLIENT_SECRET --config worker/wrangler.jsonc
npx wrangler secret put DISCORD_REDIRECT_URI --config worker/wrangler.jsonc
```

Set `DISCORD_REDIRECT_URI` to `https://<your-worker-host>/api/discord/callback` and add the same URL to Discord's OAuth2 redirect allowlist. Set `FRONTEND_ORIGIN` in both the Worker and Vercel to the canonical Vercel origin (for example `https://your-project.vercel.app`). Set Worker `CORS_ORIGINS` to that origin and any other production frontend origins. Set `DISCORD_SESSION_SECRET` to the exact same random secret in Vercel and Cloudflare. Keep the Firebase URL and rules unchanged; never commit secret values.

`FIREBASE_DB_URL`, Discord values, and `FRONTEND_ORIGIN` are Worker bindings. The Worker issues a signed, short-lived bearer session that is returned in the URL fragment (not sent in HTTP requests/referrers); the Vercel frontend stores it locally and attaches it to API calls. The matching `DISCORD_SESSION_SECRET` is required on both deployments. The Worker uses origin-allowlisted CORS; API data requests do not require third-party cookies.

### Deploy
```powershell
npm run worker:deploy
```

This deploys only the API Worker; it does not host or upload frontend files. It routes the repository API handlers and runs the forecast refresh on the six-hour cron. Verify `https://<worker-host>/api/leaderboard/top50`, then redeploy Vercel so the `/api/*` rewrite takes effect. The current Worker URL is configured in `vercel.json` and `api-config.js`; update both if you use a custom domain.

The deployed endpoints include `/api/leaderboard` (including `top50`, per-user, weather, nationality, counter and cooldown routes), `/api/connect/generate`, `/api/connect/:connectId`, `/api/discord/{login,callback,me}`, and `/api/yt/post/:channelId`.

### Vercel frontend settings
Keep the Vercel project connected to this repository so it continues serving the HTML, JS, CSS, and assets. Set `FYSC_API_ORIGIN` in the frontend before `api-config.js` loads if you use a non-default Worker host. Configure the same `FRONTEND_ORIGIN` and `DISCORD_SESSION_SECRET` on both providers. The Vercel project retains the frontend; its `/api` functions can be removed only after all direct API callers have moved to Cloudflare and the Worker is verified. Do not remove Vercel static hosting.
