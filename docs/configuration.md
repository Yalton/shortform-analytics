# Configuration reference

All configuration lives in one `.env` file next to `docker-compose.yml`.
Start from `.env.example`; every variable below is listed there with comments.

## Core

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `TOKEN_ENCRYPTION_KEY` | yes | — | 32-byte base64 key (`openssl rand -base64 32`) for AES-256-GCM encryption of provider credentials and OAuth tokens at rest. Compose refuses to start without it. |
| `BOOTSTRAP_SECRET` | yes | — | Random hex secret (`openssl rand -hex 32`) used once to create the single admin account in `#setup`. |
| `READ_API_TOKEN` | yes (Compose) | — | Bearer token (at least 32 bytes) for the read-only API and MCP routes. Opens only `GET /api/overview`, `/api/accounts`, `/api/accounts/:id/analytics`, `/api/content`, `/api/content/:id`, `/api/comments`, and `POST /mcp`. Cannot start syncs or change setup. |
| `READ_API_TOKEN_NEXT` | no | — | Second read token with the same scope and 32-byte minimum, set only while [rotating](#rotating-the-read-token). |
| `POSTGRES_PASSWORD` | yes | — | Password for the bundled PostgreSQL container; mirror it in `DATABASE_URL`. |
| `DATABASE_URL` | yes | — | Full connection string, e.g. `postgresql://analytics:<password>@analytics-db:5432/analytics`. |

## Rotating the read token

`READ_API_TOKEN_NEXT` lets clients move to a new token one at a time:

1. Generate a token (`openssl rand -hex 32`), set it as `READ_API_TOKEN_NEXT`, and restart `analytics-web` (`docker compose up -d analytics-web`).
2. Move each client to the new token.
3. Set `READ_API_TOKEN` to the new token.
4. Clear `READ_API_TOKEN_NEXT` and restart `analytics-web` again. The old token now gets `401`.

Each token-authenticated request logs a `read_api_token_auth` line whose `slot` is `primary` or `next`; token values are never logged. Between steps 1 and 3, a client still logging `primary` has not moved yet.

## Server

| Variable | Default | Purpose |
|---|---|---|
| `ANALYTICS_BIND_ADDRESS` | `0.0.0.0` | Bind address for the HTTP server; use `127.0.0.1` for local-only. |
| `ANALYTICS_PORT` / `PORT` | `5010` | Listen port. |
| `APP_BASE_URL` | `http://localhost:5010` | Public base URL; used for callback URIs shown in `#setup` and OAuth redirects. |
| `COOKIE_SECURE` | `false` | Send session cookies only over HTTPS. Set `true` behind an HTTPS reverse proxy. |
| `SYNC_INTERVAL_MS` | `21600000` | Background sync cadence (6 hours). |

## Provider credentials

Each provider is optional; leave its variables blank to run without it.
Credentials can also be entered (and stored encrypted) in the `#setup` UI,
which prefers UI-managed values. Full setup walkthroughs:
[providers.md](providers.md).

- **YouTube:** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
  `GOOGLE_REDIRECT_URI`, and optionally `YOUTUBE_API_KEY` (Data API v3 key
  used only in the `X-Goog-Api-Key` header to read public Shorts comments).
- **TikTok:** `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`,
  `TIKTOK_REDIRECT_URI` (must be HTTPS).
- **Instagram:** `INSTAGRAM_CLIENT_ID`, `INSTAGRAM_CLIENT_SECRET`,
  `INSTAGRAM_REDIRECT_URI`.
- **Mock mode:** `TIKTOK_MOCK=true` and/or `INSTAGRAM_MOCK=true` serve
  fabricated data with no developer accounts; every mock row is tagged with a
  `mock-` prefix and `testData: true` in API and MCP output. Mock mode refuses
  to start over real provider connections.

## Alerts (optional)

One [ntfy](https://ntfy.sh) push per auth-failure outage, re-arming on the
next successful sync:

```env
NTFY_URL=https://ntfy.example.com
NTFY_TOPIC=shortform-analytics
NTFY_TOKEN=your-write-token
```

Leave `NTFY_URL` or `NTFY_TOPIC` empty to keep alerts disabled.

## Behind an HTTPS reverse proxy

With Nginx, Caddy, Traefik, or Nginx Proxy Manager:

- Forward your HTTPS domain (for example `https://analytics.example.com`) to
  the host port (default `5010`).
- Set `APP_BASE_URL=https://analytics.example.com` and `COOKIE_SECURE=true`.
- Register the HTTPS callback URIs shown on `#setup` in each provider's
  developer console.

Because `COOKIE_SECURE=true` restricts session cookies to HTTPS, sign in
through the HTTPS URL. Bearer-authenticated machine clients (`/mcp` and the
read-only `/api/*` routes) are unaffected.

## Backup, restore, upgrade

Database state lives in the pinned Docker Compose volume
`shortform-analytics_analytics-db-data`. Back up the database dump and your
`TOKEN_ENCRYPTION_KEY` together but stored separately.

```bash
# Backup
docker exec analytics-db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  | gzip > shortform-analytics-pg.sql.gz

# Restore into an empty database
gunzip -c shortform-analytics-pg.sql.gz | docker exec -i analytics-db \
  sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

Upgrades: pull the new revision and rebuild; schema migrations run
automatically on startup. Losing `TOKEN_ENCRYPTION_KEY` makes stored OAuth
tokens and UI-saved provider secrets unreadable; recovery requires re-entering
credentials and reconnecting accounts.

To remove all mock rows after experimenting with mock mode:

```bash
docker compose exec -T analytics-db psql -U analytics -d analytics -c \
  "DELETE FROM provider_connections WHERE provider_user_id LIKE 'mock-%';"
```