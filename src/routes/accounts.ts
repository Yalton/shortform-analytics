import type { FastifyInstance } from "fastify";
import { z } from "zod";

import { requireAuthenticated, requireReader } from "./auth.js";
import type { AuthService } from "../services/auth.js";
import {
  AccountAnalyticsQueryError,
  parseAccountAnalyticsRange,
} from "../services/account-analytics.js";
import type { AnalyticsRouteDependencies } from "../services/leaderboard.js";

const accountIdSchema = z.string().uuid();

export function registerAccountRoutes(
  app: FastifyInstance,
  dependencies: { auth: AuthService; readApiToken?: string | undefined; analytics: AnalyticsRouteDependencies },
): void {
  app.get("/api/accounts", async (request, reply) => {
    const identity = await requireReader(request, reply, dependencies);
    if (!identity) return;
    return { items: await dependencies.analytics.listAccounts() };
  });

  app.get("/api/accounts/:accountId/analytics", async (request, reply) => {
    const identity = await requireReader(request, reply, dependencies);
    if (!identity) return;

    const params = request.params as { accountId?: string };
    const accountId = accountIdSchema.safeParse(params.accountId);
    if (!accountId.success) return reply.code(400).send({ error: "account_id_invalid" });

    let range;
    try {
      range = parseAccountAnalyticsRange(request.query);
    } catch (error) {
      if (error instanceof AccountAnalyticsQueryError) {
        return reply.code(400).send({ error: error.code, field: error.field });
      }
      throw error;
    }

    if (!dependencies.analytics.getAccountAnalytics) {
      return reply.code(503).send({ error: "account_analytics_unavailable" });
    }

    const payload = await dependencies.analytics.getAccountAnalytics(accountId.data, range);
    if (!payload) return reply.code(404).send({ error: "account_not_found" });
    return payload;
  });

  app.post("/api/accounts/:accountId/sync", async (request, reply) => {
    const identity = await requireAuthenticated(request, reply, dependencies.auth);
    if (!identity) return;
    const params = request.params as { accountId?: string };
    if (!params.accountId) return reply.code(400).send({ error: "account_id_missing" });
    const result = await dependencies.analytics.syncAccount(params.accountId);
    return reply.code(202).send(result);
  });
}
