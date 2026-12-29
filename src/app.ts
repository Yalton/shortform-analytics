import cookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";

import { registerHealthRoutes, type HealthDependencies } from "./routes/health.js";
import {
  registerAuthRoutes,
  type AuthRouteDependencies,
} from "./routes/auth.js";
import {
  registerProviderRoutes,
} from "./routes/providers.js";
import { registerAccountRoutes } from "./routes/accounts.js";
import { registerContentRoutes } from "./routes/content.js";
import { registerOverviewRoutes } from "./routes/overview.js";
import { registerMcpRoutes, type McpOptions } from "./routes/mcp.js";
import type { AnalyticsRouteDependencies } from "./services/leaderboard.js";
import { registerSetupRoutes } from "./routes/setup.js";
import type { SetupRouteDependencies } from "./services/setup.js";
import type { ProviderRegistry } from "./providers/registry.js";

export type AppDependencies = {
  health: HealthDependencies;
  auth?: AuthRouteDependencies;
  providers?: { registry: ProviderRegistry };
  analytics?: AnalyticsRouteDependencies;
  setup?: Omit<SetupRouteDependencies, "auth">;
  staticRoot?: string;
  mcp?: McpOptions;
};

export function buildApp(dependencies: AppDependencies): FastifyInstance {
  const app = Fastify({ logger: false });
  app.register(cookie);
  registerHealthRoutes(app, dependencies.health);
  if (dependencies.auth) {
    registerAuthRoutes(app, {
      ...dependencies.auth,
      ...(dependencies.setup ? { getSetupContext: dependencies.setup.getContext } : {}),
    });
  }
  if (dependencies.auth && dependencies.providers) {
    registerProviderRoutes(app, {
      auth: dependencies.auth.service,
      registry: dependencies.providers.registry,
    });
  }
  if (dependencies.auth && dependencies.analytics) {
    registerMcpRoutes(app, {
      readApiToken: dependencies.auth.readApiToken,
      analytics: dependencies.analytics,
      options: dependencies.mcp,
    });
    registerAccountRoutes(app, {
      auth: dependencies.auth.service,
      readApiToken: dependencies.auth.readApiToken,
      analytics: dependencies.analytics,
    });
    registerContentRoutes(app, {
      auth: dependencies.auth.service,
      readApiToken: dependencies.auth.readApiToken,
      analytics: dependencies.analytics,
    });
    registerOverviewRoutes(app, {
      auth: dependencies.auth.service,
      readApiToken: dependencies.auth.readApiToken,
      analytics: dependencies.analytics,
    });
  }
  if (dependencies.auth && dependencies.setup) {
    registerSetupRoutes(app, {
      auth: dependencies.auth.service,
      ...dependencies.setup,
    });
  }
  if (dependencies.staticRoot) {
    app.register(fastifyStatic, {
      root: dependencies.staticRoot,
      prefix: "/",
    });
  }
  return app;
}
