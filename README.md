# Shortform Analytics

A self-hosted, local-first analytics dashboard and MCP server for your own YouTube Shorts, TikTok, and Instagram Reels, built on official OAuth APIs and your own PostgreSQL — no scraping, no third-party SaaS analytics, no telemetry.

![Shortform Analytics Overview](docs/screenshots/overview.png)

## Who it is for

You post short-form video on more than one platform and want one honest, private
place to see how your own channels perform: cross-posted Shorts merged side by
side, per-platform breakdowns, and a read-only API your AI agents can query
directly. Everything runs on a machine you control.

Do not use it if:

- You only need stats for one platform — that platform's own studio app is simpler.
- You do not want to run and maintain a server, a database, and OAuth apps.
- You want other people's channels scraped — official APIs only, no scraping.

## Quick start

**Prerequisites:** Docker with Compose v2.

```bash
git clone https://github.com/Yalton/shortform-analytics.git
cd shortform-analytics
cp .env.example .env
```

Generate the three secrets and paste them into `.env`:

```bash
openssl rand -base64 32   # -> TOKEN_ENCRYPTION_KEY (encrypts stored credentials)
openssl rand -hex 32      # -> BOOTSTRAP_SECRET (used once to create your admin account)
openssl rand -hex 32      # -> READ_API_TOKEN (read-only API and MCP clients)
```

Also set `POSTGRES_PASSWORD` in `.env` (and the matching password inside
`DATABASE_URL`). Then build and start the stack; database migrations run
automatically on startup:

```bash
docker compose up -d --build
curl --fail http://localhost:5010/health
curl --fail http://localhost:5010/ready
```

Open `http://localhost:5010/#setup`, create your single admin account with your
`BOOTSTRAP_SECRET`, then connect YouTube, TikTok, or Instagram under **Connect
providers** — full per-provider setup: [docs/providers.md](docs/providers.md).

> [!WARNING]
> Back `TOKEN_ENCRYPTION_KEY` up separately from the database. If the key is
> lost, stored OAuth tokens and provider secrets become unreadable and every
> account must be reconnected.

### Connect a client (AI agents)

The web service exposes a read-only Model Context Protocol endpoint at
`POST /mcp`, authenticated with `READ_API_TOKEN`:

```bash
claude mcp add -s user --transport http \
  --header "Authorization: Bearer <READ_API_TOKEN>" \
  shortform-analytics \
  http://localhost:5010/mcp
```

Tool and endpoint reference, and the stdio alternative in `mcp/`:
[docs/mcp-api.md](docs/mcp-api.md). Check each account's `stale` and `testData`
flags (in the top-level `accounts` list, or on each entry of `items` when
`account_analytics` omits `account_id`) before relying on the numbers.

## An example

Ask the read API which of your Shorts is performing, for an AI agent or a
script:

```bash
curl -s -H "Authorization: Bearer <READ_API_TOKEN>" \
  'http://localhost:5010/api/content?content_type=short&sort=views&limit=5'
```

The response lists the top five Shorts, newest data first, each with its
platform, title, and capability-aware metrics (view counts, engagement rate,
average viewed percentage). A Short cross-posted to YouTube and TikTok appears
once with combined directional views and a per-platform breakdown, so the
dashboard and the API agree on what "one Short" means.

## Configuration

One `.env` file next to `docker-compose.yml` (see `.env.example`). The knobs
people actually set:

| Variable | Purpose |
|---|---|
| `TOKEN_ENCRYPTION_KEY` | AES-256-GCM key for stored credentials and tokens |
| `BOOTSTRAP_SECRET` | One-time secret to create the admin account |
| `READ_API_TOKEN` | Bearer token for read-only API and MCP clients |
| `POSTGRES_PASSWORD` | Database password |
| `APP_BASE_URL` + `COOKIE_SECURE` | Public HTTPS URL when behind a reverse proxy |
| `SYNC_INTERVAL_MS` | Background sync cadence (default every 6 hours) |

Back up the database dump and `TOKEN_ENCRYPTION_KEY` together but separately;
reverse-proxy setup and restore steps: [docs/configuration.md](docs/configuration.md).
Full environment reference: the same file.

To rotate `READ_API_TOKEN` without an outage, see [Rotating the read token](docs/configuration.md#rotating-the-read-token).

## Status and known limits

- Pre-1.0 (v0.1.0), built and run by its author for their own channels.
- Single operator: no public registration, no multi-user roles.
- Metrics stay honest but partial: platforms that do not expose a metric show
  `—`, never a fabricated zero. Cross-platform view totals are directional,
  not audited.
- Provider sharp edges: Google expires refresh tokens after 7 days while the
  OAuth app is in Testing status (publish it); TikTok requires an HTTPS
  callback URI; YouTube comment ingestion needs an extra read-only API key.

## Development

Node.js 22+, npm 10+, and PostgreSQL 17 (for live server runs; unit and route
tests need no external database):

```bash
npm ci && (cd mcp && npm ci)
npm test -- --run
npm run typecheck
npm run build && (cd mcp && npm run build)
npm run dev          # web server
npm run dev:worker   # background sync worker
```

Product scope: [PRODUCT.md](PRODUCT.md). Visual design: [DESIGN.md](DESIGN.md).
Architecture and environment catalog: [ARCHITECTURE.md](ARCHITECTURE.md).

## License

MIT — see [LICENSE](LICENSE).