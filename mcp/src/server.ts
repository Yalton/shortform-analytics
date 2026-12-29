#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createAnalyticsMcpServer } from "./tools.js";
import { apiGet, configFromEnv } from "./api.js";

const config = configFromEnv();
const server = createAnalyticsMcpServer({
  listAccounts: async () => (await apiGet(config, "/api/accounts")).items,
  listContent: async (query) => apiGet(config, "/api/content", {
    q: query.search ?? undefined,
    platform: query.platform ?? undefined,
    accountId: query.accountId ?? undefined,
    contentType: query.contentType,
    limit: query.limit,
  }),
  getContentDetail: async (id, options) => apiGet(config, `/api/content/${id}`, {
    platform: options?.platform ?? undefined,
  }),
  overview: async (options) => apiGet(config, "/api/overview", {
    platform: options?.platform ?? undefined,
  }),
  listComments: async (query) => {
    const data = await apiGet(config, "/api/comments", {
      limit: query.limit,
      since_days: query.sinceDays,
      account_id: query.accountId ?? undefined,
    });
    return data.comments ?? [];
  },
  getAccountAnalytics: async (id, range) => apiGet(config, `/api/accounts/${id}/analytics`, { from: range.fromDate ?? undefined, to: range.toDate ?? undefined }),
});

await server.connect(new StdioServerTransport());
