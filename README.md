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

### Configure production Worker secrets
All Worker configuration values are stored as Cloudflare secrets, not in `wrangler.jsonc`. This prevents each deploy from overwriting dashboard values with checked-in plain-text bindings. From the repository root, set/update them interactively (Wrangler prompts without echoing the values):

```powershell
npx wrangler secret put FIREBASE_DB_URL --config worker/wrangler.jsonc
npx wrangler secret put DISCORD_SESSION_SECRET --config worker/wrangler.jsonc
npx wrangler secret put DISCORD_CLIENT_ID --config worker/wrangler.jsonc
npx wrangler secret put DISCORD_CLIENT_SECRET --config worker/wrangler.jsonc
npx wrangler secret put DISCORD_REDIRECT_URI --config worker/wrangler.jsonc
npx wrangler secret put FRONTEND_ORIGIN --config worker/wrangler.jsonc
npx wrangler secret put CORS_ORIGINS --config worker/wrangler.jsonc
npx wrangler secret put YOUTUBE_API_KEY --config worker/wrangler.jsonc
npx wrangler secret put ADMIN_DISCORD_IDS --config worker/wrangler.jsonc
npx wrangler secret put DAILY_FYSC_STREAM_TOKEN --config worker/wrangler.jsonc
```

`ADMIN_DISCORD_IDS` (or `ADMIN_ACCESS_LIST`) is a comma-separated list of Discord user IDs allowed into the Daily FYSC admin panel. `DAILY_FYSC_STREAM_TOKEN` is the shared token the livestream runner uses to read `/api/daily-fysc/stream-status` and `/api/daily-fysc/stream`.<br>

`YOUTUBE_API_KEY` is a YouTube Data API v3 key used to fetch channel names and avatars via `channels.list` (without it the code falls back to scraping the public channel page, which is prone to breaking).

`DISCORD_REDIRECT_URI` is the callback URL `https://<your-worker-host>/api/discord/callback`. `FRONTEND_ORIGIN` is the exact frontend origin (for example `https://the-final-fysc.vercel.app`). `CORS_ORIGINS` is a comma-separated allowlist, for example `https://the-final-fysc.vercel.app,http://localhost:3000,http://127.0.0.1:3000`. Add the production callback URL to Discord's OAuth2 redirect allowlist. Use a long, random `DISCORD_SESSION_SECRET`. Never commit secret values.

Set all seven secrets once in the Cloudflare account and keep the `wrangler.jsonc` free of `vars`; subsequent deploys will preserve the Cloudflare-side secrets. If a value was previously exposed in the repository/config, rotate it in the relevant service before setting its replacement as a secret. Local Worker development also needs local-only bindings in an ignored `.dev.vars` file; do not commit that file. The Worker uses origin-allowlisted CORS, and API data requests do not require third-party cookies.

`FIREBASE_DB_URL` and the Discord values are credentials/configuration and are secrets here. `FRONTEND_ORIGIN` and `CORS_ORIGINS` are not cryptographic secrets, but are also managed as secrets so deploy config remains centralized and cannot replace dashboard bindings.

### Deploy
```powershell
npm run worker:deploy
```

Deploys no longer declare plaintext values for these bindings, so existing secrets are retained. Confirm required bindings are set before deploying; setting them is a one-time step unless you rotate them. This deploys only the API Worker; it does not host or upload frontend files. It routes the repository API handlers and runs the forecast refresh on the six-hour cron. Verify `https://<worker-host>/api/leaderboard/top50`. The Worker URL is configured in `api-config.js`; update it there if you use a custom domain.

The deployed endpoints include `/api/leaderboard` (including `top50`, per-user, weather, nationality, counter and cooldown routes), `/api/connect/generate`, `/api/connect/:connectId`, `/api/discord/{login,callback,me}`, `/api/yt/post/:channelId`, and the Daily FYSC routes: `/api/daily-fysc`, `/api/daily-fysc/add`, `/api/daily-fysc/post/:channelId`, `/api/daily-fysc/admin`, `/api/daily-fysc/stream-status` and `/api/daily-fysc/stream`.

### Daily FYSC (Cloudflare D1)

Daily FYSC is a YouTube-only competition with no nations or weather. A normal user sees only their own subscriber count; the admin panel (`/stats/daily-fysc-admin.html`, Discord login + access list) manages periods, the cron host schedule (every day / every 3 days / every 8 hours at the lowest) and livestream state.

1. Create the D1 database and apply the migrations:
   ```powershell
   npx wrangler d1 create daily-fysc --config worker/wrangler.jsonc
   npx wrangler d1 migrations apply daily-fysc --remote --config worker/wrangler.jsonc
   ```
   **Important:** `wrangler d1 create` prints a real `database_id` (a UUID). Copy it into `d1_databases[0].database_id` in `worker/wrangler.jsonc` — replace the `00000000-0000-0000-0000-000000000000` placeholder. The Worker will not deploy until a valid `database_id` from your own account is set (Cloudflare error 10021: "binding DB of type d1 must have a valid database_id specified").
   Already created the database before the stream-duration change? Apply the second migration: `npx wrangler d1 migrations apply daily-fysc --remote --config worker/wrangler.jsonc` (it adds `stream_duration_hours` and `stream_ends_at`).
2. Add a channel (no connect code required): `POST /api/daily-fysc/add` with `{ "channelId": "UC..." }` (optional `name`, `image`, `subscribers`).
3. Post growth: `POST /api/daily-fysc/post/UC...` (or `?commandId=video|short`). Same growth math as `/api/yt/post`, without weather/nation multipliers.
4. The hourly Worker cron calls `rollPeriods` to open the next period according to the configured host frequency.
5. **Livestream duration is admin-set.** Starting a stream in the admin panel writes `stream_duration_hours` and `stream_ends_at` on the period; `/api/daily-fysc/stream-status` returns `shouldStream=false` automatically once that time passes. The GitHub Actions workflow `.github/workflows/daily-fysc-livestream.yml` starts the stream command, keeps it running until the admin-set duration elapses (or the admin presses Stop), and then stops it. Configure repository variables `DAILY_FYSC_API_URL`, `DAILY_FYSC_STREAM_COMMAND` and secrets `DAILY_FYSC_STREAM_TOKEN`, `YOUTUBE_STREAM_KEY`.

Serve the repository root with a local static web server (rather than opening HTML pages with `file://`, which can block browser requests). The default frontend setup expects `http://localhost:3000`; add that origin to the local-only `.dev.vars` `CORS_ORIGINS` when running the Worker locally. If you use a different API Worker host, update its URL in `api-config.js`.


