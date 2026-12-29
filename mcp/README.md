# shortform-analytics MCP server

Read-only stdio MCP server over the analytics read API. Tools: `list_content`, `get_content`, `list_comments`, `account_analytics`.
`list_content` and `list_comments` take an optional `account_id`. Every answer carries an `accounts` list with each account's
status, last good sync, `stale` flag and `testData` flag. See "Account freshness in MCP answers" in the root README.

Build: `cd mcp && npm ci && npm run build`. Run: `node mcp/dist/src/server.js`.
Test (needs the live service and token): `cd mcp && npm test`.

Env: `ANALYTICS_URL` (default `http://localhost:5010`), `ANALYTICS_TOKEN_FILE`
(default `~/.config/shortform-analytics/token`, mode 600, holds `READ_API_TOKEN`).
Register: `claude mcp add -s user shorts-analytics -- node <repo>/mcp/dist/src/server.js`.
For Streamable HTTP access directly from the web service (`POST /mcp`), see the root README.
