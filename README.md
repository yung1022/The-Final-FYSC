# The-Final-FYSC
Based on Roblox FYSC: Finale


## Cloudflare Workers API deployment
The `worker/` directory contains a Cloudflare Worker that replaces the Vercel API routes while serving the existing `connect/`, `stats/`, and `leaderboard/` browser pages from the same origin. Existing `/api/...` URLs remain in place, and data continues to live in the Firebase Realtime Database.

### Prerequisites
- Node.js 22 or newer (Wrangler 4 requires a current Node runtime).
- A Cloudflare account authenticated with Wrangler: `npx wrangler login`.
- The Firebase Realtime Database URL currently used by this project, and the Discord OAuth app credentials if Discord linking is enabled.

### Local development
```powershell
npm install
npm run worker:dev
```

Wrangler prints the local URL (usually `http://localhost:8787`). The worker serves the pages and API from one origin. Firebase-backed routes require Firebase credentials to be configured locally as Wrangler secrets/vars; without them, API reads intentionally return a database configuration error.

### Configure production secrets
From the repository root, set these values interactively (Wrangler will prompt for secret values):

```powershell
npx wrangler secret put FIREBASE_DB_URL --config worker/wrangler.jsonc
npx wrangler secret put DISCORD_SESSION_SECRET --config worker/wrangler.jsonc
npx wrangler secret put DISCORD_CLIENT_ID --config worker/wrangler.jsonc
npx wrangler secret put DISCORD_CLIENT_SECRET --config worker/wrangler.jsonc
npx wrangler secret put DISCORD_REDIRECT_URI --config worker/wrangler.jsonc
```

Set `DISCORD_REDIRECT_URI` to `https://<your-worker-host>/api/discord/callback` (or your custom domain equivalent) and add the same URL to the Discord application's OAuth2 redirect allowlist. Keep the Firebase database rules and URL the same as the current production API. Do not commit secret values to `wrangler.jsonc`.

`FIREBASE_DB_URL` and Discord values are consumed from Worker bindings through Wrangler's `nodejs_compat_populate_process_env` compatibility flag. Session cookies are `Secure` on HTTPS Worker requests and signed with `DISCORD_SESSION_SECRET`.

### Deploy
```powershell
npm run worker:deploy
```

This first stages only public browser assets under `worker/public/` (the build script deliberately excludes Firebase data files and server source), then deploys `worker/index.js` with the static-asset binding. The Worker routes all existing files under `api/`, serves the site assets, and runs the existing forecast refresh on the six-hour cron. After deployment, test `https://<worker-host>/api/leaderboard/top50` and `https://<worker-host>/connect/` before changing any external integrations.

The deployed endpoints include `/api/leaderboard` (including `top50`, per-user, weather, nationality, counter and cooldown routes), `/api/connect/generate`, `/api/connect/:connectId`, `/api/discord/{login,callback,me}`, and `/api/yt/post/:channelId`.

### Move integrations off Vercel
Once the Worker and custom domain are verified, update bot/webhook clients that call the old Vercel API URL to the Worker domain, update the Discord OAuth redirect allowlist, then remove the Vercel deployment/cron. Do not remove the old Vercel deployment until the Worker has been tested against the production Firebase database and Discord OAuth flow.
