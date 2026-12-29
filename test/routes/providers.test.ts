import { describe, expect, it } from "vitest";

import { buildApp } from "../../src/app.js";
import { AuthService, type AuthStore } from "../../src/services/auth.js";
import { createProviderRegistry } from "../../src/providers/registry.js";
import type { ProviderAdapter } from "../../src/providers/types.js";
import { ProviderNotConfiguredError } from "../../src/services/provider-config.js";

const bootstrapSecret = "bootstrap-secret-for-tests-32-characters";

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

const fakeAdapter = {
  provider: "youtube",
  describeCapabilities: () => ({ contentTypes: [], metrics: {} }),
  listAccounts: async () => [],
  syncAccount: async () => { throw new Error("not used"); },
} as unknown as ProviderAdapter;

function appWithProviders(names: Array<"youtube" | "tiktok">) {
  const auth = new AuthService(new MemoryAuthStore(), { bootstrapSecret });
  const registry = createProviderRegistry(
    names.map((name) => ({
      name,
      displayName: name,
      adapter: fakeAdapter,
      oauth: {
        start: async () => `https://example.test/${name}/authorize`,
        complete: async () => undefined,
        refreshAccessToken: async () => ({ accessToken: "token", tokenExpiresAt: null }),
      },
    })),
  );
  return buildApp({
    health: { databaseReady: async () => true },
    auth: { service: auth, cookieSecure: false },
    providers: { registry },
  });
}

async function signIn(app: ReturnType<typeof appWithProviders>) {
  await app.inject({
    method: "POST",
    url: "/api/setup",
    payload: { username: "admin", password: "long-enough-password", bootstrapSecret },
  });
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "admin", password: "long-enough-password" },
  });
  return login.headers["set-cookie"] as string;
}

describe("provider connect routes", () => {
  it("redirects to the provider's authorization URL", async () => {
    const app = appWithProviders(["youtube"]);
    const cookie = await signIn(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/providers/youtube/connect/start",
      headers: { cookie },
    });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe("https://example.test/youtube/authorize");
    await app.close();
  });

  it("serves each registered provider from the same route", async () => {
    const app = appWithProviders(["youtube", "tiktok"]);
    const cookie = await signIn(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/providers/tiktok/connect/start",
      headers: { cookie },
    });

    expect(response.headers.location).toBe("https://example.test/tiktok/authorize");
    await app.close();
  });

  it("returns 404 for a provider that is not registered", async () => {
    const app = appWithProviders(["youtube"]);
    const cookie = await signIn(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/providers/tiktok/connect/start",
      headers: { cookie },
    });

    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it("returns 404 for a name that is not a provider", async () => {
    const app = appWithProviders(["youtube"]);
    const cookie = await signIn(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/providers/myspace/connect/start",
      headers: { cookie },
    });

    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it("requires authentication", async () => {
    const app = appWithProviders(["youtube"]);

    const response = await app.inject({
      method: "GET",
      url: "/api/providers/youtube/connect/start",
    });

    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it("rejects a callback missing its code or state", async () => {
    const app = appWithProviders(["youtube"]);
    const cookie = await signIn(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/providers/youtube/connect/callback?code=abc",
      headers: { cookie },
    });

    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it("redirects the legacy YouTube start path to the parameterized one", async () => {
    const app = appWithProviders(["youtube"]);
    const cookie = await signIn(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/youtube/connect/start",
      headers: { cookie },
    });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe("/api/providers/youtube/connect/start");
    await app.close();
  });

  it("preserves the query string when redirecting the legacy callback", async () => {
    const app = appWithProviders(["youtube"]);
    const cookie = await signIn(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/youtube/connect/callback?code=abc&state=xyz",
      headers: { cookie },
    });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe(
      "/api/providers/youtube/connect/callback?code=abc&state=xyz",
    );
    await app.close();
  });

  it("returns 400 provider_not_configured when credentials have not been set yet", async () => {
    const auth = new AuthService(new MemoryAuthStore(), { bootstrapSecret });
    const registry = createProviderRegistry([
      {
        name: "tiktok",
        displayName: "TikTok",
        adapter: fakeAdapter,
        oauth: {
          start: async () => { throw new ProviderNotConfiguredError("tiktok"); },
          complete: async () => { throw new ProviderNotConfiguredError("tiktok"); },
          refreshAccessToken: async () => ({ accessToken: "token", tokenExpiresAt: null }),
        },
      },
    ]);
    const app = buildApp({
      health: { databaseReady: async () => true },
      auth: { service: auth, cookieSecure: false },
      providers: { registry },
    });
    const cookie = await signIn(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/providers/tiktok/connect/start",
      headers: { cookie },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: "provider_not_configured" });
    await app.close();
  });
});
