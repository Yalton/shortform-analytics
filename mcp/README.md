# shortform-analytics MCP server

Read-only stdio MCP server over the analytics read API. Tools: `list_content`, `get_content`, `list_comments`, `account_analytics`.
`list_content`, `list_comments`, and `account_analytics` take an optional `account_id`. `list_content`, `get_content`, `list_comments`, and `account_analytics` (with `account_id`) return a top-level `accounts` freshness list with each account's
status, `lastSuccessfulSync`, `latestSyncStatus`, `stale`, `staleReason`, `testData`, `commentsCollected`, and `commentsNotCollectedReason`. When `account_analytics` omits `account_id`, there is no top-level `accounts` list—instead, `stale`, `staleReason`, and `testData` are added alongside each account's status, sync, and comment-collection fields on every entry of `items`. See "Account freshness in MCP answers" in [docs/mcp-api.md](../docs/mcp-api.md).

Build: `cd mcp && npm ci && npm run build`. Run: `node mcp/dist/src/server.js`.
Test (needs the live service and token): `cd mcp && npm test`.

Env: `ANALYTICS_URL` (default `http://localhost:5010`), `ANALYTICS_TOKEN_FILE`
(default `~/.config/shortform-analytics/token`, mode 600, holds `READ_API_TOKEN`).
Register: `claude mcp add -s user shorts-analytics -- node <repo>/mcp/dist/src/server.js`.
For Streamable HTTP access directly from the web service (`POST /mcp`), see the root README.
