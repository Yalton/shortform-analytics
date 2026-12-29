import { describe, expect, it } from "vitest";

import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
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

function appWith(token: string | undefined) {
  const calls = { sync: 0, initialSync: 0 };
  const auth = new AuthService(new MemoryAuthStore(), { bootstrapSecret });
  const app = buildApp({
    health: { databaseReady: async () => true },
    auth: { service: auth, cookieSecure: false, ...(token === undefined ? {} : { readApiToken: token }) },
    analytics: {
      listAccounts: async () => [{ id: accountId, provider: "youtube", displayName: "Studio Channel", status: "healthy" }],
      syncAccount: async () => { calls.sync += 1; return { status: "completed", syncRunId: "run-1" }; },
      listContent: async () => ({ items: [], nextCursor: null }),
      getContentDetail: async () => ({ id: contentId }),
      overview: async () => ({ platforms: [] }),
      getAccountAnalytics: async () => ({ account: { id: accountId } }),
    } as never,
    setup: {
      context: async () => ({}),
      startInitialSync: async () => { calls.initialSync += 1; return {}; },
    } as never,
  });
  return { app, calls };
}

const bearer = { authorization: `Bearer ${readApiToken}` };
const readRoutes = [
  "/api/overview",
  "/api/accounts",
  `/api/accounts/${accountId}/analytics`,
  "/api/content",
  `/api/content/${contentId}`,
];

describe("read API token", () => {
  it.each(readRoutes)("opens GET %s", async (url) => {
    const { app } = appWith(readApiToken);
    const response = await app.inject({ method: "GET", url, headers: bearer });
    expect(response.statusCode).toBe(200);
    await app.close();
  });

  it.each(readRoutes)("rejects a wrong token on GET %s", async (url) => {
    const { app } = appWith(readApiToken);
    const response = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${readApiToken}x` } });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "authentication_required" });
    await app.close();
  });

  it.each([undefined, ""])("is off when the token is %j", async (configured) => {
    const { app } = appWith(configured);
    for (const value of ["Bearer ", "Bearer undefined", `Bearer ${readApiToken}`]) {
      const response = await app.inject({ method: "GET", url: "/api/content", headers: { authorization: value } });
      expect(response.statusCode).toBe(401);
    }
    await app.close();
  });

  it("does not let a wrong token fall back to a valid session", async () => {
    const { app } = appWith(readApiToken);
    await app.inject({ method: "POST", url: "/api/setup", payload: { username: "admin", password: "long-enough-password", bootstrapSecret } });
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "admin", password: "long-enough-password" } });
    const cookie = login.headers["set-cookie"] as string;
    const response = await app.inject({ method: "GET", url: "/api/accounts", headers: { cookie, authorization: "Bearer wrong" } });
    expect(response.statusCode).toBe(401);
    const session = await app.inject({ method: "GET", url: "/api/accounts", headers: { cookie } });
    expect(session.statusCode).toBe(200);
    await app.close();
  });

  it("cannot start a sync, read setup or the session, or connect a provider", async () => {
    const { app, calls } = appWith(readApiToken);
    const refused: Array<["GET" | "POST", string]> = [
      ["POST", `/api/accounts/${accountId}/sync`],
      ["GET", "/api/setup/context"],
      ["POST", "/api/setup/initial-sync"],
    ];
    for (const [method, url] of refused) {
      const response = await app.inject({ method, url, headers: bearer });
      expect(response.statusCode, `${method} ${url}`).toBe(401);
    }
    const session = await app.inject({ method: "GET", url: "/api/auth/session", headers: bearer });
    expect(session.json().authenticated).not.toBe(true);
    expect(calls).toEqual({ sync: 0, initialSync: 0 });
    await app.close();
  });

  it("must be at least 32 bytes when set, and may be blank", () => {
    const base = { TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"), BOOTSTRAP_SECRET: "a".repeat(32) };
    expect(() => loadConfig({ ...base, READ_API_TOKEN: "short" })).toThrow("READ_API_TOKEN must be at least 32 bytes when set");
    expect(loadConfig(base).readApiToken).toBe("");
    expect(loadConfig({ ...base, READ_API_TOKEN: readApiToken }).readApiToken).toBe(readApiToken);
  });
});
