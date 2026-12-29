import { randomUUID } from "node:crypto";

import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import type { FastifyInstance } from "fastify";

import { createAnalyticsMcpServer } from "../../mcp/src/tools.js";
import { parseAccountAnalyticsRange } from "../services/account-analytics.js";
import { parseContentQuery } from "../services/content-query.js";
import type { AnalyticsRouteDependencies } from "../services/leaderboard.js";
import { requireReadApiToken } from "./auth.js";

/** MCP answer options: the staleness threshold, and a clock tests can pin. */
export type McpOptions = { now?: () => Date; staleAfterMs?: number };

type McpDependencies = { readApiToken?: string | undefined; analytics: AnalyticsRouteDependencies; options?: McpOptions | undefined };
type Session = { transport: StreamableHTTPServerTransport };

export function registerMcpRoutes(app: FastifyInstance, dependencies: McpDependencies): void {
  const sessions = new Map<string, Session>();

  app.all("/mcp", async (request, reply) => {
    if (!requireReadApiToken(request, reply, dependencies.readApiToken)) return;

    const sessionHeader = request.headers["mcp-session-id"];
    const sessionId = Array.isArray(sessionHeader) ? sessionHeader[0] : sessionHeader;
    let transport = sessionId ? sessions.get(sessionId)?.transport : undefined;

    if (!transport && request.method === "POST" && !sessionId && isInitializeRequest(request.body)) {
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: randomUUID,
        onsessioninitialized: (id) => { sessions.set(id, { transport: transport! }); },
      });
      transport.onclose = () => {
        if (transport?.sessionId) sessions.delete(transport.sessionId);
      };
      await createAnalyticsMcpServer({
        listAccounts: dependencies.analytics.listAccounts,
        listContent: dependencies.analytics.listContent && ((query) => dependencies.analytics.listContent!(parseContentQuery({
          q: query.search,
          platform: query.platform,
          accountId: query.accountId,
          contentType: query.contentType,
          limit: query.limit,
        }))),
        getContentDetail: dependencies.analytics.getContentDetail,
        overview: dependencies.analytics.overview,
        listComments: dependencies.analytics.listComments,
        getAccountAnalytics: dependencies.analytics.getAccountAnalytics && ((id, range) => dependencies.analytics.getAccountAnalytics!(
          id,
          parseAccountAnalyticsRange({ from: range.fromDate, to: range.toDate }),
        )),
        now: dependencies.options?.now,
        staleAfterMs: dependencies.options?.staleAfterMs,
      }).connect(transport);
    }

    if (!transport) {
      return reply.code(sessionId ? 404 : 400).send({ jsonrpc: "2.0", error: { code: -32000, message: "MCP session not found" }, id: null });
    }

    reply.hijack();
    await transport.handleRequest(request.raw, reply.raw, request.body);
  });
}
