import { describe, expect, it } from "vitest";

import { buildApp } from "../../src/app.js";
import { AuthService, type AuthStore } from "../../src/services/auth.js";
import type { AccountAnalyticsDateRange, AccountAnalyticsResponse } from "../../src/services/account-analytics.js";
import { AccountAnalyticsCache } from "../../src/services/account-analytics-cache.js";

const bootstrapSecret = "bootstrap-secret-for-tests-32-characters";
const accountId = "123e4567-e89b-12d3-a456-426614174000";

const accountAnalyticsFixture: AccountAnalyticsResponse = {
  account: {
    id: accountId,
    provider: "youtube",
    displayName: "Studio Channel",
    followerCount: 100,
    status: "healthy",
    lastSuccessfulSync: null,
    lastAttemptedSync: null,
    errorCategory: null,
    errorMessage: null,
    analyticsDegraded: false,
  },
  range: { from: "2026-08-01", to: "2026-08-31" },
  capabilities: { contentTypes: [], metrics: {} },
  audience: null,
  summary: { shortFormCount: 0, rates: {} },
  engagementTimeline: { points: [], observationWindow: { from: null, to: null }, sampleSize: 0, state: "suppressed" },
  topContent: [],
};

class MemoryAuthStore implements AuthStore {
  private user: { id: string; username: string; passwordHash: string } | null = null;
  private session: { userId: string; digest: string; expiresAt: Date } | null = null;
  async countUsers() { return this.user ? 1 : 0; }
  async createInitialUser(input: { username: string; passwordHash: string }) { if (this.user) return null; return this.createUser(input); }
  async createUser(input: { username: string; passwordHash: string }) {
    this.user = { id: "user-1", ...input };
    return this.user;
  }
  async findUserByUsername(username: string) { return this.user?.username === username ? this.user : null; }
  async createSession(session: { userId: string; digest: string; expiresAt: Date }) { this.session = session; }
  async findSessionByDigest(digest: string) { return this.session?.digest === digest ? this.session : null; }
  async deleteSession() { this.session = null; }
}

async function authenticatedApp(overrides: {
  getAccountAnalytics?: (id: string, range: AccountAnalyticsDateRange) => Promise<AccountAnalyticsResponse | null>;
  syncAccount?: (id: string) => Promise<unknown>;
} = {}) {
  const auth = new AuthService(new MemoryAuthStore(), { bootstrapSecret });
  const analytics = {
    listAccounts: async () => [{ id: accountId, provider: "youtube", displayName: "Studio Channel", status: "healthy" }],
    syncAccount: async () => ({ status: "completed", syncRunId: "run-1" }),
    ...overrides,
  };
  const app = buildApp({
    health: { databaseReady: async () => true },
    auth: { service: auth, cookieSecure: false },
    analytics,
  });
  await app.inject({ method: "POST", url: "/api/setup", payload: { username: "admin", password: "long-enough-password", bootstrapSecret } });
  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "admin", password: "long-enough-password" } });
  return { app, cookie: login.headers["set-cookie"] as string };
}

