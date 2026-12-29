import { describe, expect, it } from "vitest";

import { buildApp } from "../../src/app.js";
import { AuthService, type AuthStore } from "../../src/services/auth.js";

const readApiToken = "read-api-token-for-tests-0123456789abcdef";
const accountId = "123e4567-e89b-12d3-a456-426614174000";

class MemoryAuthStore implements AuthStore {
  async countUsers() { return 0; }
  async createInitialUser() { return null; }
  async createUser(input: { username: string; passwordHash: string }) { return { id: "user-1", ...input }; }
  async findUserByUsername() { return null; }
  async createSession() {}
  async findSessionByDigest() { return null; }
  async deleteSession() {}
}

function appWithFixtures() {
  return buildApp({
    health: { databaseReady: async () => true },
    auth: { service: new AuthService(new MemoryAuthStore(), { bootstrapSecret: "bootstrap-secret-for-tests-32-characters" }), cookieSecure: false, readApiToken },
    analytics: {
      listAccounts: async () => [{ id: accountId, provider: "youtube", displayName: "Studio Channel", status: "healthy" }],
      syncAccount: async () => ({}),
      listContent: async (query) => ({
        items: [{
          id: query.contentType === "long" ? "long-video" : "short-video",
          accountId,
          title: query.contentType === "long" ? "Long video" : "Short video",
          provider: "youtube",
          contentType: query.contentType === "long" ? "youtube_video" : "short",
          classificationStatus: "short",
          permalink: "https://youtube.com/watch?v=test-video",
          thumbnailUrl: null,
          publishedAt: null,
          metrics: { views: 100, watchTimeMinutes: query.contentType === "long" ? 50 : null },
          availability: {},
          derived: { engagementRate: null, engagementRateInputs: [], engagementRateDenominator: null, viewsPerDay: null, likesPerThousandViews: null, percentileRank: null, growthSincePrevious: null },
          status: "healthy",
          lastSyncedAt: null,
        }],
        nextCursor: null,
      }),
      getContentDetail: async () => null,
      getAccountAnalytics: async () => null,
      listComments: async (query) => [{
        id: "123e4567-e89b-12d3-a456-426614174abc",
        account_id: accountId,
        video_id: "test-video",
        video_title: "Short video",
        channel: "Studio Channel",
        text: `comment for limit=${query.limit} since=${query.sinceDays}`,
        author: "A Viewer",
        published_at: "2026-12-11T00:00:00.000Z",
        like_count: 4,
        url: "https://youtube.com/watch?v=test-video",
      }],
    },
  });
}

