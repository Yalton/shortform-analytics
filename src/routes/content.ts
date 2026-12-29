import type { FastifyInstance } from "fastify";
import { z } from "zod";

import { requireReader } from "./auth.js";
import type { AuthService } from "../services/auth.js";
import { CommentQueryError, parseCommentQuery } from "../services/comments.js";
import { ContentQueryError, parseContentQuery } from "../services/content-query.js";
import type { AnalyticsRouteDependencies } from "../services/leaderboard.js";

const contentIdSchema = z.string().uuid();

export function registerContentRoutes(
  app: FastifyInstance,
  dependencies: { auth: AuthService; readApiToken?: string | undefined; analytics: AnalyticsRouteDependencies },
): void {
  app.get("/api/content", async (request, reply) => {
    const identity = await requireReader(request, reply, dependencies);
    if (!identity) return;
    if (!dependencies.analytics.listContent) {
      return reply.code(501).send({ error: "content_not_configured" });
    }
    let query;
    try {
      query = parseContentQuery(request.query);
    } catch (error) {
      if (error instanceof ContentQueryError) {
        return reply.code(400).send({ error: "invalid_query", field: error.field });
      }
      throw error;
    }
    const page = await dependencies.analytics.listContent(query);
    return {
      items: page.items,
      nextCursor: page.nextCursor,
      capabilities: dependencies.analytics.capabilities
        ? await dependencies.analytics.capabilities()
        : {},
    };
  });

  app.get("/api/comments", async (request, reply) => {
    const identity = await requireReader(request, reply, dependencies);
    if (!identity) return;
    if (!dependencies.analytics.listComments) {
      return reply.code(501).send({ error: "comments_not_configured" });
    }
    let query;
    try {
      query = parseCommentQuery(request.query);
    } catch (error) {
      if (error instanceof CommentQueryError) {
        return reply.code(400).send({ error: "invalid_query", field: error.field });
      }
      throw error;
    }
    const comments = await dependencies.analytics.listComments(query);
    return { comments };
  });

  app.get("/api/content/:contentId", async (request, reply) => {
    const identity = await requireReader(request, reply, dependencies);
    if (!identity) return;
    if (!dependencies.analytics.getContentDetail) {
      return reply.code(501).send({ error: "content_not_configured" });
    }

    const params = request.params as { contentId?: string };
    const parsed = contentIdSchema.safeParse(params.contentId);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_content_id" });

    const rawPlatform = (request.query as { platform?: unknown } | undefined)?.platform;
    const platform = typeof rawPlatform === "string" && rawPlatform.length > 0 ? rawPlatform : undefined;

    const detail = platform
      ? await dependencies.analytics.getContentDetail(parsed.data, { platform })
      : await dependencies.analytics.getContentDetail(parsed.data);
    if (!detail) return reply.code(404).send({ error: "content_not_found" });
    return detail;
  });
}
