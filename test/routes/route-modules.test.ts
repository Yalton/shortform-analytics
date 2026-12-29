import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";

import { registerAccountRoutes } from "../../src/routes/accounts.js";
import { registerAuthRoutes, SESSION_COOKIE_NAME } from "../../src/routes/auth.js";
import { registerContentRoutes } from "../../src/routes/content.js";
import { registerHealthRoutes } from "../../src/routes/health.js";
import { registerOverviewRoutes } from "../../src/routes/overview.js";
import { registerProviderRoutes } from "../../src/routes/providers.js";
import { registerSetupRoutes } from "../../src/routes/setup.js";
import { createProviderRegistry } from "../../src/providers/registry.js";
import type { ProviderAdapter } from "../../src/providers/types.js";
import { AuthService, type AuthStore } from "../../src/services/auth.js";

const bootstrapSecret = "bootstrap-secret-for-tests-32-characters";
const readApiToken = "read-api-token-for-tests-0123456789abcdef";
const accountId = "123e4567-e89b-12d3-a456-426614174000";
const contentId = "123e4567-e89b-12d3-a456-426614174001";

class MemoryAuthStore implements AuthStore {
  private user: { id: string; username: string; passwordHash: string } | null = null;
  private session: { userId: string; digest: string; expiresAt: Date } | null = null;
  async countUsers() { return this.user ? 1 : 0; }
  async createInitialUser(input: { username: string; passwordHash: string }) { if (this.user) return null; return this.createUser(input); }
  async createUser(input: { username: string; passwordHash: string }) { this.user = { id: "user-1", ...input }; return this.user; }
  async findUserByUsername(username: string) { return this.user?.username === username ? this.user : null; }
  async createSession(session: { userId: string; digest: string; expiresAt: Date }) { this.session = session; }
  async findSessionByDigest(digest: string) { return this.session?.digest === digest ? this.session : null; }
  async deleteSession() { this.session = null; }
}

/** Registers every src/routes module on a bare Fastify instance, without buildApp. */
function routeModulesApp(): FastifyInstance {
  const app = Fastify({ logger: false });
  app.register(cookie);
  const auth = new AuthService(new MemoryAuthStore(), { bootstrapSecret });
  const analytics = {
    listAccounts: async () => [{ id: accountId, provider: "youtube", displayName: "Studio Channel", status: "healthy" }],
    syncAccount: async () => ({ status: "completed", syncRunId: "run-1" }),
    listContent: async () => ({ items: [], nextCursor: null }),
    getContentDetail: async () => ({ id: contentId }),
    listComments: async () => [],
    overview: async () => ({ platforms: [] }),
    getAccountAnalytics: async () => ({ account: { id: accountId } }),
  } as never;
  const registry = createProviderRegistry([
    {
      name: "youtube",
      displayName: "YouTube",
      adapter: { provider: "youtube" } as unknown as ProviderAdapter,
      oauth: {
        start: async () => "https://example.test/youtube/authorize",
        complete: async () => undefined,
        refreshAccessToken: async () => ({ accessToken: "token", tokenExpiresAt: null }),
      },
    },
  ]);

  registerHealthRoutes(app, { databaseReady: async () => true });
  registerAuthRoutes(app, { service: auth, cookieSecure: false });
  registerProviderRoutes(app, { auth, registry });
  registerAccountRoutes(app, { auth, readApiToken, analytics });
  registerContentRoutes(app, { auth, readApiToken, analytics });
  registerOverviewRoutes(app, { auth, readApiToken, analytics });
  registerSetupRoutes(app, {
    auth,
    getContext: async () => ({}) as never,
    initialSync: async () => [],
  });
  return app;
}

async function signIn(app: FastifyInstance): Promise<Record<string, string>> {
  const credentials = { username: "operator", password: "correct horse battery staple" };
  const setup = await app.inject({ method: "POST", url: "/api/setup", payload: { ...credentials, bootstrapSecret } });
  expect(setup.statusCode).toBe(201);
  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: credentials });
  expect(login.statusCode).toBe(200);
  const session = login.cookies.find((c) => c.name === SESSION_COOKIE_NAME);
  expect(session).toBeDefined();
  return { cookie: `${SESSION_COOKIE_NAME}=${session!.value}` };
}

// The auth scheme of each route, as documented in architecture/backend.c4.
const readerRoutes: Array<[string, string]> = [
  ["GET", "/api/accounts"],
  ["GET", `/api/accounts/${accountId}/analytics`],
  ["GET", "/api/content"],
  ["GET", `/api/content/${contentId}`],
  ["GET", "/api/comments"],
  ["GET", "/api/overview"],
];
const sessionOnlyRoutes: Array<[string, string]> = [
  ["POST", `/api/accounts/${accountId}/sync`],
  ["GET", "/api/providers/youtube/connect/start"],
  ["GET", "/api/providers/youtube/connect/callback?code=c&state=s"],
  ["GET", "/api/setup/context"],
  ["PUT", "/api/setup/providers/youtube"],
  ["DELETE", "/api/setup/providers/youtube"],
  ["POST", "/api/setup/initial-sync"],
];

describe("route modules", () => {
  it.each([["GET", "/health"], ["GET", "/ready"], ["GET", "/api/setup/status"], ["GET", "/api/auth/session"]])(
    "serves public %s %s without credentials",
    async (method, url) => {
      const app = routeModulesApp();
      const response = await app.inject({ method: method as "GET", url });
      expect(response.statusCode).toBe(200);
      await app.close();
    },
  );

  it.each([...readerRoutes, ...sessionOnlyRoutes])("rejects anonymous %s %s with 401", async (method, url) => {
    const app = routeModulesApp();
    const response = await app.inject({ method: method as "GET", url });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "authentication_required" });
    await app.close();
  });

  it.each(readerRoutes)("admits the read API token on %s %s", async (method, url) => {
    const app = routeModulesApp();
    const response = await app.inject({
      method: method as "GET",
      url,
      headers: { authorization: `Bearer ${readApiToken}` },
    });
    expect(response.statusCode).toBe(200);
    await app.close();
  });

  it.each(sessionOnlyRoutes)("refuses the read API token on %s %s", async (method, url) => {
    const app = routeModulesApp();
    const response = await app.inject({
      method: method as "GET",
      url,
      headers: { authorization: `Bearer ${readApiToken}` },
    });
    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it("opens reader routes to a session cookie and logs the session out", async () => {
    const app = routeModulesApp();
    const headers = await signIn(app);

    for (const [, url] of readerRoutes) {
      const response = await app.inject({ method: "GET", url, headers });
      expect(response.statusCode, url).toBe(200);
    }
    const session = await app.inject({ method: "GET", url: "/api/auth/session", headers });
    expect(session.json()).toEqual({ authenticated: true });

    const logout = await app.inject({ method: "POST", url: "/api/auth/logout", headers });
    expect(logout.statusCode).toBe(204);
    const after = await app.inject({ method: "GET", url: "/api/accounts", headers });
    expect(after.statusCode).toBe(401);
    await app.close();
  });

  it("redirects the legacy YouTube connect path to the provider route", async () => {
    const app = routeModulesApp();
    const response = await app.inject({ method: "GET", url: "/api/youtube/connect/callback?code=c&state=s" });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe("/api/providers/youtube/connect/callback?code=c&state=s");
    await app.close();
  });
});
