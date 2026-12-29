import type { FastifyInstance } from "fastify";

import { requireReader } from "./auth.js";
import type { AuthService } from "../services/auth.js";
import type { AnalyticsRouteDependencies } from "../services/leaderboard.js";

export function registerOverviewRoutes(
  app: FastifyInstance,
  dependencies: { auth: AuthService; readApiToken?: string | undefined; analytics: AnalyticsRouteDependencies },
): void {
  app.get("/api/overview", async (request, reply) => {
    const identity = await requireReader(request, reply, dependencies);
    if (!identity) return;
    if (!dependencies.analytics.overview) {
      return reply.code(501).send({ error: "overview_not_configured" });
    }
    const rawPlatform = (request.query as { platform?: unknown } | undefined)?.platform;
    const platform = typeof rawPlatform === "string" && rawPlatform.length > 0 ? rawPlatform : undefined;
    return platform
      ? dependencies.analytics.overview({ platform })
      : dependencies.analytics.overview();
  });
}
