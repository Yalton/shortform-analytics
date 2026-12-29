import { describe, expect, it } from "vitest";

import { buildApp } from "../../src/app.js";
import { AuthService, type AuthStore } from "../../src/services/auth.js";
import type { OverviewResponse } from "../../src/services/overview.js";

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

const platform = {
  provider: "youtube",
  accountCount: 1,
  shortFormCount: 33,
  rates: {},
  counts: { views: 100 },
  status: "healthy",
  lastSuccessfulSync: null,
  analyticsDegraded: false,
};

const overviewResponse: OverviewResponse = {
  platforms: [platform],
  summary: { accountCount: 0, shortFormCount: 0, providers: [] },
  audience: [],
  topContent: [],
};

function appWith(
  overview: ((options?: { platform?: string | null | undefined }) => Promise<OverviewResponse>) | undefined,
) {
  const auth = new AuthService(new MemoryAuthStore(), { bootstrapSecret });
  return buildApp({
    health: { databaseReady: async () => true },
    auth: { service: auth, cookieSecure: false },
    analytics: {
      listAccounts: async () => [],
      syncAccount: async () => ({ status: "completed", syncRunId: "run-1" }),
      ...(overview ? { overview } : {}),
    },
  });
}

async function signIn(app: ReturnType<typeof appWith>) {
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

describe("overview route", () => {
  it("returns the aggregated platforms", async () => {
    const app = appWith(async () => overviewResponse);
    const cookie = await signIn(app);

    const response = await app.inject({ method: "GET", url: "/api/overview", headers: { cookie } });

    expect(response.statusCode).toBe(200);
    expect(response.json().platforms[0].provider).toBe("youtube");
    expect(response.json().summary).toEqual(overviewResponse.summary);
    expect(response.json().audience).toEqual(overviewResponse.audience);
    expect(response.json().topContent).toEqual(overviewResponse.topContent);
    await app.close();
  });

  it("rejects an unauthenticated request", async () => {
    const app = appWith(async () => ({ ...overviewResponse, platforms: [] }));

    const response = await app.inject({ method: "GET", url: "/api/overview" });

    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it("passes an optional platform filter through to overview", async () => {
    let receivedPlatform: string | null | undefined;
    const app = appWith(async (options) => {
      receivedPlatform = options?.platform;
      return overviewResponse;
    });
    const cookie = await signIn(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/overview?platform=youtube",
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    expect(receivedPlatform).toBe("youtube");
    await app.close();
  });

  it("reports not configured when the dependency is absent", async () => {
    const app = appWith(undefined);
    const cookie = await signIn(app);

    const response = await app.inject({ method: "GET", url: "/api/overview", headers: { cookie } });

    expect(response.statusCode).toBe(501);
    await app.close();
  });
});
