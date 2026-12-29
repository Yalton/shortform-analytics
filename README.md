# Shortform Analytics

**Self-hosted, local-first short-form video analytics dashboard and MCP server for YouTube Shorts, TikTok, and Instagram Reels.**

Track your own channels across platforms in PostgreSQL using official OAuth APIs only—no scraping, no browser cookies, no third-party SaaS analytics, and no telemetry. Inspect cross-posted Shorts side by side in a dark-first telemetry workbench, or query your metrics and comments directly from AI agents over Model Context Protocol (MCP).

![Shortform Analytics Overview](docs/screenshots/overview.png)

---

## Key Features

- **Unified Multi-Platform Analytics:** Pulls account and video metrics from **YouTube** (Shorts & long-form videos), **TikTok**, and **Instagram Reels** on a configurable background schedule (default every 6 hours) with PostgreSQL advisory leases.
- **Cross-Platform Shorts Merging:** Automatically groups identical cross-posted Shorts by exact title, displaying directional combined views with proportional YouTube / TikTok / Instagram share bars and expandable per-platform breakdowns.
- **Honest, Capability-Aware Metrics:** Unavailable provider metrics render as `—`, never fabricated zeroes. Native counts stay scoped per platform while normalized ratios (`engagementRate`, `averageViewedPercentage`, `viewsPerDay`, `likesPerThousandViews`) and global directional percentiles support quick comparison.
- **UI-Managed Encrypted OAuth Setup:** Configure YouTube, TikTok, and Instagram OAuth credentials directly from the `#setup` UI (with direct links to each developer console and one-click callback URI copy) or via `.env`. Credentials and OAuth tokens are encrypted at rest with AES-256-GCM.
- **Built-In MCP Server (Streamable HTTP + stdio):** Exposes read-only `list_content`, `get_content`, `list_comments`, and `account_analytics` tools to AI assistants at `POST /mcp` (bearer-authenticated with `READ_API_TOKEN`) or via the standalone stdio server in `mcp/`.
- **Matte Studio Dark & Light UI:** Zero-flicker dark-default editorial workbench with a persistent theme toggle, self-hosted `Source Sans 3` and `JetBrains Mono` fonts (zero external CDN requests), interactive SVG timelines, CSV export, and responsive mobile layouts.
- **Stale-Data Visibility & Alerts:** Provider outages preserve the last successful snapshot and surface clear stale/reconnect states in the UI, with optional [ntfy](https://ntfy.sh) push notifications when an OAuth grant expires.

---

## Screenshots

### Cross-Platform Leaderboard
Filter, search, sort, and export CSVs across all connected accounts. Cross-posted videos show a proportional view-share bar and expand inline for per-platform metrics.

![Cross-Platform Leaderboard](docs/screenshots/leaderboard.png)

### Account Analytics
Drill into any channel for subscriber/follower trajectories, interactive engagement and watch-time timelines, custom date ranges, and long-form alongside short-form inventory.

![Account Analytics](docs/screenshots/account-analytics.png)

### Content Inspector
Open any item in the slide-over inspector to see grouped Reach & Discovery, Engagement, and Retention & Growth metrics, explicit unsupported-metric notes, and historical snapshot deltas.

![Content Inspector](docs/screenshots/content-inspector.png)

### Guided Workspace & Provider Setup
Configure provider OAuth credentials in the browser (stored encrypted in PostgreSQL), copy exact callback URIs, pick an initial backfill policy, and monitor initial sync progress.

![Workspace Setup](docs/screenshots/setup.png)

---

## Quick Start (Docker Compose)

**Prerequisites:** Docker with Compose v2.

1. **Clone and create your `.env`:**

   ```bash
   git clone https://github.com/your-org/shortform-analytics.git
   cd shortform-analytics
   cp .env.example .env
   ```

2. **Generate required secrets** and paste them into `.env`:

   ```bash
   # 32-byte base64 key for AES-256-GCM token & credential encryption
   openssl rand -base64 32   # -> TOKEN_ENCRYPTION_KEY

   # Random hex secret used once to create the local admin account
   openssl rand -hex 32      # -> BOOTSTRAP_SECRET

   # Random bearer token for read-only API & MCP clients (min 32 bytes)
   openssl rand -hex 32      # -> READ_API_TOKEN
   ```

   Also set a strong `POSTGRES_PASSWORD` (and matching password in `DATABASE_URL`) inside `.env`.

3. **Build and start the stack:**

   ```bash
   docker compose up -d --build
   ```

   Database migrations run automatically on startup. Check readiness with:

   ```bash
   curl --fail http://localhost:5010/health
   curl --fail http://localhost:5010/ready
   ```

4. **Create your administrator account and connect providers:**

   Open [`http://localhost:5010/#setup`](http://localhost:5010/#setup), create the single local admin account using your `BOOTSTRAP_SECRET`, and configure YouTube, TikTok, or Instagram under **Connect providers**.

> **Keep `TOKEN_ENCRYPTION_KEY` backed up separately from your database.** Losing the encryption key makes stored OAuth tokens and UI-saved provider secrets unreadable; recovery requires re-entering credentials and reconnecting accounts.

### Running Behind an HTTPS Reverse Proxy

When serving the dashboard behind Nginx, Caddy, Traefik, or Nginx Proxy Manager:

- Forward your HTTPS domain (for example `https://analytics.example.com`) to `http://127.0.0.1:5010` (or the container's LAN port).
- Set in `.env`:
  ```env
  APP_BASE_URL=https://analytics.example.com
  COOKIE_SECURE=true
  ```
- Register the HTTPS callback URIs shown on `#setup` in each provider's developer console.

Because `COOKIE_SECURE=true` restricts browser session cookies to HTTPS, sign in through your HTTPS URL rather than plain HTTP. Bearer-authenticated machine clients (`/mcp` and read-only `/api/*`) are unaffected.

---

## Connecting Providers

You can configure credentials either directly in the **Setup UI** (`#setup` -> **Configure**, stored AES-256-GCM encrypted in PostgreSQL) or via environment variables in `.env`.

### YouTube (Data API v3 + Analytics API)

1. Open [Google Cloud Console -> Credentials](https://console.cloud.google.com/apis/credentials) and enable **YouTube Data API v3** and **YouTube Analytics API**.
2. Create an **OAuth 2.0 Web Application** client and add the callback URI displayed in `#setup`:
   - `https://analytics.example.com/api/providers/youtube/connect/callback` (or `http://localhost:5010/api/providers/youtube/connect/callback` locally; the legacy `/api/youtube/connect/callback` redirect is also supported).
3. Publish the OAuth consent screen (**Google Auth Platform -> Audience -> Publish app**) so its status is **In production**. Google expires refresh tokens after 7 days while an app remains in **Testing**.
4. Enter your **Client ID** and **Client Secret** in `#setup` (or `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` in `.env`) and click **Connect YouTube**. One Google sign-in discovers every channel you own or manage, including Brand Accounts.
5. **Optional — Shorts Comments (`YOUTUBE_API_KEY`):** YouTube's `commentThreads.list` endpoint rejects read-only `youtube.readonly` OAuth tokens. To ingest public Shorts comments without requesting write scopes, create an API key restricted to **YouTube Data API v3** and paste it into the optional API key field in `#setup` (or `YOUTUBE_API_KEY` in `.env`). The key is sent only in the `X-Goog-Api-Key` header, never in URLs or logs.

### TikTok (Login Kit + Display API)

1. Create a Web application in [TikTok for Developers](https://developers.tiktok.com/apps/) with **Login Kit** and **Display API** enabled (`user.info.basic`, `user.info.stats`, `video.list`).
2. Add your HTTPS callback URI (`https://analytics.example.com/api/providers/tiktok/connect/callback`). TikTok requires HTTPS for web redirect URIs.
3. Save your **Client Key** and **Client Secret** in `#setup` (or `TIKTOK_CLIENT_KEY` / `TIKTOK_CLIENT_SECRET` / `TIKTOK_REDIRECT_URI` in `.env`) and click **Connect TikTok**.

### Instagram Reels (Instagram API with Instagram Login)

1. Convert your Instagram profile to a **Business** or **Creator** account (no linked Facebook Page is required on the Instagram Login path).
2. Create a Meta app in [Meta for Developers](https://developers.facebook.com/apps/) using **Instagram API with Instagram Login** (`instagram_business_basic`, `instagram_business_manage_insights`).
3. Add your callback URI (`https://analytics.example.com/api/providers/instagram/connect/callback`), save your **Instagram App ID** and **App Secret** in `#setup` (or `INSTAGRAM_CLIENT_ID` / `INSTAGRAM_CLIENT_SECRET` / `INSTAGRAM_REDIRECT_URI` in `.env`), and click **Connect Instagram Reels**.

### Local Mock Mode (Development & Testing)

To exercise the TikTok or Instagram pipelines locally without developer apps, set `TIKTOK_MOCK=true` and/or `INSTAGRAM_MOCK=true` in `.env`. Mock mode refuses to start over real provider connections and tags every fabricated row with `mock-` (and `testData: true` in API/MCP output). Remove all mock rows anytime with:

```bash
docker compose exec -T analytics-db psql -U analytics -d analytics -c \
  "DELETE FROM provider_connections WHERE provider_user_id LIKE 'mock-%';"
```

---

## MCP Server & Read API (For AI Agents)

`shortform-analytics` includes a read-only **Model Context Protocol (MCP)** interface exposing four tools:

| Tool | Description |
|---|---|
| `list_content` | Filter and rank Shorts, Reels, TikToks, or YouTube long-form videos (`content_type: "short" \| "long" \| "all"`, optional `account_id`, `platform`, `search`, `limit`) |
| `get_content` | Fetch full capability-aware metrics and historical snapshots for a single video or Short |
| `list_comments` | Fetch newest-first Shorts comments (`limit`, `since_days`, optional `account_id`) |
| `account_analytics` | Account-level KPIs, audience/watch-time timelines, rate summaries, and top items (`from_date`, `to_date`) |

### Option 1: Built-In Streamable HTTP (`/mcp`) — Recommended

`analytics-web` serves MCP Streamable HTTP directly in-process at `POST /mcp`, authenticated with `READ_API_TOKEN`:

```bash
# Example with Claude Code
claude mcp add -s user --transport http \
  --header "Authorization: Bearer <READ_API_TOKEN>" \
  shortform-analytics \
  http://localhost:5010/mcp
```

Use your HTTPS reverse-proxy URL (for example `https://analytics.example.com/mcp`) when connecting remotely, and keep the listener private to your LAN or VPN.

### Option 2: Local stdio MCP Server (`mcp/`)

For clients that prefer stdio transport:

```bash
cd mcp && npm ci && npm run build
mkdir -p ~/.config/shortform-analytics
printf '%s' '<READ_API_TOKEN>' > ~/.config/shortform-analytics/token
chmod 600 ~/.config/shortform-analytics/token

claude mcp add -s user shortform-analytics \
  -e ANALYTICS_URL=http://localhost:5010 \
  -- node /path/to/shortform-analytics/mcp/dist/src/server.js
```

See [mcp/README.md](mcp/README.md) for stdio options (`ANALYTICS_URL`, `ANALYTICS_TOKEN_FILE`).

### Read-Only HTTP Endpoints

`Authorization: Bearer <READ_API_TOKEN>` grants read-only access to:

- `GET /api/overview`
- `GET /api/accounts`
- `GET /api/accounts/:id/analytics`
- `GET /api/content`
- `GET /api/content/:id`
- `GET /api/comments`
- `POST /mcp`

The read token cannot trigger syncs, read or modify provider setup, or connect accounts. Every MCP tool response includes an `accounts` freshness list with `status`, `lastSuccessfulSync`, `stale`, `staleReason`, `testData`, `commentsCollected`, and `commentsNotCollectedReason`—check `stale` before relying on cached metrics.

---

## Optional Auth-Failure Alerts (ntfy)

When a scheduled sync fails because a provider revoked or expired an account's authorization, the worker can send one [ntfy](https://ntfy.sh) push alert per outage (re-arming automatically on the next successful sync):

```env
NTFY_URL=https://ntfy.example.com
NTFY_TOPIC=shortform-analytics
NTFY_TOKEN=your-write-token
```

Leave `NTFY_URL` or `NTFY_TOPIC` empty to keep alerts disabled.

---

## Backup & Restore

Database state lives in the pinned Docker Compose volume `shortform-analytics_analytics-db-data`. Back up the PostgreSQL dump and your `TOKEN_ENCRYPTION_KEY` separately:

```bash
# Backup
docker exec analytics-db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  | gzip > shortform-analytics-pg.sql.gz

# Restore into an empty database
gunzip -c shortform-analytics-pg.sql.gz | docker exec -i analytics-db \
  sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

---

## Development & Testing

**Prerequisites:** Node.js 22+, npm 10+, and PostgreSQL 17 (for live server runs; unit and route tests run without an external database).

```bash
# Install dependencies
npm ci
(cd mcp && npm ci)

# Run tests, typecheck, and production builds
npm test -- --run
npm run typecheck
npm run build
(cd mcp && npm test && npm run build)

# Generate Drizzle migrations after schema changes
npm run db:generate
```

Run the web server and background worker separately during local development:

```bash
npm run dev
npm run dev:worker
```

### Architecture & Design Docs

- [PRODUCT.md](PRODUCT.md) — product scope, operator workflows, and core invariants
- [DESIGN.md](DESIGN.md) — Matte Studio Dark / Light token system and layout architecture
- [ARCHITECTURE.md](ARCHITECTURE.md) — system boundaries, storage tables, and environment catalog

---

## Security Model

- **Official APIs only:** No scraping, browser automation, session cookies, or unofficial aggregators.
- **Encrypted at rest:** Provider OAuth tokens and UI-managed client secrets are encrypted with AES-256-GCM (`TOKEN_ENCRYPTION_KEY`) before reaching PostgreSQL.
- **Server-only secrets:** Credentials, tokens, and API keys are never sent to the browser or written to logs.
- **Single-operator auth:** Public registration is disabled; sessions use `HttpOnly`, `SameSite`, and `Secure` (behind HTTPS) cookies.

---

## License

MIT — see [LICENSE](LICENSE).
