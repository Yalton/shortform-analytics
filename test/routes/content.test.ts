import { describe, expect, it } from "vitest";

import { buildApp } from "../../src/app.js";
import { AuthService, type AuthStore } from "../../src/services/auth.js";

const bootstrapSecret = "bootstrap-secret-for-tests-32-characters";
const accountId = "123e4567-e89b-12d3-a456-426614174000";
const contentId = "123e4567-e89b-12d3-a456-426614174001";

const contentDetail = {
  id: contentId,
  accountId,
  title: "Test detail",
  provider: "youtube",
  contentType: "short",
  classificationStatus: "short",
  permalink: "https://youtube.com/watch?v=detail",
  thumbnailUrl: null,
  durationSeconds: 25,
  publishedAt: "2026-08-24T00:00:00.000Z",
  firstSeenAt: "2026-08-24T00:00:00.000Z",
  lastMetadataSyncAt: "2026-08-29T00:00:00.000Z",
  account: {
    id: accountId,
    provider: "youtube",
    displayName: "Studio Channel",
    status: "healthy",
    errorCategory: null,
    errorMessage: null,
    lastSuccessfulSync: "2026-08-29T00:00:00.000Z",
    lastAttemptedSync: "2026-08-29T00:00:00.000Z",
  },
  snapshots: [],
};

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

describe("comment routes", () => {
  const commentSummary = {
    id: "123e4567-e89b-12d3-a456-426614174abc",
    account_id: "123e4567-e89b-12d3-a456-426614174000",
    video_id: "video-1",
    video_title: "A Short",
    channel: "Studio Channel",
    text: "Great Short",
    author: "A Viewer",
    published_at: "2026-12-11T00:00:00.000Z",
    like_count: 4,
    url: "https://youtube.com/watch?v=video-1",
  };

  function appWithComments(listComments?: (query: { limit: number; sinceDays: number }) => Promise<unknown>) {
    const auth = new AuthService(new MemoryAuthStore(), { bootstrapSecret });
    return buildApp({
      health: { databaseReady: async () => true },
      auth: { service: auth, cookieSecure: false },
      analytics: {
        listAccounts: async () => [],
        syncAccount: async () => ({ status: "completed", syncRunId: "run-1" }),
        ...(listComments ? { listComments: listComments as never } : {}),
      },
    });
  }

  it("returns comments for an authenticated reader with default limit and window", async () => {
    let receivedQuery: { limit: number; sinceDays: number } | null = null;
    const app = appWithComments(async (query) => {
      receivedQuery = query;
      return [commentSummary];
    });
    await app.inject({ method: "POST", url: "/api/setup", payload: { username: "admin", password: "long-enough-password", bootstrapSecret } });
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "admin", password: "long-enough-password" } });

    const response = await app.inject({ method: "GET", url: "/api/comments", headers: { cookie: login.headers["set-cookie"] as string } });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ comments: [commentSummary] });
    expect(receivedQuery).toEqual({ limit: 200, sinceDays: 7, accountId: null });
    await app.close();
  });

  it("passes an explicit limit and since_days through to the repository", async () => {
    let receivedQuery: { limit: number; sinceDays: number } | null = null;
    const app = appWithComments(async (query) => {
      receivedQuery = query;
      return [];
    });
    await app.inject({ method: "POST", url: "/api/setup", payload: { username: "admin", password: "long-enough-password", bootstrapSecret } });
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "admin", password: "long-enough-password" } });

    const response = await app.inject({
      method: "GET",
      url: "/api/comments?limit=25&since_days=30&account_id=123e4567-e89b-12d3-a456-426614174000",
      headers: { cookie: login.headers["set-cookie"] as string },
    });

    expect(response.statusCode).toBe(200);
    expect(receivedQuery).toEqual({ limit: 25, sinceDays: 30, accountId: "123e4567-e89b-12d3-a456-426614174000" });
    await app.close();
  });

  it("rejects a negative since_days or zero limit with a 400", async () => {
    const app = appWithComments(async () => []);
    await app.inject({ method: "POST", url: "/api/setup", payload: { username: "admin", password: "long-enough-password", bootstrapSecret } });
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "admin", password: "long-enough-password" } });
    for (const query of ["since_days=-1", "limit=0", "since_days=nope", "account_id=nope"]) {
      const response = await app.inject({
        method: "GET",
        url: `/api/comments?${query}`,
        headers: { cookie: login.headers["set-cookie"] as string },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toBe("invalid_query");
    }
    await app.close();
  });

  it("requires authentication for comments", async () => {
    const app = appWithComments(async () => []);
    const response = await app.inject({ method: "GET", url: "/api/comments" });
    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it("reports comments as not configured when no loader is wired", async () => {
    const app = appWithComments(undefined);
    await app.inject({ method: "POST", url: "/api/setup", payload: { username: "admin", password: "long-enough-password", bootstrapSecret } });
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "admin", password: "long-enough-password" } });
    const response = await app.inject({ method: "GET", url: "/api/comments", headers: { cookie: login.headers["set-cookie"] as string } });
    expect(response.statusCode).toBe(501);
    expect(response.json().error).toBe("comments_not_configured");
    await app.close();
  });
});