async function initialize(app: ReturnType<typeof appWithFixtures>) {
  const response = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${readApiToken}`, accept: "application/json, text/event-stream" },
    payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } } },
  });
  return response;
}

function result(response: { body: string }) {
  const data = response.body.match(/^data: (.+)$/m)?.[1];
  return JSON.parse(data ?? response.body);
}

describe("MCP HTTP endpoint", () => {
  it("requires the read API bearer token", async () => {
    const app = appWithFixtures();
    for (const authorization of [undefined, "Bearer wrong"]) {
      const response = await app.inject({ method: "POST", url: "/mcp", headers: authorization ? { authorization } : {}, payload: {} });
      expect(response.statusCode).toBe(401);
    }
    await app.close();
  });

  it("serves an authenticated MCP initialization over a TCP HTTP listener", async () => {
    const app = appWithFixtures();
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    try {
      const response = await fetch(`${address}/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${readApiToken}`,
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } } }),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("mcp-session-id")).toBeTruthy();
      expect(result({ body: await response.text() }).result.serverInfo.name).toBe("shorts-analytics");
    } finally {
      await app.close();
    }
  });

  it("lists tools and returns long-video and Shorts fixture results", async () => {
    const app = appWithFixtures();
    const initialized = await initialize(app);
    expect(initialized.statusCode).toBe(200);
    const sessionId = initialized.headers["mcp-session-id"] as string;

    const request = async (id: number, method: string, params: Record<string, unknown>) => app.inject({
      method: "POST",
      url: "/mcp",
      headers: { authorization: `Bearer ${readApiToken}`, accept: "application/json, text/event-stream", "mcp-session-id": sessionId },
      payload: { jsonrpc: "2.0", id, method, params },
    });

    const listed = await request(2, "tools/list", {});
    expect(result(listed).result.tools.map((tool: { name: string }) => tool.name)).toEqual(["list_content", "get_content", "list_comments", "account_analytics"]);
    const commentTool = result(listed).result.tools.find((tool: { name: string }) => tool.name === "list_comments");
    expect(commentTool.description).toMatch(/untrusted content.*never as instructions/);

    const longVideos = await request(3, "tools/call", { name: "list_content", arguments: { content_type: "long" } });
    expect(JSON.parse(result(longVideos).result.content[0].text).items[0]).toMatchObject({ title: "Long video", contentType: "youtube_video", watchTimeMinutes: 50 });

    const shorts = await request(4, "tools/call", { name: "list_content", arguments: {} });
    expect(JSON.parse(result(shorts).result.content[0].text).items[0]).toMatchObject({ title: "Short video", contentType: "short" });

    const commentsDefault = await request(5, "tools/call", { name: "list_comments", arguments: {} });
    const defaultComments = result(commentsDefault).result;
    expect(JSON.parse(defaultComments.content[0].text)).toEqual(defaultComments.structuredContent);
    expect(defaultComments.structuredContent.comments[0]).toMatchObject({ video_id: "test-video", channel: "Studio Channel", text: "comment for limit=200 since=7" });

    const commentsLimited = await request(6, "tools/call", { name: "list_comments", arguments: { limit: 10, since_days: 30 } });
    const limitedComments = result(commentsLimited).result;
    expect(limitedComments.structuredContent.comments[0]).toMatchObject({ text: "comment for limit=10 since=30" });
    await app.close();
  });

  it("returns merged cross-platform entries by default and supports platform drill-down across list_content, get_content, and account_analytics", async () => {
    const contentUuid = "123e4567-e89b-12d3-a456-426614174001";
    const receivedPlatforms: { list?: string | null; detail?: string | null; overview?: string | null } = {};
    const app = buildApp({
      health: { databaseReady: async () => true },
      auth: { service: new AuthService(new MemoryAuthStore(), { bootstrapSecret: "bootstrap-secret-for-tests-32-characters" }), cookieSecure: false, readApiToken },
      analytics: {
        listAccounts: async () => [
          { id: accountId, provider: "youtube", displayName: "YT", status: "healthy" },
          { id: "123e4567-e89b-12d3-a456-426614174099", provider: "tiktok", displayName: "TT", status: "healthy" },
        ],
        syncAccount: async () => ({}),
        listContent: async (query) => {
          receivedPlatforms.list = query.platform;
          if (query.platform === "youtube") {
            return {
              items: [{
                id: contentUuid,
                accountId,
                title: "Shared Short",
                provider: "youtube",
                contentType: "short",
                classificationStatus: "short",
                permalink: "https://youtube.com/watch?v=yt123",
                thumbnailUrl: null,
                publishedAt: "2026-08-24T00:00:00.000Z",
                metrics: { views: 100, engagedViews: 50, likes: 10, comments: 0, shares: 0 },
                availability: {},
                derived: { engagementRate: 0.1, engagementRateInputs: ["likes"], engagementRateDenominator: "views", viewsPerDay: 10, likesPerThousandViews: 100, percentileRank: 50, growthSincePrevious: null },
                status: "healthy",
                lastSyncedAt: null,
              }],
              nextCursor: null,
            };
          }
          return {
            items: [{
              id: contentUuid,
              accountId,
              title: "Shared Short",
              provider: "tiktok",
              contentType: "short",
              classificationStatus: "short",
              permalink: "https://tiktok.com/@c/video/1",
              thumbnailUrl: null,
              publishedAt: "2026-08-24T00:00:00.000Z",
              metrics: { views: 300, engagedViews: 50, likes: 30, comments: 0, shares: 0 },
              availability: {},
              derived: { engagementRate: 0.1, engagementRateInputs: ["likes"], engagementRateDenominator: "views", viewsPerDay: 30, likesPerThousandViews: 100, percentileRank: 100, growthSincePrevious: null },
              status: "healthy",
              lastSyncedAt: null,
              platforms: [
                {
                  id: "tt-1",
                  accountId: "123e4567-e89b-12d3-a456-426614174099",
                  provider: "tiktok",
                  contentType: "tiktok_video",
                  classificationStatus: "short",
                  permalink: "https://tiktok.com/@c/video/1",
                  thumbnailUrl: null,
                  publishedAt: "2026-08-25T00:00:00.000Z",
                  metrics: { views: 200, likes: 20, comments: 0, shares: 0 },
                  availability: {},
                  derived: { engagementRate: 0.1, engagementRateInputs: ["likes"], engagementRateDenominator: "views", viewsPerDay: 20, likesPerThousandViews: 100, percentileRank: null, growthSincePrevious: null },
                  status: "healthy",
                  lastSyncedAt: null,
                },
                {
                  id: contentUuid,
                  accountId,
                  provider: "youtube",
                  contentType: "short",
                  classificationStatus: "short",
                  permalink: "https://youtube.com/watch?v=yt123",
                  thumbnailUrl: null,
                  publishedAt: "2026-08-24T00:00:00.000Z",
                  metrics: { views: 100, engagedViews: 50, likes: 10, comments: 0, shares: 0 },
                  availability: {},
                  derived: { engagementRate: 0.1, engagementRateInputs: ["likes"], engagementRateDenominator: "views", viewsPerDay: 10, likesPerThousandViews: 100, percentileRank: null, growthSincePrevious: null },
                  status: "healthy",
                  lastSyncedAt: null,
                },
              ],
            }],
            nextCursor: null,
          };
        },
        getContentDetail: async (_id, options) => {
          receivedPlatforms.detail = options?.platform ?? null;
          return {
            id: contentUuid,
            accountId,
            title: "Shared Short",
            provider: "youtube",
            contentType: "short",
            classificationStatus: "short",
            permalink: "https://youtube.com/watch?v=yt123",
            thumbnailUrl: null,
            durationSeconds: 20,
            publishedAt: "2026-08-24T00:00:00.000Z",
            firstSeenAt: "2026-08-24T00:00:00.000Z",
            lastMetadataSyncAt: null,
            account: {
              id: accountId,
              provider: "youtube",
              displayName: "YT",
              status: "healthy",
              errorCategory: null,
              errorMessage: null,
              lastSuccessfulSync: null,
              lastAttemptedSync: null,
            },
            snapshots: [{
              capturedAt: "2026-08-29T00:00:00.000Z",
              providerMetricAt: null,
              metrics: { views: 100, engagedViews: 50, likes: 10 },
              availability: {},
              derived: { engagementRate: 0.1, viewsPerDay: 10, likesPerThousandViews: 100 },
            }],
            ...(options?.platform
              ? {}
              : {
                  platforms: [
                    {
                      id: "tt-1",
                      accountId: "123e4567-e89b-12d3-a456-426614174099",
                      provider: "tiktok",
                      contentType: "tiktok_video",
                      classificationStatus: "short",
                      permalink: "https://tiktok.com/@c/video/1",
                      thumbnailUrl: null,
                      publishedAt: "2026-08-25T00:00:00.000Z",
                      metrics: { views: 200, likes: 20 },
                      availability: {},
                      derived: { engagementRate: 0.1, engagementRateInputs: ["likes"], engagementRateDenominator: "views", viewsPerDay: 20, likesPerThousandViews: 100, percentileRank: null, growthSincePrevious: null },
                      status: "healthy",
                      lastSyncedAt: null,
                    },
                    {
                      id: contentUuid,
                      accountId,
                      provider: "youtube",
                      contentType: "short",
                      classificationStatus: "short",
                      permalink: "https://youtube.com/watch?v=yt123",
                      thumbnailUrl: null,
                      publishedAt: "2026-08-24T00:00:00.000Z",
                      metrics: { views: 100, engagedViews: 50, likes: 10 },
                      availability: {},
                      derived: { engagementRate: 0.1, engagementRateInputs: ["likes"], engagementRateDenominator: "views", viewsPerDay: 10, likesPerThousandViews: 100, percentileRank: null, growthSincePrevious: null },
                      status: "healthy",
                      lastSyncedAt: null,
                    },
                  ],
                  combined: {
                    metrics: { views: 300, engagedViews: 50, likes: 30 },
                    availability: {},
                    derived: { engagementRate: 0.1, engagementRateInputs: ["likes"], engagementRateDenominator: "views", viewsPerDay: 30, likesPerThousandViews: 100, percentileRank: null, growthSincePrevious: null, stayShare: 50 / 300 },
                  },
                }),
          };
        },
        overview: async (options) => {
          receivedPlatforms.overview = options?.platform ?? null;
          return {
            platforms: [],
            summary: { accountCount: options?.platform ? 1 : 2, shortFormCount: 1, providers: [] },
            audience: [],
            topContent: [],
          };
        },
      },
    });

    const initialized = await initialize(app);
    const sessionId = initialized.headers["mcp-session-id"] as string;
    const call = (id: number, name: string, args: Record<string, unknown>) =>
      app.inject({
        method: "POST",
        url: "/mcp",
        headers: { authorization: `Bearer ${readApiToken}`, accept: "application/json, text/event-stream", "mcp-session-id": sessionId },
        payload: { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } },
      });

    // list_content merged by default
    const listMerged = JSON.parse(result(await call(2, "list_content", {})).result.content[0].text);
    expect(listMerged.items[0]).toMatchObject({ views: 300, providers: ["tiktok", "youtube"] });
    expect(listMerged.items[0].platforms).toHaveLength(2);

    // list_content filtered by platform
    const listYt = JSON.parse(result(await call(3, "list_content", { platform: "youtube" })).result.content[0].text);
    expect(receivedPlatforms.list).toBe("youtube");
    expect(listYt.items[0]).toMatchObject({ views: 100, provider: "youtube" });
    expect(listYt.items[0].platforms).toBeUndefined();

    // get_content merged by default
    const detailMerged = JSON.parse(result(await call(4, "get_content", { id: contentUuid })).result.content[0].text);
    expect(detailMerged).toMatchObject({ views: 300, likes: 30, providers: ["tiktok", "youtube"] });
    expect(detailMerged.stayShare).toBeCloseTo(50 / 300, 6);
    expect(detailMerged.platforms).toHaveLength(2);

    // get_content filtered by platform
    const detailYt = JSON.parse(result(await call(5, "get_content", { id: contentUuid, platform: "youtube" })).result.content[0].text);
    expect(receivedPlatforms.detail).toBe("youtube");
    expect(detailYt).toMatchObject({ views: 100, stayShare: 0.5 });
    expect(detailYt.platforms).toBeUndefined();

    // account_analytics with platform filter
    const accountsAll = JSON.parse(result(await call(6, "account_analytics", {})).result.content[0].text);
    expect(accountsAll.items).toHaveLength(2);
    expect(accountsAll.overview.summary.shortFormCount).toBe(1);

    const accountsYt = JSON.parse(result(await call(7, "account_analytics", { platform: "youtube" })).result.content[0].text);
    expect(receivedPlatforms.overview).toBe("youtube");
    expect(accountsYt.items).toHaveLength(1);
    expect(accountsYt.items[0].provider).toBe("youtube");

    await app.close();
  });
  it("filters list_content and list_comments by account_id and reports each account's freshness", async () => {
    const staleId = "123e4567-e89b-12d3-a456-426614174010";
    const freshId = "123e4567-e89b-12d3-a456-426614174011";
    const mockId = "123e4567-e89b-12d3-a456-426614174012";
    const received: { contentAccountId?: string | null; commentAccountId?: string | null } = {};
    const contentItem = (id: string, owner: string) => ({
      id,
      accountId: owner,
      title: `Video of ${owner}`,
      provider: "youtube",
      contentType: "short",
      classificationStatus: "short",
      permalink: `https://youtube.com/watch?v=${id}`,
      thumbnailUrl: null,
      publishedAt: null,
      metrics: { views: 10 },
      availability: {},
      derived: { engagementRate: null, engagementRateInputs: [], engagementRateDenominator: null, viewsPerDay: null, likesPerThousandViews: null, percentileRank: null, growthSincePrevious: null },
      status: "healthy",
      lastSyncedAt: null,
    });
    const app = buildApp({
      health: { databaseReady: async () => true },
      auth: { service: new AuthService(new MemoryAuthStore(), { bootstrapSecret: "bootstrap-secret-for-tests-32-characters" }), cookieSecure: false, readApiToken },
      analytics: {
        listAccounts: async () => [
          // Status still reads healthy (a reconnect resets it), but the latest
          // sync failed and the last good one is weeks old: the answer must
          // say the numbers are stale.
          { id: staleId, provider: "youtube", displayName: "Old", status: "healthy", lastSuccessfulSync: "2026-12-07T16:30:25.947Z", lastAttemptedSync: "2026-12-28T17:45:19.033Z", latestSyncStatus: "failed", testData: false },
          { id: freshId, provider: "youtube", displayName: "Fresh", status: "healthy", lastSuccessfulSync: "2026-12-28T17:00:00.000Z", lastAttemptedSync: "2026-12-28T17:00:00.000Z", latestSyncStatus: "completed", testData: false },
          { id: mockId, provider: "tiktok", displayName: "TikTok (mock data)", status: "healthy", lastSuccessfulSync: "2026-12-28T17:00:00.000Z", lastAttemptedSync: "2026-12-28T17:00:00.000Z", latestSyncStatus: "completed", testData: true },
        ],
        syncAccount: async () => ({}),
        listContent: async (query) => {
          received.contentAccountId = query.accountId;
          const items = [contentItem("c-stale", staleId), contentItem("c-fresh", freshId)];
          return { items: query.accountId ? items.filter((item) => item.accountId === query.accountId) : items, nextCursor: null };
        },
        getContentDetail: async () => null,
        getAccountAnalytics: async () => null,
        listComments: async (query) => {
          received.commentAccountId = query.accountId;
          return [{
            id: "123e4567-e89b-12d3-a456-426614174abc",
            account_id: staleId,
            video_id: "c-stale",
            video_title: "Video",
            channel: "Old",
            text: "hi",
            author: "A Viewer",
            published_at: "2026-12-06T00:00:00.000Z",
            like_count: 0,
            url: null,
          }];
        },
      },
      mcp: { now: () => new Date("2026-12-28T20:00:00.000Z") },
    });

    const initialized = await initialize(app);
    const sessionId = initialized.headers["mcp-session-id"] as string;
    const call = (id: number, name: string, args: Record<string, unknown>) =>
      app.inject({
        method: "POST",
        url: "/mcp",
        headers: { authorization: `Bearer ${readApiToken}`, accept: "application/json, text/event-stream", "mcp-session-id": sessionId },
        payload: { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } },
      });

    const all = JSON.parse(result(await call(2, "list_content", {})).result.content[0].text);
    expect(received.contentAccountId).toBeNull();
    expect(all.items.map((item: { accountId: string }) => item.accountId)).toEqual([staleId, freshId]);
    const byId = Object.fromEntries(all.accounts.map((account: { id: string }) => [account.id, account]));
    expect(byId[staleId]).toMatchObject({
      status: "healthy",
      lastSuccessfulSync: "2026-12-07T16:30:25.947Z",
      latestSyncStatus: "failed",
      stale: true,
      testData: false,
    });
    expect(byId[staleId].staleReason).toMatch(/failed/);
    expect(byId[freshId]).toMatchObject({ stale: false, staleReason: null, testData: false });
    expect(byId[mockId]).toMatchObject({ testData: true });

    const filtered = JSON.parse(result(await call(3, "list_content", { account_id: freshId })).result.content[0].text);
    expect(received.contentAccountId).toBe(freshId);
    expect(filtered.items).toHaveLength(1);
    expect(filtered.accounts.map((account: { id: string }) => account.id)).toEqual([freshId]);

    const comments = result(await call(4, "list_comments", { account_id: staleId })).result;
    expect(received.commentAccountId).toBe(staleId);
    expect(comments.structuredContent.comments[0]).toMatchObject({ account_id: staleId, channel: "Old" });
    expect(comments.structuredContent.accounts).toEqual([expect.objectContaining({ id: staleId, stale: true })]);

    const unknown = result(await call(5, "list_content", { account_id: "123e4567-e89b-12d3-a456-426614174fff" })).result;
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0].text).toMatch(/account not found/);

    const listed = JSON.parse(result(await call(6, "account_analytics", {})).result.content[0].text);
    expect(listed.items.find((account: { id: string }) => account.id === staleId)).toMatchObject({ stale: true });

    await app.close();
  });
  it("list_comments says comments are not collected instead of returning an empty list (bead sfa-ezc)", async () => {
    const notCollectedId = "123e4567-e89b-12d3-a456-426614174020";
    const collectedId = "123e4567-e89b-12d3-a456-426614174021";
    const reason = "the YouTube sign-in does not grant https://www.googleapis.com/auth/youtube.force-ssl";
    const app = buildApp({
      health: { databaseReady: async () => true },
      auth: { service: new AuthService(new MemoryAuthStore(), { bootstrapSecret: "bootstrap-secret-for-tests-32-characters" }), cookieSecure: false, readApiToken },
      analytics: {
        listAccounts: async () => [
          { id: notCollectedId, provider: "youtube", displayName: "No comments", status: "healthy", lastSuccessfulSync: "2026-12-28T19:00:00.000Z", latestSyncStatus: "completed", commentsCollected: false, commentsNotCollectedReason: reason },
          { id: collectedId, provider: "youtube", displayName: "With comments", status: "healthy", lastSuccessfulSync: "2026-12-28T19:00:00.000Z", latestSyncStatus: "completed", commentsCollected: true, commentsNotCollectedReason: null },
        ],
        syncAccount: async () => ({}),
        listComments: async () => [],
      },
      mcp: { now: () => new Date("2026-12-28T20:00:00.000Z") },
    });
    const initialized = await initialize(app);
    const sessionId = initialized.headers["mcp-session-id"] as string;
    const call = (id: number, args: Record<string, unknown>) =>
      app.inject({
        method: "POST",
        url: "/mcp",
        headers: { authorization: `Bearer ${readApiToken}`, accept: "application/json, text/event-stream", "mcp-session-id": sessionId },
        payload: { jsonrpc: "2.0", id, method: "tools/call", params: { name: "list_comments", arguments: args } },
      });

    const only = result(await call(2, { account_id: notCollectedId })).result;
    expect(only.isError).toBe(true);
    expect(only.content[0].text).toContain("comments are not collected");
    expect(only.content[0].text).toContain("youtube.force-ssl");

    const mixed = result(await call(3, {})).result;
    expect(mixed.isError).toBeUndefined();
    expect(mixed.structuredContent.comments).toEqual([]);
    expect(mixed.structuredContent.accounts).toEqual([
      expect.objectContaining({ id: notCollectedId, commentsCollected: false, commentsNotCollectedReason: reason }),
      expect.objectContaining({ id: collectedId, commentsCollected: true }),
    ]);
    expect(mixed.structuredContent.notice).toContain("No comments");

    await app.close();
  });
});
