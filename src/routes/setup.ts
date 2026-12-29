import type { FastifyInstance } from "fastify";

import { parseBackfillSelection } from "../domain/setup.js";
import { isProviderName } from "../providers/registry.js";
import { ProviderConfigValidationError } from "../services/provider-config.js";
import type {
  SaveProviderConfigInput,
  SetupInitialSyncResult,
  SetupRouteDependencies,
} from "../services/setup.js";
import { InitialSyncInProgressError } from "../services/sync.js";
import { requireAuthenticated } from "./auth.js";

function parseProviderConfigBody(body: unknown): SaveProviderConfigInput | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const raw = body as Record<string, unknown>;
  if (typeof raw.clientId !== "string") return null;
  if (raw.clientSecret !== undefined && typeof raw.clientSecret !== "string") return null;
  if (raw.apiKey !== undefined && typeof raw.apiKey !== "string") return null;
  if (raw.redirectUri !== undefined && typeof raw.redirectUri !== "string") return null;
  if (raw.clearApiKey !== undefined && typeof raw.clearApiKey !== "boolean") return null;
  return {
    clientId: raw.clientId,
    clientSecret: raw.clientSecret,
    apiKey: raw.apiKey,
    redirectUri: raw.redirectUri,
    clearApiKey: raw.clearApiKey,
  };
}

export function registerSetupRoutes(
  app: FastifyInstance,
  dependencies: SetupRouteDependencies,
): void {
  app.get("/api/setup/context", async (request, reply) => {
    const identity = await requireAuthenticated(request, reply, dependencies.auth);
    if (!identity) return;
    return dependencies.getContext();
  });

  app.put("/api/setup/providers/:provider", async (request, reply) => {
    const identity = await requireAuthenticated(request, reply, dependencies.auth);
    if (!identity) return;

    const params = request.params as { provider?: string };
    if (!params.provider || !isProviderName(params.provider)) {
      return reply.code(404).send({ error: "provider_not_found", message: "Unsupported provider." });
    }
    if (!dependencies.saveProvider) {
      return reply.code(501).send({ error: "provider_config_unavailable" });
    }
    const payload = parseProviderConfigBody(request.body);
    if (!payload) {
      return reply.code(400).send({
        error: "invalid_provider_config",
        message: "Provide a valid JSON payload with clientId.",
      });
    }

    try {
      const provider = await dependencies.saveProvider(params.provider, payload);
      return reply.code(200).send({ provider });
    } catch (error) {
      if (error instanceof ProviderConfigValidationError) {
        return reply.code(400).send({ error: error.code, message: error.message });
      }
      throw error;
    }
  });

  app.delete("/api/setup/providers/:provider", async (request, reply) => {
    const identity = await requireAuthenticated(request, reply, dependencies.auth);
    if (!identity) return;

    const params = request.params as { provider?: string };
    if (!params.provider || !isProviderName(params.provider)) {
      return reply.code(404).send({ error: "provider_not_found", message: "Unsupported provider." });
    }
    if (!dependencies.deleteProvider) {
      return reply.code(501).send({ error: "provider_config_unavailable" });
    }

    const provider = await dependencies.deleteProvider(params.provider);
    return reply.code(200).send({ provider });
  });

  app.post("/api/setup/initial-sync", async (request, reply) => {
    const identity = await requireAuthenticated(request, reply, dependencies.auth);
    if (!identity) return;

    let selection;
    try {
      selection = parseBackfillSelection(request.body);
    } catch {
      return reply.code(400).send({ error: "invalid_backfill_selection" });
    }
    let items: SetupInitialSyncResult[];
    try {
      items = await dependencies.initialSync(selection);
    } catch (error) {
      if (error instanceof InitialSyncInProgressError) {
        return reply.code(409).send({ error: "initial_sync_in_progress" });
      }
      throw error;
    }
    if (items.length === 0) {
      return reply.code(409).send({ error: "no_pending_accounts" });
    }
    return reply.code(202).send({ items });
  });
}