describe("content routes", () => {
  it("returns unavailable metrics as null with a capability definition", async () => {
    const auth = new AuthService(new MemoryAuthStore(), { bootstrapSecret });
    const app = buildApp({
      health: { databaseReady: async () => true },
      auth: { service: auth, cookieSecure: false },
      analytics: {
        listAccounts: async () => [],
        syncAccount: async () => ({ status: "completed", syncRunId: "run-1" }),
        capabilities: async () => ({
          youtube: {
            contentTypes: ["short"],
            metrics: {
              views: { label: "YouTube views", available: true, semantics: "current public counter" },
            },
          },
        }),
        listContent: async () => ({
          items: [{
            id: "content-1",
            accountId: "account-1",
            title: "Test",
            provider: "youtube",
            contentType: "short",
            classificationStatus: "short",
            permalink: null,
            thumbnailUrl: null,
            publishedAt: null,
            metrics: { views: null, likes: 0, comments: null, shares: null },
            availability: { views: false, likes: true, comments: false, shares: false },
            derived: {
              engagementRate: null,
              engagementRateInputs: [],
              engagementRateDenominator: null,
              viewsPerDay: null,
              likesPerThousandViews: null,
              percentileRank: null,
              growthSincePrevious: null,
            },
            status: "stale",
            lastSyncedAt: null,
          }],
          nextCursor: null,
        }),
      },
    });
    await app.inject({ method: "POST", url: "/api/setup", payload: { username: "admin", password: "long-enough-password", bootstrapSecret } });
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "admin", password: "long-enough-password" } });
    const response = await app.inject({ method: "GET", url: "/api/content", headers: { cookie: login.headers["set-cookie"] as string } });

    expect(response.statusCode).toBe(200);
    expect(response.json().items[0].metrics.views).toBeNull();
    expect(response.json().items[0].metrics.likes).toBe(0);
    expect(response.json().items[0].availability.views).toBe(false);
    expect(response.json().items[0].status).toBe("stale");
    expect(response.json().capabilities.youtube.metrics.views.label).toBe("YouTube views");
    await app.close();
  });

  it("passes an account filter through to the content repository", async () => {
    const auth = new AuthService(new MemoryAuthStore(), { bootstrapSecret });
    let receivedAccountId: string | null | undefined;
    const app = buildApp({
      health: { databaseReady: async () => true },
      auth: { service: auth, cookieSecure: false },
      analytics: {
        listAccounts: async () => [],
        syncAccount: async () => ({ status: "completed", syncRunId: "run-1" }),
        listContent: async (query) => {
          receivedAccountId = query.accountId;
          return { items: [], nextCursor: null };
        },
      },
    });
    await app.inject({ method: "POST", url: "/api/setup", payload: { username: "admin", password: "long-enough-password", bootstrapSecret } });
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "admin", password: "long-enough-password" } });

    const response = await app.inject({
      method: "GET",
      url: `/api/content?accountId=${accountId}`,
      headers: { cookie: login.headers["set-cookie"] as string },
    });

    expect(response.statusCode).toBe(200);
    expect(receivedAccountId).toBe(accountId);
    await app.close();
  });

  it("passes the long-video filter through and returns long-video metrics", async () => {
    const auth = new AuthService(new MemoryAuthStore(), { bootstrapSecret });
    let contentType: string | undefined;
    const app = buildApp({
      health: { databaseReady: async () => true },
      auth: { service: auth, cookieSecure: false },
      analytics: {
        listAccounts: async () => [], syncAccount: async () => ({ status: "completed", syncRunId: "run-1" }),
        listContent: async (query) => {
          contentType = query.contentType;
          return { items: [{
            id: "long-video", accountId, title: "Hour-long set", provider: "youtube", contentType: "youtube_video",
            classificationStatus: "not_short", permalink: null, thumbnailUrl: null, publishedAt: null,
            metrics: { views: 1200, watchTimeMinutes: 600, averageWatchTimeSeconds: 1800, averageViewedPercentage: 50, followersGained: 4 },
            availability: {}, derived: { engagementRate: null, engagementRateInputs: [], engagementRateDenominator: null, viewsPerDay: null, likesPerThousandViews: null, percentileRank: null, growthSincePrevious: null }, status: "healthy", lastSyncedAt: null,
          }], nextCursor: null };
        },
      },
    });
    await app.inject({ method: "POST", url: "/api/setup", payload: { username: "admin", password: "long-enough-password", bootstrapSecret } });
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "admin", password: "long-enough-password" } });
    const response = await app.inject({ method: "GET", url: "/api/content?contentType=long", headers: { cookie: login.headers["set-cookie"] as string } });
    expect(response.statusCode).toBe(200);
    expect(contentType).toBe("long");
    expect(response.json().items[0].metrics).toMatchObject({ watchTimeMinutes: 600, averageWatchTimeSeconds: 1800 });
    await app.close();
  });

  it("rejects a malformed account filter with a 400", async () => {
    const auth = new AuthService(new MemoryAuthStore(), { bootstrapSecret });
    const app = buildApp({
      health: { databaseReady: async () => true },
      auth: { service: auth, cookieSecure: false },
      analytics: {
        listAccounts: async () => [],
        syncAccount: async () => ({ status: "completed", syncRunId: "run-1" }),
        listContent: async () => ({ items: [], nextCursor: null }),
      },
    });
    await app.inject({ method: "POST", url: "/api/setup", payload: { username: "admin", password: "long-enough-password", bootstrapSecret } });
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "admin", password: "long-enough-password" } });

    const response = await app.inject({
      method: "GET",
      url: "/api/content?accountId=account-2",
      headers: { cookie: login.headers["set-cookie"] as string },
    });

    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it("rejects an invalid sort key with a 400", async () => {
    const auth = new AuthService(new MemoryAuthStore(), { bootstrapSecret });
    const app = buildApp({
      health: { databaseReady: async () => true },
      auth: { service: auth, cookieSecure: false },
      analytics: {
        listAccounts: async () => [],
        syncAccount: async () => ({ status: "completed", syncRunId: "run-1" }),
        listContent: async () => ({ items: [], nextCursor: null }),
      },
    });
    await app.inject({ method: "POST", url: "/api/setup", payload: { username: "admin", password: "long-enough-password", bootstrapSecret } });
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "admin", password: "long-enough-password" } });
    const response = await app.inject({
      method: "GET",
      url: "/api/content?sort=not-a-real-sort",
      headers: { cookie: login.headers["set-cookie"] as string },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe("invalid_query");
    await app.close();
  });

  it("returns a safe content detail payload", async () => {
    const auth = new AuthService(new MemoryAuthStore(), { bootstrapSecret });
    let receivedContentId: string | undefined;
    const app = buildApp({
      health: { databaseReady: async () => true },
      auth: { service: auth, cookieSecure: false },
      analytics: {
        listAccounts: async () => [],
        syncAccount: async () => ({ status: "completed", syncRunId: "run-1" }),
        getContentDetail: async (id) => {
          receivedContentId = id;
          return contentDetail;
        },
      },
    });
    await app.inject({ method: "POST", url: "/api/setup", payload: { username: "admin", password: "long-enough-password", bootstrapSecret } });
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "admin", password: "long-enough-password" } });

    const response = await app.inject({
      method: "GET",
      url: `/api/content/${contentId}`,
      headers: { cookie: login.headers["set-cookie"] as string },
    });

    expect(response.statusCode).toBe(200);
    expect(receivedContentId).toBe(contentId);
    expect(response.json()).toEqual(contentDetail);
    await app.close();
  });

  it("rejects an invalid content id with a 400", async () => {
    const auth = new AuthService(new MemoryAuthStore(), { bootstrapSecret });
    const app = buildApp({
      health: { databaseReady: async () => true },
      auth: { service: auth, cookieSecure: false },
      analytics: {
        listAccounts: async () => [],
        syncAccount: async () => ({ status: "completed", syncRunId: "run-1" }),
        getContentDetail: async () => contentDetail,
      },
    });
    await app.inject({ method: "POST", url: "/api/setup", payload: { username: "admin", password: "long-enough-password", bootstrapSecret } });
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "admin", password: "long-enough-password" } });

    const response = await app.inject({
      method: "GET",
      url: "/api/content/not-a-uuid",
      headers: { cookie: login.headers["set-cookie"] as string },
    });

    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it("returns 404 when a content detail is missing", async () => {
    const auth = new AuthService(new MemoryAuthStore(), { bootstrapSecret });
    const app = buildApp({
      health: { databaseReady: async () => true },
      auth: { service: auth, cookieSecure: false },
      analytics: {
        listAccounts: async () => [],
        syncAccount: async () => ({ status: "completed", syncRunId: "run-1" }),
        getContentDetail: async () => null,
      },
    });
    await app.inject({ method: "POST", url: "/api/setup", payload: { username: "admin", password: "long-enough-password", bootstrapSecret } });
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "admin", password: "long-enough-password" } });

    const response = await app.inject({
      method: "GET",
      url: `/api/content/${contentId}`,
      headers: { cookie: login.headers["set-cookie"] as string },
    });

    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it("requires authentication for content detail", async () => {
    const auth = new AuthService(new MemoryAuthStore(), { bootstrapSecret });
    const app = buildApp({
      health: { databaseReady: async () => true },
      auth: { service: auth, cookieSecure: false },
      analytics: {
        listAccounts: async () => [],
        syncAccount: async () => ({ status: "completed", syncRunId: "run-1" }),
        getContentDetail: async () => contentDetail,
      },
    });

    const response = await app.inject({ method: "GET", url: `/api/content/${contentId}` });

    expect(response.statusCode).toBe(401);
    await app.close();
  });
});
