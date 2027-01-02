# MCP server and read-only API

`shortform-analytics` exposes a read-only Model Context Protocol (MCP)
interface for AI assistants, plus the plain HTTP endpoints the same tools use.
Authentication for everything below is `Authorization: Bearer <READ_API_TOKEN>`
(the value you set in `.env`). The read token cannot trigger syncs, read or
modify provider setup, or connect accounts.

## Tools

| Tool | Description |
|---|---|
| `list_content` | List Shorts, Reels, TikToks, or YouTube long-form videos with latest stats and percentile rank (optional `title`, `video_id`, `platform`, `account_id`, `content_type: "short" \| "long" \| "unknown" \| "all"`, `limit`) |
| `get_content` | Fetch full capability-aware metrics and historical snapshots for a single video or Short (`id`, optional `platform`) |
| `list_comments` | Fetch newest-first Shorts comments (optional `limit`, `since_days`, `account_id`) |
| `account_analytics` | Account-level KPIs, audience/watch-time timelines, rate summaries, and top items; omit `account_id` to list accounts and overview totals (optional `account_id`, `platform`, `from`, `to`) |

## Account freshness in MCP answers

`list_content`, `get_content`, `list_comments`, and `account_analytics` (when `account_id` is passed) include a top-level `accounts` list with each account's `status`, `lastSuccessfulSync`, `lastAttemptedSync`, `latestSyncStatus`, `stale`, `staleReason`, `testData`, `commentsCollected`, and `commentsNotCollectedReason`. When `account_analytics` omits `account_id`, there is no top-level `accounts` list—instead, `stale`, `staleReason`, and `testData` are added alongside each account's `status`, sync, and comment-collection fields on every entry of `items`. Check `stale` before relying on cached metrics: when a provider outage blocks a sync, the last successful snapshot is preserved and flagged rather than replaced. `testData: true` marks fabricated mock rows.

## Option 1: built-in Streamable HTTP (`/mcp`) — recommended

The web service serves MCP Streamable HTTP in-process at `POST /mcp`:

```bash
claude mcp add -s user --transport http \
  --header "Authorization: Bearer <READ_API_TOKEN>" \
  shortform-analytics \
  http://localhost:5010/mcp
```

Use your HTTPS reverse-proxy URL (for example `https://analytics.example.com/mcp`)
when connecting remotely, and keep the listener private to your LAN or VPN.

## Option 2: local stdio MCP server (`mcp/`)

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

Stdio options (`ANALYTICS_URL`, `ANALYTICS_TOKEN_FILE`): [mcp/README.md](../mcp/README.md).

## Read-only HTTP endpoints

The same bearer token grants read-only access to:

- `GET /api/overview`
- `GET /api/accounts`
- `GET /api/accounts/:id/analytics`
- `GET /api/content`
- `GET /api/content/:id`
- `GET /api/comments`
- `POST /mcp`