describe("account routes", () => {
  it("rejects account access without local authentication", async () => {
    const auth = new AuthService(new MemoryAuthStore(), { bootstrapSecret });
    const app = buildApp({
      health: { databaseReady: async () => true },
      auth: { service: auth, cookieSecure: false },
      analytics: {
        listAccounts: async () => [],
        syncAccount: async () => ({ status: "completed", syncRunId: "run-1" }),
      },
    });
    const response = await app.inject({ method: "GET", url: "/api/accounts" });
    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it("returns safe account metadata and invokes manual sync", async () => {
    const { app, cookie } = await authenticatedApp();
    const accounts = await app.inject({ method: "GET", url: "/api/accounts", headers: { cookie } });
    const sync = await app.inject({ method: "POST", url: `/api/accounts/${accountId}/sync`, headers: { cookie } });

    expect(accounts.statusCode).toBe(200);
    expect(accounts.json()).toEqual({ items: [{ id: accountId, provider: "youtube", displayName: "Studio Channel", status: "healthy" }] });
    expect(sync.statusCode).toBe(202);
    expect(sync.json().status).toBe("completed");
    await app.close();
  });

  it("authenticates before validating analytics requests", async () => {
    const auth = new AuthService(new MemoryAuthStore(), { bootstrapSecret });
    const app = buildApp({
      health: { databaseReady: async () => true },
      auth: { service: auth, cookieSecure: false },
      analytics: {
        listAccounts: async () => [],
        syncAccount: async () => ({ status: "completed", syncRunId: "run-1" }),
      },
    });

    const response = await app.inject({ method: "GET", url: "/api/accounts/not-a-uuid/analytics?from=invalid" });

    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it("rejects a malformed analytics account id", async () => {
    const { app, cookie } = await authenticatedApp();

    const response = await app.inject({ method: "GET", url: "/api/accounts/not-a-uuid/analytics", headers: { cookie } });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "account_id_invalid" });
    await app.close();
  });

  it("returns stable errors for invalid analytics dates", async () => {
    const { app, cookie } = await authenticatedApp();

    const invalid = await app.inject({ method: "GET", url: `/api/accounts/${accountId}/analytics?from=invalid`, headers: { cookie } });
    const reversed = await app.inject({ method: "GET", url: `/api/accounts/${accountId}/analytics?from=2026-08-31&to=2026-08-01`, headers: { cookie } });

    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toEqual({ error: "date_invalid", field: "from" });
    expect(reversed.statusCode).toBe(400);
    expect(reversed.json()).toEqual({ error: "date_range_reversed", field: "to" });
    await app.close();
  });

  it("returns unavailable when the analytics loader is not configured", async () => {
    const { app, cookie } = await authenticatedApp();

    const response = await app.inject({ method: "GET", url: `/api/accounts/${accountId}/analytics`, headers: { cookie } });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: "account_analytics_unavailable" });
    await app.close();
  });

  it("returns account not found from the analytics loader", async () => {
    const { app, cookie } = await authenticatedApp({ getAccountAnalytics: async () => null });

    const response = await app.inject({ method: "GET", url: `/api/accounts/${accountId}/analytics`, headers: { cookie } });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "account_not_found" });
    await app.close();
  });

  it("passes the selected account and inclusive date range to the analytics loader", async () => {
    const received: Array<{ id: string; range: AccountAnalyticsDateRange }> = [];
    const { app, cookie } = await authenticatedApp({
      getAccountAnalytics: async (id, range) => {
        received.push({ id, range });
        return accountAnalyticsFixture;
      },
    });

    const response = await app.inject({
      method: "GET",
      url: `/api/accounts/${accountId}/analytics?from=2026-08-01&to=2026-08-31`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    expect(received[0]?.id).toBe(accountId);
    expect(received[0]?.range.toExclusive).toEqual(new Date("2026-09-01T00:00:00.000Z"));
    expect(response.json().range).toEqual({ from: "2026-08-01", to: "2026-08-31" });
    await app.close();
  });

  it("serves cached account analytics across repeated requests and invalidates on manual sync", async () => {
    const cache = new AccountAnalyticsCache({ ttlMs: 300_000 });
    let loadCount = 0;
    const { app, cookie } = await authenticatedApp({
      getAccountAnalytics: (id, range) =>
        cache.getOrLoad(id, { from: range.fromDate, to: range.toDate }, async () => {
          loadCount += 1;
          return {
            ...accountAnalyticsFixture,
            summary: { shortFormCount: loadCount, rates: {} },
          };
        }),
      syncAccount: async (id) => {
        cache.invalidateAccount(id);
        return { status: "completed", syncRunId: "run-2" };
      },
    });

    const first = await app.inject({ method: "GET", url: `/api/accounts/${accountId}/analytics`, headers: { cookie } });
    const second = await app.inject({ method: "GET", url: `/api/accounts/${accountId}/analytics`, headers: { cookie } });
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(first.json().summary.shortFormCount).toBe(1);
    expect(second.json().summary.shortFormCount).toBe(1);
    expect(loadCount).toBe(1);

    const sync = await app.inject({ method: "POST", url: `/api/accounts/${accountId}/sync`, headers: { cookie } });
    expect(sync.statusCode).toBe(202);

    const afterSync = await app.inject({ method: "GET", url: `/api/accounts/${accountId}/analytics`, headers: { cookie } });
    expect(afterSync.statusCode).toBe(200);
    expect(afterSync.json().summary.shortFormCount).toBe(2);
    expect(loadCount).toBe(2);
    await app.close();
  });
});
