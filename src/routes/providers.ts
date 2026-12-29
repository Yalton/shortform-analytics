import type { FastifyInstance } from "fastify";

import { toSafeError } from "../domain/errors.js";
import { requireAuthenticated } from "./auth.js";
import type { AuthService } from "../services/auth.js";
import { ProviderNotConfiguredError } from "../services/provider-config.js";
import type { ProviderRegistry } from "../providers/registry.js";

export type ProviderRouteDependencies = {
  auth: AuthService;
  registry: ProviderRegistry;
};

export function registerProviderRoutes(
  app: FastifyInstance,
  dependencies: ProviderRouteDependencies,
): void {
  app.get("/api/providers/:provider/connect/start", async (request, reply) => {
    const identity = await requireAuthenticated(request, reply, dependencies.auth);
    if (!identity) return;
    const params = request.params as { provider?: string };
    const entry = params.provider ? dependencies.registry.get(params.provider) : undefined;
    if (!entry) return reply.code(404).send({ error: "provider_not_found" });
    try {
      return reply.redirect(await entry.oauth.start());
    } catch (error) {
      if (error instanceof ProviderNotConfiguredError) {
        return reply.code(400).send({ error: "provider_not_configured", message: error.message });
      }
      throw error;
    }
  });

  app.get("/api/providers/:provider/connect/callback", async (request, reply) => {
    const identity = await requireAuthenticated(request, reply, dependencies.auth);
    if (!identity) return;
    const params = request.params as { provider?: string };
    const entry = params.provider ? dependencies.registry.get(params.provider) : undefined;
    if (!entry) return reply.code(404).send({ error: "provider_not_found" });

    const query = request.query as Partial<{ code: string; state: string }>;
    if (!query.code || !query.state) {
      return reply.code(400).send({ error: "oauth_parameters_missing" });
    }
    try {
      await entry.oauth.complete({ code: query.code, state: query.state });
      return reply.redirect("/");
    } catch (error) {
      if (error instanceof ProviderNotConfiguredError) {
        return reply.code(400).send({ error: "provider_not_configured", message: error.message });
      }
      const safe = toSafeError(error, crypto.randomUUID());
      return reply.code(400).send({ error: "oauth_failed", ...safe });
    }
  });

  for (const path of ["start", "callback"] as const) {
    app.get(`/api/youtube/connect/${path}`, async (request, reply) => {
      const queryIndex = request.url.indexOf("?");
      const search = queryIndex >= 0 ? request.url.slice(queryIndex) : "";
      return reply.redirect(`/api/providers/youtube/connect/${path}${search}`);
    });
  }
}
