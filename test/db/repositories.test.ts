import { describe, expect, it, vi } from "vitest";
import { inspect } from "node:util";
import { drizzle } from "drizzle-orm/node-postgres";

import * as schema from "../../src/db/schema.js";
import { METRIC_CATALOG } from "../../src/domain/metric-catalog.js";
import {
  DrizzleAnalyticsRepository,
  DrizzleYouTubeConnectionStore,
  preserveKnownClassification,
  toContentSnapshotRow,
  toSafeContentItem,
} from "../../src/db/repositories.js";
import type { ProviderAccount } from "../../src/providers/types.js";
import type { ProviderSyncPayload } from "../../src/providers/types.js";
import { CONTENT_DETAIL_SNAPSHOT_LIMIT } from "../../src/services/leaderboard.js";
import { toSetupAccountInfo } from "../../src/services/setup.js";
import type { SyncRepository } from "../../src/services/sync.js";

const account: ProviderAccount = {
  provider: "youtube",
  externalId: "channel-1",
  providerUserId: "channel-1",
  displayName: "Studio Channel",
  handle: null,
  profileUrl: "https://www.youtube.com/channel/channel-1",
  avatarUrl: null,
  accountType: "youtube_channel",
  followerCount: 10,
  uploadsPlaylistId: "uploads-1",
  nativeMetadata: {},
};

describe("YouTube connection persistence", () => {
  it("ignores contention-only runs when deriving setup status", async () => {
    const accountRow = {
      id: "account-1",
      connectionId: "connection-1",
      provider: "youtube",
      externalAccountId: "UC-real-channel",
      displayName: "Studio Channel",
      followerCount: 42,
      status: "healthy",
      lastSuccessfulSync: null,
      lastAttemptedSync: null,
      errorCategory: null,
      errorMessage: null,
      backfillMode: "all",
      backfillSince: null,
    };
    const contentionRun = {
      accountId: "account-1",
      status: "already_running",
      pagesProcessed: 0,
      itemsProcessed: 0,
    };
    const activeRun = {
      accountId: "account-1",
      status: "running",
      pagesProcessed: 0,
      itemsProcessed: 0,
    };
    const unavailableAccountRow = { ...accountRow, id: "account-2", displayName: "Unavailable", followerCount: null };
    const mockAccountRow = { ...accountRow, id: "account-3", provider: "tiktok", externalAccountId: "mock-tiktok-account", displayName: "TikTok (mock data)" };
    const db = {
      select: () => ({
        from: (table: unknown) => {
          if (table === schema.accounts) {
            return { orderBy: async () => [accountRow, unavailableAccountRow, mockAccountRow] };
          }
          if (table === schema.providerConnections) {
            return Promise.resolve([
              { id: "connection-1", scopes: ["https://www.googleapis.com/auth/youtube.readonly"] },
            ]);
          }
          return {
            where: () => ({ orderBy: async () => [activeRun] }),
            orderBy: async () => [contentionRun, activeRun],
          };
        },
      }),
    };
    const repository = new DrizzleAnalyticsRepository(db as never);

    const [summary, unavailableSummary, mockSummary] = await repository.listAccounts();

    expect(summary).toBeDefined();
    // Mock-mode accounts are flagged as test data so MCP answers can mark them.
    expect(summary?.testData).toBe(false);
    expect(mockSummary?.testData).toBe(true);
    // A read-only YouTube sign-in cannot read comments (bead sfa-ezc).
    expect(summary?.commentsCollected).toBe(false);
    expect(summary?.commentsNotCollectedReason).toContain("youtube.force-ssl");
    expect(summary?.followerCount).toBe(42);
    expect(unavailableSummary?.followerCount).toBeNull();
    expect(summary?.latestSyncStatus).toBe("running");
    expect(toSetupAccountInfo(summary!).status).toBe("syncing");
  });

  it("allows a later coordinator to reclaim an interrupted initializing claim", async () => {
    const queries: string[] = [];
    let claimed = false;
    const client = {
      query: vi.fn(async (input: string | { text: string }) => {
        const text = typeof input === "string" ? input : input.text;
        queries.push(text);
        if (!text.includes('update "accounts"')) return { rows: [] };

        if (!claimed) {
          claimed = true;
          return { rows: [["account-1"]] };
        }
        return { rows: [["account-1"]] };
      }),
    };
    const db = drizzle.mock({ schema });
    (db as unknown as { session: { client: typeof client } }).session.client = client;
    const repository = new DrizzleAnalyticsRepository(db as never);
    const selection = { mode: "all" as const, since: null };

    const firstClaim = await repository.initializePendingAccounts(selection);
    const secondClaim = await repository.initializePendingAccounts(selection);

    expect(firstClaim).toEqual(["account-1"]);
    expect(secondClaim).toEqual(["account-1"]);
    const updateQuery = queries.find((query) => query.includes('update "accounts"'));
    expect(updateQuery).not.toContain('"accounts"."status" <>');
    expect(updateQuery).toContain('"status" =');
  });

  it("holds the initial-sync coordinator lock on one client and releases it", async () => {
    const queries: string[] = [];
    const client = {
      query: vi.fn(async (input: string | { text: string }) => {
        const text = typeof input === "string" ? input : input.text;
        queries.push(text);
        return text.includes("pg_try_advisory_lock")
          ? { rows: [{ acquired: true }] }
          : { rows: [{ unlocked: true }] };
      }),
      release: vi.fn(),
    };
    const pool = { connect: vi.fn(async () => client) };
    const repository = new DrizzleAnalyticsRepository({} as never, pool as never);
    let callbackRepository: SyncRepository | undefined;

    await expect(repository.withInitialSyncLease(async (leasedRepository) => {
      callbackRepository = leasedRepository;
      return "completed";
    })).resolves.toEqual({ acquired: true, value: "completed" });

    expect(callbackRepository).toBeInstanceOf(DrizzleAnalyticsRepository);
    expect(pool.connect).toHaveBeenCalledOnce();
    expect(client.query).toHaveBeenCalledTimes(2);
    expect(queries[0]).toContain("pg_try_advisory_lock");
    expect(queries[1]).toContain("pg_advisory_unlock");
    expect(client.release).toHaveBeenCalledOnce();
  });

  it("does not invoke the initial-sync callback when its coordinator lock is held", async () => {
    const client = {
      query: vi.fn(async () => ({ rows: [{ acquired: false }] })),
      release: vi.fn(),
    };
    const pool = { connect: vi.fn(async () => client) };
    const repository = new DrizzleAnalyticsRepository({} as never, pool as never);
    const callback = vi.fn(async () => "unreachable");

    await expect(repository.withInitialSyncLease(callback)).resolves.toEqual({ acquired: false });

    expect(callback).not.toHaveBeenCalled();
    expect(client.release).toHaveBeenCalledOnce();
  });

  it("adds the account id to the content query filter", async () => {
    const queries: Array<{ text: string; values?: unknown[] }> = [];
    const client = {
      query: vi.fn(async (
        input: string | { text: string; values?: unknown[] },
        values?: unknown[],
      ) => {
        const text = typeof input === "string" ? input : input.text;
        const parameters = values ?? (typeof input === "string" ? undefined : input.values);
        queries.push(parameters ? { text, values: parameters } : { text });
        return { rows: [] };
      }),
    };
    const db = drizzle.mock({ schema });
    (db as unknown as { session: { client: typeof client } }).session.client = client;
    const repository = new DrizzleAnalyticsRepository(db as never);

    await repository.listContent({
      accountId: "account-2",
      platform: null,
      contentType: "short",
      from: null,
      to: null,
      search: null,
      sort: "percentileRank",
      dir: "desc",
      limit: 100,
      cursor: null,
    } as never);

    expect(queries[0]?.text).toContain('"content_items"."account_id" =');
    expect(queries[0]?.values).toContain("account-2");
  });

  it("uses the latest non-null view count for the global rank basis", async () => {
    const contentRows = [{ id: "content-1" }, { id: "content-2" }];
    const snapshotRows = [
      { contentId: "content-1", capturedAt: new Date("2026-08-30T00:00:00Z"), views: null },
      { contentId: "content-1", capturedAt: new Date("2026-08-29T00:00:00Z"), views: 42 },
      { contentId: "content-2", capturedAt: new Date("2026-08-30T00:00:00Z"), views: 0 },
    ];
    const db = {
      select: () => ({
        from: (table: unknown) => {
          if (table === schema.contentItems) {
            return { where: async () => contentRows };
          }
          if (table === schema.contentMetricSnapshots) {
            return {
              where: () => ({ orderBy: async () => snapshotRows }),
            };
          }
          throw new Error("unexpected table");
        },
      }),
    };
    const repository = new DrizzleAnalyticsRepository(db as never);

    await expect(repository.listGlobalRankBasis()).resolves.toEqual([
      { id: "content-1", value: 42 },
      { id: "content-2", value: 0 },
    ]);
  });

  it("preserves confirmed classification when enrichment is unknown", () => {
    const existing = {
      contentType: "short",
      classificationStatus: "short" as const,
      classificationSource: "youtube_analytics_creator_content_type",
    };

    expect(
      preserveKnownClassification(
        { contentType: "youtube_video", classificationStatus: "unknown", classificationSource: null },
        existing,
      ),
    ).toEqual(existing);
  });

  it("preserves an existing refresh token when reconnect omits one", async () => {
    const providerQueries: string[] = [];
    const client = {
      query: vi.fn(async (input: string | { text: string }) => {
        const text = typeof input === "string" ? input : input.text;
        if (text.includes('insert into "provider_connections"')) {
          providerQueries.push(text);
          return { rows: [{ id: "connection-1" }] };
        }
        if (text.includes('insert into "accounts"')) return { rows: [{ id: "account-1" }] };
        return { rows: [] };
      }),
    };
    const db = drizzle.mock({ schema });
    (db as unknown as { session: { client: typeof client } }).session.client = client;
    const store = new DrizzleYouTubeConnectionStore(db as never);
    const input = {
      provider: "youtube" as const,
      providerUserId: "channel-1",
      accessTokenCiphertext: "access-new",
      refreshTokenCiphertext: "refresh-old",
      tokenExpiresAt: new Date("2026-08-27T02:00:00Z"),
      scopes: [],
      account,
    };

    await store.saveConnection(input);
    await store.saveConnection({ ...input, accessTokenCiphertext: "access-newer", refreshTokenCiphertext: null });

    expect(providerQueries[1]).toContain('"provider_connections"."refresh_token_ciphertext"');
  });

  it("finalizes stale account and failed run in one transaction", async () => {
    const queries: string[] = [];
    const client = {
      query: vi.fn(async (input: string | { text: string }) => {
        queries.push(typeof input === "string" ? input : input.text);
        return { rows: [] };
      }),
    };
    const db = drizzle.mock({ schema });
    (db as unknown as { session: { client: typeof client } }).session.client = client;
    const repository = new DrizzleAnalyticsRepository(db as never);

    await repository.markAccountStaleAndFinishSyncRun(
      "account-1",
      "run-1",
      { category: "temporary", message: "temporary", correlationId: "correlation-1" },
      new Date("2026-08-27T01:00:00Z"),
      "connection-1",
      "access-old",
    );

    const accountUpdate = queries.findIndex((query) => query.includes('update "accounts"'));
    const runUpdate = queries.findIndex((query) => query.includes('update "sync_runs"'));
    expect(queries[0]).toBe("begin");
    expect(accountUpdate).toBeGreaterThan(0);
    expect(runUpdate).toBeGreaterThan(accountUpdate);
    expect(queries.at(-1)).toBe("commit");
    expect(queries[accountUpdate]).toContain("exists");
    expect(queries[accountUpdate]).toContain('"access_token_ciphertext"');
  });

  it("guards token refresh writes against a reconnect that won the race", async () => {
    const queries: string[] = [];
    const client = {
      query: vi.fn(async (input: string | { text: string }) => {
        queries.push(typeof input === "string" ? input : input.text);
        return { rows: [] };
      }),
    };
    const db = drizzle.mock({ schema });
    (db as unknown as { session: { client: typeof client } }).session.client = client;
    const repository = new DrizzleAnalyticsRepository(db as never);

    await repository.updateConnectionTokens({
      connectionId: "connection-1",
      expectedAccessTokenCiphertext: "access-old",
      accessTokenCiphertext: "access-new",
      refreshTokenCiphertext: "refresh-new",
      tokenExpiresAt: new Date("2026-08-27T02:00:00Z"),
      refreshedAt: new Date("2026-08-27T01:00:00Z"),
    });

    const update = queries.find((query) => query.includes('update "provider_connections"'));
    expect(update).toContain('"access_token_ciphertext" =');
    expect(update).toContain('"provider_connections"."access_token_ciphertext"');
  });

  it("returns a usable context for a recognised non-YouTube provider", async () => {
    const rows = [
      [
        // accounts columns, in select order
        "account-1",
        "connection-1",
        "tiktok",
        "external-1",
        "Display Name",
        null,
        null,
        null,
        "uploads-1",
        null,
        null,
        null,
        10,
        null,
        null,
        "healthy",
        null,
        null,
        new Date("2026-08-01T00:00:00Z"),
        new Date("2026-08-01T00:00:00Z"),
        // provider_connections columns, in select order
        "connection-1",
        "tiktok",
        "user-1",
        "access-cipher",
        "refresh-cipher",
        new Date("2026-08-27T02:00:00Z"),
        [],
        null,
        "healthy",
        null,
        null,
        new Date("2026-08-01T00:00:00Z"),
        new Date("2026-08-01T00:00:00Z"),
      ],
    ];
    const client = {
      query: vi.fn(async () => ({ rows })),
    };
    const db = drizzle.mock({ schema });
    (db as unknown as { session: { client: typeof client } }).session.client = client;
    const repository = new DrizzleAnalyticsRepository(db as never);

    const context = await repository.getAccountContext("account-1");

    expect(context).not.toBeNull();
    expect(context?.provider).toBe("tiktok");
    expect(context?.account.provider).toBe("tiktok");
    expect(context?.account.externalId).toBe("external-1");
    expect(context?.backfillMode).toBeNull();
    expect(context?.backfillSince).toBeNull();
  });

  it("filters since content before inserting metadata and metrics snapshots", async () => {
    const updates: Array<{ table: unknown; values: Record<string, unknown> }> = [];
    const inserts: Array<{ table: unknown; values: unknown }> = [];
    const db = {
      update: (table: unknown) => ({
        set: (values: Record<string, unknown>) => {
          updates.push({ table, values });
          return { where: async () => [] };
        },
      }),
      insert: (table: unknown) => ({
        values: (values: unknown) => {
          inserts.push({ table, values });
          if (table === schema.contentItems) {
            return {
              onConflictDoUpdate: () => ({
                returning: async () => [{ id: "content-accepted" }],
              }),
            };
          }
          return Promise.resolve([]);
        },
      }),
      select: () => ({
        from: (table: unknown) => {
          if (table !== schema.contentItems) throw new Error("unexpected select");
          return { where: () => ({ limit: async () => [] }) };
        },
      }),
    };
    const repository = new DrizzleAnalyticsRepository(db as never);
    const item = (externalId: string, publishedAt: Date | null) => ({
      externalId,
      contentType: "short",
      classificationStatus: "short" as const,
      classificationSource: "provider",
      title: externalId,
      permalink: `https://youtube.com/watch?v=${externalId}`,
      thumbnailUrl: null,
      publishedAt,
      durationSeconds: 10,
      metrics: {
        views: 10,
        engagedViews: null,
        likes: null,
        comments: null,
        shares: null,
        saves: null,
        reach: null,
        watchTimeMinutes: null,
        averageWatchTimeSeconds: null,
        averageViewedPercentage: null,
        followersGained: null,
      },
      providerMetricAt: null,
      nativeMetrics: {},
      nativeMetadata: {},
    });
    const payload: ProviderSyncPayload = {
      account,
      pagesProcessed: 2,
      accountMetrics: {
        followers: 10,
        totalLikes: null,
        totalViews: null,
        contentCount: 3,
        nativeMetrics: {},
      },
      analyticsDegraded: false,
      content: [
        item("old", new Date("2026-07-31T23:59:59Z")),
        item("accepted", new Date("2026-08-01T00:00:00Z")),
        item("undated", null),
      ],
    };

    const result = await repository.persistSuccessfulSync(
      "account-1",
      "run-1",
      payload,
      new Date("2026-08-30T00:00:00Z"),
      { mode: "since", since: new Date("2026-08-01T00:00:00Z") },
    );

    expect(result).toEqual({ itemsProcessed: 1 });
    expect(inserts.filter((insert) => insert.table === schema.contentItems)).toHaveLength(1);
    expect(inserts.filter((insert) => insert.table === schema.accountMetricSnapshots)[0]?.values).toMatchObject({
      contentCount: 1,
    });
    expect(updates[0]?.values).toMatchObject({
      backfillMode: "since",
      backfillSince: new Date("2026-08-01T00:00:00Z"),
    });
  });

  it("suppresses account and content metric snapshots for metadata-only persistence", async () => {
    const inserts: Array<{ table: unknown; values: unknown }> = [];
    const updates: Array<Record<string, unknown>> = [];
    const db = {
      update: () => ({
        set: (values: Record<string, unknown>) => {
          updates.push(values);
          return { where: async () => [] };
        },
      }),
      insert: (table: unknown) => ({
        values: (values: unknown) => {
          inserts.push({ table, values });
          return table === schema.contentItems
            ? { onConflictDoUpdate: () => ({ returning: async () => [{ id: "content-1" }] }) }
            : Promise.resolve([]);
        },
      }),
      select: () => ({
        from: () => ({ where: () => ({ limit: async () => [] }) }),
      }),
    };
    const repository = new DrizzleAnalyticsRepository(db as never);

    const result = await repository.persistSuccessfulSync(
      "account-1",
      "run-1",
      {
        account,
        pagesProcessed: 1,
        accountMetrics: {
          followers: 10,
          totalLikes: null,
          totalViews: null,
          contentCount: 0,
          nativeMetrics: {},
        },
        analyticsDegraded: false,
        content: [],
      },
      new Date("2026-08-30T00:00:00Z"),
      { mode: "metadata_only", since: null },
    );

    expect(result).toEqual({ itemsProcessed: 0 });
    expect(inserts).toEqual([]);
    expect(updates[0]).toMatchObject({ backfillMode: "all", backfillSince: null });
  });

  it("returns null for an account with an unrecognised provider", async () => {
    const rows = [
      [
        "account-1",
        "connection-1",
        "bogus",
        "external-1",
        "Display Name",
        null,
        null,
        null,
        "uploads-1",
        null,
        null,
        null,
        10,
        null,
        null,
        "healthy",
        null,
        null,
        new Date("2026-08-01T00:00:00Z"),
        new Date("2026-08-01T00:00:00Z"),
        "connection-1",
        "bogus",
        "user-1",
        "access-cipher",
        "refresh-cipher",
        new Date("2026-08-27T02:00:00Z"),
        [],
        null,
        "healthy",
        null,
        null,
        new Date("2026-08-01T00:00:00Z"),
        new Date("2026-08-01T00:00:00Z"),
      ],
    ];
    const client = {
      query: vi.fn(async () => ({ rows })),
    };
    const db = drizzle.mock({ schema });
    (db as unknown as { session: { client: typeof client } }).session.client = client;
    const repository = new DrizzleAnalyticsRepository(db as never);

    const context = await repository.getAccountContext("account-1");

    expect(context).toBeNull();
  });

  it("rolls back account state if failed-run finalization cannot finish", async () => {
    const queries: string[] = [];
    const client = {
      query: vi.fn(async (input: string | { text: string }) => {
        const text = typeof input === "string" ? input : input.text;
        queries.push(text);
        if (text.includes('update "sync_runs"')) throw new Error("sync run update failed");
        return { rows: [] };
      }),
    };
    const db = drizzle.mock({ schema });
    (db as unknown as { session: { client: typeof client } }).session.client = client;
    const repository = new DrizzleAnalyticsRepository(db as never);

    await expect(repository.markAccountStaleAndFinishSyncRun(
      "account-1",
      "run-1",
      { category: "temporary", message: "temporary", correlationId: "correlation-1" },
      new Date("2026-08-27T01:00:00Z"),
      "connection-1",
      "access-old",
    )).rejects.toThrow('Failed query: update "sync_runs"');

    expect(queries[0]).toBe("begin");
    expect(queries.at(-1)).toBe("rollback");
    expect(queries).not.toContain("commit");
  });
});

describe("content snapshot mapping", () => {
  it("maps every normalized metric onto its snapshot column", () => {
    const capturedAt = new Date("2026-08-29T00:00:00Z");
    const row = toContentSnapshotRow({
      contentId: "content-1",
      capturedAt,
      publishedAt: new Date("2026-08-27T00:00:00Z"),
      providerMetricAt: null,
      metrics: {
        views: 1000,
        engagedViews: null,
        likes: 10,
        comments: 5,
        shares: 2,
        saves: null,
        reach: null,
        watchTimeMinutes: 120.5,
        averageWatchTimeSeconds: 7.25,
        averageViewedPercentage: 62.5,
        followersGained: 3,
      },
      nativeMetrics: {},
    });

    expect(row).toEqual({
      contentId: "content-1",
      capturedAt,
      providerMetricAt: null,
      views: 1000,
      engagedViews: null,
      likes: 10,
      comments: 5,
      shares: 2,
      saves: null,
      reach: null,
      watchTimeMinutes: 120.5,
      averageWatchTimeSeconds: 7.25,
      averageViewedPercentage: 62.5,
      followersGained: 3,
      viewsPerDay: 500,
      likesPerThousandViews: 10,
      engagementRate: 0.017,
      nativeMetrics: {},
    });
  });

  it("keeps an unavailable metric null rather than zero", () => {
    const capturedAt = new Date("2026-08-29T00:00:00Z");
    const row = toContentSnapshotRow({
      contentId: "content-1",
      capturedAt,
      publishedAt: null,
      providerMetricAt: null,
      metrics: {
        views: null,
        engagedViews: null,
        likes: null,
        comments: null,
        shares: null,
        saves: null,
        reach: null,
        watchTimeMinutes: null,
        averageWatchTimeSeconds: null,
        averageViewedPercentage: null,
        followersGained: null,
      },
      nativeMetrics: {},
    });

    expect(row).toEqual({
      contentId: "content-1",
      capturedAt,
      providerMetricAt: null,
      views: null,
      engagedViews: null,
      likes: null,
      comments: null,
      shares: null,
      saves: null,
      reach: null,
      watchTimeMinutes: null,
      averageWatchTimeSeconds: null,
      averageViewedPercentage: null,
      followersGained: null,
      viewsPerDay: null,
      likesPerThousandViews: null,
      engagementRate: null,
      nativeMetrics: {},
    });
  });
});

describe("content item mapping", () => {
  const accountRow: typeof schema.accounts.$inferSelect = {
    id: "account-1",
    connectionId: "connection-1",
    provider: "instagram",
    externalAccountId: "ig-1",
    displayName: "Studio Channel",
    handle: "studiochannel",
    profileUrl: "https://www.instagram.com/studiochannel",
    avatarUrl: null,
    uploadsPlaylistId: "n/a",
    backfillMode: null,
    backfillSince: null,
    accountType: "instagram_business",
    followerCount: 10,
    lastSuccessfulSync: null,
    lastAttemptedSync: null,
    status: "healthy",
    errorCategory: null,
    errorMessage: null,
    authAlertSentAt: null,
    createdAt: new Date("2026-08-01T00:00:00Z"),
    updatedAt: new Date("2026-08-01T00:00:00Z"),
  };

  const contentRow: typeof schema.contentItems.$inferSelect = {
    id: "content-1",
    accountId: "account-1",
    provider: "instagram",
    externalContentId: "reel-1",
    contentType: "short",
    classificationStatus: "short",
    classificationSource: "provider",
    title: "A reel",
    permalink: "https://www.instagram.com/reel/reel-1",
    thumbnailUrl: null,
    publishedAt: new Date("2026-08-27T00:00:00Z"),
    durationSeconds: 30,
    firstSeenAt: new Date("2026-08-27T00:00:00Z"),
    lastMetadataSyncAt: null,
    rawMetadata: null,
    createdAt: new Date("2026-08-27T00:00:00Z"),
    updatedAt: new Date("2026-08-27T00:00:00Z"),
  };

  function snapshotRow(
    overrides: Partial<typeof schema.contentMetricSnapshots.$inferSelect>,
  ): typeof schema.contentMetricSnapshots.$inferSelect {
    return {
      id: "snapshot-1",
      contentId: "content-1",
      capturedAt: new Date("2026-08-29T00:00:00Z"),
      providerMetricAt: null,
      views: 1000,
      engagedViews: null,
      likes: 10,
      comments: 5,
      shares: 2,
      saves: null,
      reach: null,
      watchTimeMinutes: null,
      averageWatchTimeSeconds: null,
      averageViewedPercentage: null,
      followersGained: null,
      viewsPerDay: null,
      likesPerThousandViews: null,
      engagementRate: null,
      nativeMetrics: {},
      ...overrides,
    };
  }

  it("returns safe metadata and bounded snapshot history", async () => {
    const snapshots = [
      snapshotRow({
        id: "snapshot-new",
        capturedAt: new Date("2026-08-29T00:00:00Z"),
        views: 0,
        engagementRate: 0.12,
        viewsPerDay: 42,
        likesPerThousandViews: 7,
      }),
      snapshotRow({
        id: "snapshot-old",
        capturedAt: new Date("2026-08-28T00:00:00Z"),
        views: 900,
      }),
    ];
    let snapshotLimit: number | undefined;
    const db = {
      select: () => ({
        from: (table: unknown) => {
          if (table === schema.contentItems) {
            return {
              innerJoin: () => ({
                where: () => ({
                  limit: async () => [{ content: contentRow, account: { ...accountRow, errorMessage: "temporary" } }],
                }),
              }),
            };
          }
          return {
            where: () => ({
              orderBy: () => ({
                limit: async (limit: number) => {
                  snapshotLimit = limit;
                  return snapshots;
                },
              }),
            }),
          };
        },
      }),
    };
    const repository = new DrizzleAnalyticsRepository(db as never);

    const detail = await repository.getContentDetail("content-1");

    expect(snapshotLimit).toBe(CONTENT_DETAIL_SNAPSHOT_LIMIT);
    expect(detail).toMatchObject({
      id: "content-1",
      title: "A reel",
      durationSeconds: 30,
      account: {
        displayName: "Studio Channel",
        status: "healthy",
        errorMessage: "temporary",
      },
    });
    expect(detail?.snapshots.map((snapshot) => snapshot.capturedAt)).toEqual([
      "2026-08-29T00:00:00.000Z",
      "2026-08-28T00:00:00.000Z",
    ]);
    expect(detail?.snapshots[0]?.metrics.views).toBe(0);
    expect(detail?.snapshots[0]?.availability.views).toBe(true);
    expect(detail?.snapshots[0]?.derived).toEqual({
      engagementRate: 0.12,
      viewsPerDay: 42,
      likesPerThousandViews: 7,
    });
    expect(detail).not.toHaveProperty("rawMetadata");
  });

  it("surfaces saves and reach when the provider reports them", () => {
    const item = toSafeContentItem(
      contentRow,
      accountRow,
      snapshotRow({ saves: 42, reach: 500 }),
      undefined,
    );

    expect(item.metrics.saves).toBe(42);
    expect(item.metrics.reach).toBe(500);
    expect(item.availability.saves).toBe(true);
    expect(item.availability.reach).toBe(true);
  });

  it("reports saves and reach as null, not zero, when the provider omits them", () => {
    const item = toSafeContentItem(
      contentRow,
      accountRow,
      snapshotRow({ saves: null, reach: null }),
      undefined,
    );

    expect(item.metrics.saves).toBeNull();
    expect(item.metrics.reach).toBeNull();
    expect(item.availability.saves).toBe(false);
    expect(item.availability.reach).toBe(false);
  });

  it("emits every content metric declared by the catalog", () => {
    const item = toSafeContentItem(contentRow, accountRow, snapshotRow({}), undefined);
    const expectedKeys = Object.values(METRIC_CATALOG)
      .filter((definition) => definition.kind === "content")
      .map((definition) => definition.id);

    expect(Object.keys(item.metrics)).toEqual(expectedKeys);
  });
});

describe("account rate history", () => {
  it("returns one median history point for every overview rate in each snapshot batch", async () => {
    const rows = [
      {
        provider: "youtube",
        capturedAt: new Date("2026-08-29T00:00:00Z"),
        engagementRate: 0.02,
        averageViewedPercentage: 60,
        viewsPerDay: 100,
        likesPerThousandViews: 20,
      },
      {
        provider: "youtube",
        capturedAt: new Date("2026-08-29T00:00:00Z"),
        engagementRate: 0.04,
        averageViewedPercentage: 80,
        viewsPerDay: 200,
        likesPerThousandViews: 40,
      },
      {
        provider: "youtube",
        capturedAt: new Date("2026-08-20T00:00:00Z"),
        engagementRate: 0.01,
        averageViewedPercentage: 50,
        viewsPerDay: 50,
        likesPerThousandViews: 10,
      },
      {
        provider: "youtube",
        capturedAt: new Date("2026-08-10T00:00:00Z"),
        engagementRate: 0.05,
        averageViewedPercentage: null,
        viewsPerDay: null,
        likesPerThousandViews: null,
      },
    ];
    const repository = new DrizzleAnalyticsRepository({
      select: () => ({
        from: () => ({
          innerJoin: () => ({
            innerJoin: () => ({
              where: () => ({ orderBy: async () => rows }),
            }),
          }),
        }),
      }),
    } as never);

    await expect(repository.listAccountRateHistory()).resolves.toEqual([
      { provider: "youtube", capturedAt: "2026-08-29T00:00:00.000Z", rate: "engagementRate", value: 0.03 },
      { provider: "youtube", capturedAt: "2026-08-29T00:00:00.000Z", rate: "averageViewedPercentage", value: 70 },
      { provider: "youtube", capturedAt: "2026-08-29T00:00:00.000Z", rate: "viewsPerDay", value: 150 },
      { provider: "youtube", capturedAt: "2026-08-29T00:00:00.000Z", rate: "likesPerThousandViews", value: 30 },
      { provider: "youtube", capturedAt: "2026-08-20T00:00:00.000Z", rate: "engagementRate", value: 0.01 },
      { provider: "youtube", capturedAt: "2026-08-20T00:00:00.000Z", rate: "averageViewedPercentage", value: 50 },
      { provider: "youtube", capturedAt: "2026-08-20T00:00:00.000Z", rate: "viewsPerDay", value: 50 },
      { provider: "youtube", capturedAt: "2026-08-20T00:00:00.000Z", rate: "likesPerThousandViews", value: 10 },
      { provider: "youtube", capturedAt: "2026-08-10T00:00:00.000Z", rate: "engagementRate", value: 0.05 },
      { provider: "youtube", capturedAt: "2026-08-10T00:00:00.000Z", rate: "averageViewedPercentage", value: null },
      { provider: "youtube", capturedAt: "2026-08-10T00:00:00.000Z", rate: "viewsPerDay", value: null },
      { provider: "youtube", capturedAt: "2026-08-10T00:00:00.000Z", rate: "likesPerThousandViews", value: null },
    ]);
  });
});

describe("account audience history", () => {
  it("maps connected account snapshots without dropping zero or null follower values", async () => {
    const rows = [
      { accountId: "account-1", capturedAt: new Date("2026-08-31T00:00:00Z"), followers: 42 },
      { accountId: "account-2", capturedAt: new Date("2026-08-30T00:00:00Z"), followers: null },
      { accountId: "account-1", capturedAt: new Date("2026-08-29T00:00:00Z"), followers: 0 },
    ];
    const repository = new DrizzleAnalyticsRepository({
      select: () => ({
        from: (table: unknown) => {
          if (table !== schema.accountMetricSnapshots) throw new Error("unexpected table");
          return {
            innerJoin: (joinedTable: unknown) => {
              if (joinedTable !== schema.accounts) throw new Error("unexpected join");
              return { orderBy: async () => rows };
            },
          };
        },
      }),
    } as never);

    await expect(repository.listAccountAudienceHistory()).resolves.toEqual([
      { accountId: "account-1", capturedAt: "2026-08-31T00:00:00.000Z", value: 42 },
      { accountId: "account-2", capturedAt: "2026-08-30T00:00:00.000Z", value: null },
      { accountId: "account-1", capturedAt: "2026-08-29T00:00:00.000Z", value: 0 },
    ]);
  });
});

describe("account analytics data", () => {
  it("returns only the selected account's short-form observations in the inclusive date range", async () => {
    const accountId = "account-1";
    const accountRow = {
      id: accountId,
      connectionId: "connection-1",
      provider: "youtube",
      externalAccountId: "channel-1",
      displayName: "Studio Channel",
      handle: null,
      profileUrl: null,
      avatarUrl: null,
      uploadsPlaylistId: "uploads-1",
      backfillMode: null,
      backfillSince: null,
      accountType: "youtube_channel",
      followerCount: 10,
      lastSuccessfulSync: new Date("2026-08-31T00:00:00.000Z"),
      lastAttemptedSync: new Date("2026-08-31T00:00:00.000Z"),
      status: "healthy",
      errorCategory: null,
      errorMessage: null,
      createdAt: new Date("2026-08-01T00:00:00.000Z"),
      updatedAt: new Date("2026-08-31T00:00:00.000Z"),
    };
    const contentRow = {
      id: "content-in-account-1",
      accountId,
      provider: "youtube",
      externalContentId: "short-1",
      contentType: "short",
      classificationStatus: "short",
      classificationSource: "provider",
      title: "A short",
      permalink: null,
      thumbnailUrl: null,
      publishedAt: new Date("2026-08-01T00:00:00.000Z"),
      durationSeconds: 30,
      firstSeenAt: new Date("2026-08-01T00:00:00.000Z"),
      lastMetadataSyncAt: null,
      rawMetadata: null,
      createdAt: new Date("2026-08-01T00:00:00.000Z"),
      updatedAt: new Date("2026-08-01T00:00:00.000Z"),
    };
    const otherAccountRow = { ...accountRow, id: "account-2", displayName: "Other account" };
    const nonShortContentRow = {
      ...contentRow,
      id: "long-content-in-account-1",
      classificationStatus: "not_short",
    };
    const otherAccountContentRow = { ...contentRow, id: "content-in-account-2", accountId: otherAccountRow.id };
    const snapshot = (
      capturedAt: string,
      views: number | null,
      saves: number | null,
      contentId = contentRow.id,
    ) => ({
      id: `snapshot-${capturedAt}`,
      contentId,
      capturedAt: new Date(capturedAt),
      providerMetricAt: null,
      views,
      engagedViews: null,
      likes: null,
      comments: null,
      shares: null,
      saves,
      reach: null,
      watchTimeMinutes: null,
      averageWatchTimeSeconds: null,
      averageViewedPercentage: null,
      followersGained: null,
      engagementRate: 0,
      viewsPerDay: null,
      likesPerThousandViews: null,
      nativeMetrics: {},
    });
    const selectedContentSnapshots = [
      snapshot("2026-08-15T00:00:00.000Z", 0, null),
      snapshot("2026-08-01T00:00:00.000Z", 5, 3),
    ];
    const allContentRows = [
      {
        content: contentRow,
        snapshot: selectedContentSnapshots[0]!,
      },
      {
        content: nonShortContentRow,
        snapshot: snapshot("2026-08-15T00:00:00.000Z", 11, 6, nonShortContentRow.id),
      },
      {
        content: otherAccountContentRow,
        snapshot: snapshot("2026-08-15T00:00:00.000Z", 12, 7, otherAccountContentRow.id),
      },
    ];
    const allTimelineRows = [
      { capturedAt: new Date("2026-08-01T00:00:00.000Z"), value: 0, sampleSize: 1 },
      { capturedAt: new Date("2026-08-15T00:00:00.000Z"), value: 0, sampleSize: 1 },
    ];
    const allAudienceSnapshots = [
      { capturedAt: new Date("2026-08-15T00:00:00.000Z"), followers: null, accountId },
      { capturedAt: new Date("2026-08-01T00:00:00.000Z"), followers: 0, accountId },
      { capturedAt: new Date("2026-09-01T00:00:00.000Z"), followers: 20, accountId },
      { capturedAt: new Date("2026-08-15T00:00:00.000Z"), followers: 30, accountId: otherAccountRow.id },
    ];
    const db = {
      select: (fields?: Record<string, unknown>) => ({
        from: (table: unknown) => {
          if (table === schema.accounts) return { where: () => ({ limit: async () => [accountRow] }) };
          if (table === schema.syncRuns) {
            return { where: () => ({ orderBy: () => ({ limit: async () => [{ errorCategory: "analytics_degraded" }] }) }) };
          }
          if (table === schema.accountMetricSnapshots) {
            return {
              where: () => ({
                orderBy: async () => allAudienceSnapshots.filter((row) =>
                  row.capturedAt >= new Date("2026-08-01T00:00:00.000Z")
                  && row.capturedAt < new Date("2026-09-01T00:00:00.000Z")
                  && row.accountId === accountId,
                ),
              }),
            };
          }
          if (table === schema.contentMetricSnapshots && fields && "views" in fields) {
            return {
              where: () => ({
                orderBy: () => ({
                  limit: () => ({
                    as: () => ({}),
                  }),
                }),
              }),
            };
          }
          if (table === schema.contentItems) {
            return {
              innerJoinLateral: () => ({
                where: async () => allContentRows.filter((row) =>
                  row.content.accountId === accountId
                  && row.content.classificationStatus === "short"
                  && row.snapshot.capturedAt >= new Date("2026-08-01T00:00:00.000Z")
                  && row.snapshot.capturedAt < new Date("2026-09-01T00:00:00.000Z"),
                ),
              }),
            };
          }
          if (table === schema.contentMetricSnapshots) {
            return {
              innerJoin: () => ({
                where: () => ({
                  groupBy: () => ({
                    orderBy: async () => allTimelineRows,
                  }),
                }),
              }),
            };
          }
          throw new Error("unexpected table");
        },
      }),
    };
    const repository = new DrizzleAnalyticsRepository(db as never);

    const result = await repository.getAccountAnalyticsData(accountId, {
      from: new Date("2026-08-01T00:00:00.000Z"),
      toExclusive: new Date("2026-09-01T00:00:00.000Z"),
      fromDate: "2026-08-01",
      toDate: "2026-08-31",
    });

    expect(result?.account.id).toBe(accountId);
    expect(result?.analyticsDegraded).toBe(true);
    expect(result?.items.map((item) => item.id)).toEqual(["content-in-account-1"]);
    expect(result?.items[0]?.metrics.views).toBe(0);
    expect(result?.items[0]?.metrics.saves).toBeNull();
    expect(result?.engagementTimelinePoints).toEqual([
      { capturedAt: "2026-08-01T00:00:00.000Z", value: 0, sampleSize: 1 },
      { capturedAt: "2026-08-15T00:00:00.000Z", value: 0, sampleSize: 1 },
    ]);
    expect(result?.audienceHistory.every((point) => point.capturedAt.startsWith("2026-08"))).toBe(true);
    expect(result?.audienceHistory.map((point) => point.value)).toEqual([null, 0]);
  });

  it("returns null when the requested account does not exist", async () => {
    const repository = new DrizzleAnalyticsRepository({
      select: () => ({
        from: (table: unknown) => {
          if (table !== schema.accounts) throw new Error("unexpected table");
          return { where: () => ({ limit: async () => [] }) };
        },
      }),
    } as never);

    await expect(repository.getAccountAnalyticsData("unknown-account", {
      from: null,
      toExclusive: null,
      fromDate: null,
      toDate: null,
    })).resolves.toBeNull();
  });

  it("constrains account and content snapshot SQL by account and supplied date bounds without fetching JSONB blobs", async () => {
    const queries: Array<{ text: string; values?: unknown[] }> = [];
    const accountValues = [
      "account-1", "connection-1", "youtube", "channel-1", "Studio Channel", null, null, null, "uploads-1",
      null, null, "youtube_channel", 10, null, null, "healthy", null, null,
      new Date("2026-08-01T00:00:00.000Z"), new Date("2026-08-01T00:00:00.000Z"),
    ];
    const client = {
      query: vi.fn(async (input: string | { text: string; values?: unknown[] }, values?: unknown[]) => {
        const text = typeof input === "string" ? input : input.text;
        const parameters = values ?? (typeof input === "string" ? undefined : input.values);
        queries.push(parameters ? { text, values: parameters } : { text });
        if (text.includes('from "accounts"')) return { rows: [accountValues] };
        if (text.includes('from "sync_runs"')) return { rows: [[null]] };
        return { rows: [] };
      }),
    };
    const db = drizzle.mock({ schema });
    (db as unknown as { session: { client: typeof client } }).session.client = client;
    const repository = new DrizzleAnalyticsRepository(db as never);
    const from = new Date("2026-08-01T00:00:00.000Z");
    const toExclusive = new Date("2026-09-01T00:00:00.000Z");

    await repository.getAccountAnalyticsData("account-1", {
      from,
      toExclusive,
      fromDate: "2026-08-01",
      toDate: "2026-08-31",
    });

    const accountSnapshotQuery = queries.find((query) => query.text.includes('from "account_metric_snapshots"'));
    const lateralItemQuery = queries.find((query) => query.text.includes('inner join lateral'));
    const timelineQuery = queries.find((query) => query.text.includes('percentile_cont(0.5)'));

    expect(accountSnapshotQuery?.text).toContain('"account_metric_snapshots"."account_id" =');
    expect(accountSnapshotQuery?.text).toContain('"account_metric_snapshots"."captured_at" >=');
    expect(accountSnapshotQuery?.text).toContain('"account_metric_snapshots"."captured_at" <');
    expect(accountSnapshotQuery?.values).toEqual(expect.arrayContaining([
      "account-1",
      from.toISOString(),
      toExclusive.toISOString(),
    ]));

    expect(lateralItemQuery?.text).toContain('"content_items"."account_id" =');
    expect(lateralItemQuery?.text).toContain('"content_metric_snapshots"."captured_at" >=');
    expect(lateralItemQuery?.text).toContain('"content_metric_snapshots"."captured_at" <');
    expect(lateralItemQuery?.text).toContain('order by "content_metric_snapshots"."captured_at" desc limit');
    expect(lateralItemQuery?.text).not.toContain('"raw_metadata"');
    expect(lateralItemQuery?.text).not.toContain('"native_metrics"');
    expect(lateralItemQuery?.text).not.toContain('inner join "accounts"');
    expect(lateralItemQuery?.values).toEqual(expect.arrayContaining([
      "account-1",
      from.toISOString(),
      toExclusive.toISOString(),
    ]));

    expect(timelineQuery?.text).toContain('"content_items"."account_id" =');
    expect(timelineQuery?.text).toContain('"content_metric_snapshots"."captured_at" >=');
    expect(timelineQuery?.text).toContain('"content_metric_snapshots"."captured_at" <');
    expect(timelineQuery?.text).toContain('group by "content_metric_snapshots"."captured_at"');
    expect(timelineQuery?.text).not.toContain('"raw_metadata"');
    expect(timelineQuery?.text).not.toContain('"native_metrics"');
    expect(timelineQuery?.values).toEqual(expect.arrayContaining([
      "account-1",
      from.toISOString(),
      toExclusive.toISOString(),
    ]));
  });
});

describe("Short comment storage (bead sfa-dpg)", () => {
  const commentItem = (externalId: string) => ({
    externalId,
    contentType: "short",
    classificationStatus: "short" as const,
    classificationSource: "youtube_analytics_creator_content_type",
    title: `Short ${externalId}`,
    permalink: `https://youtube.com/watch?v=${externalId}`,
    thumbnailUrl: null,
    publishedAt: new Date("2026-12-01T00:00:00Z"),
    durationSeconds: 15,
    metrics: {
      views: 10,
      engagedViews: null,
      likes: null,
      comments: null,
      shares: null,
      saves: null,
      reach: null,
      watchTimeMinutes: null,
      averageWatchTimeSeconds: null,
      averageViewedPercentage: null,
      followersGained: null,
    },
    providerMetricAt: null,
    nativeMetrics: {},
    nativeMetadata: {},
  });

  function syncPayload(
    comments: ProviderSyncPayload["comments"],
    content: Array<ReturnType<typeof commentItem>>,
  ): ProviderSyncPayload {
    return {
      account,
      pagesProcessed: 1,
      accountMetrics: {
        followers: 10,
        totalLikes: null,
        totalViews: null,
        contentCount: content.length,
        nativeMetrics: {},
      },
      analyticsDegraded: false,
      ...(comments === undefined ? {} : { comments }),
      content,
    } satisfies ProviderSyncPayload;
  }

  it("upserts each ingested comment onto its persisted content row, deduped by provider comment id", async () => {
    const inserts: Array<{ table: unknown; values: Record<string, unknown> }> = [];
    const conflictTargets: unknown[] = [];
    const db = {
      update: () => ({ set: () => ({ where: async () => [] }) }),
      insert: (table: unknown) => ({
        values: (values: Record<string, unknown>) => {
          inserts.push({ table, values });
          if (table === schema.contentItems) {
            return {
              onConflictDoUpdate: () => ({
                returning: async () => [{ id: `content-id-${values.externalContentId}` }],
              }),
            };
          }
          return {
            onConflictDoUpdate: (conflict: unknown) => {
              conflictTargets.push(conflict);
              return Promise.resolve([]);
            },
          };
        },
      }),
      select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
    };
    const repository = new DrizzleAnalyticsRepository(db as never);

    await repository.persistSuccessfulSync(
      "account-1",
      "run-1",
      syncPayload(
        [
          {
            contentExternalId: "video-1",
            externalCommentId: "comment-1",
            authorDisplayName: "A Viewer",
            textDetail: "Great Short",
            publishedAt: new Date("2026-12-02T00:00:00Z"),
            likeCount: 4,
          },
        ],
        [commentItem("video-1")],
      ),
      new Date("2026-12-03T00:00:00Z"),
      { mode: "all", since: null },
    );

    const commentInserts = inserts.filter((insert) => insert.table === schema.contentComments);
    expect(commentInserts).toHaveLength(1);
    expect(commentInserts[0]!.values).toMatchObject({
      contentId: "content-id-video-1",
      provider: "youtube",
      externalCommentId: "comment-1",
      authorDisplayName: "A Viewer",
      commentText: "Great Short",
      likeCount: 4,
    });
    // Dedupe by comment id happens on conflict: a repeated sync updates the
    // stored row instead of inserting a second copy.
    expect(conflictTargets).toEqual([
      expect.objectContaining({
        target: [schema.contentComments.contentId, schema.contentComments.externalCommentId],
      }),
    ]);
  });

  it("attaches a comment to already-stored content the run did not re-persist", async () => {
    const inserts: Array<{ table: unknown; values: Record<string, unknown> }> = [];
    const db = {
      update: () => ({ set: () => ({ where: async () => [] }) }),
      insert: (table: unknown) => ({
        values: (values: Record<string, unknown>) => {
          inserts.push({ table, values });
          return { onConflictDoUpdate: () => Promise.resolve([]) };
        },
      }),
      select: () => ({
        from: () => ({
          where: async () => [{ id: "stored-content-id", externalContentId: "old-short" }],
        }),
      }),
    };
    const repository = new DrizzleAnalyticsRepository(db as never);

    await repository.persistSuccessfulSync(
      "account-1",
      "run-1",
      syncPayload(
        [
          {
            contentExternalId: "old-short",
            externalCommentId: "comment-old",
            authorDisplayName: null,
            textDetail: "Late comment on an old Short",
            publishedAt: new Date("2026-12-02T00:00:00Z"),
            likeCount: null,
          },
        ],
        [],
      ),
      new Date("2026-12-03T00:00:00Z"),
      { mode: "all", since: null },
    );

    const commentInserts = inserts.filter((insert) => insert.table === schema.contentComments);
    expect(commentInserts).toHaveLength(1);
    expect(commentInserts[0]!.values).toMatchObject({
      contentId: "stored-content-id",
      externalCommentId: "comment-old",
    });
  });

  it("drops a comment whose content row does not exist locally", async () => {
    const inserts: Array<{ table: unknown }> = [];
    const db = {
      update: () => ({ set: () => ({ where: async () => [] }) }),
      insert: (table: unknown) => ({
        values: (values: Record<string, unknown>) => {
          inserts.push({ table });
          return { onConflictDoUpdate: () => Promise.resolve([]) };
        },
      }),
      select: () => ({ from: () => ({ where: async () => [] }) }),
    };
    const repository = new DrizzleAnalyticsRepository(db as never);

    await repository.persistSuccessfulSync(
      "account-1",
      "run-1",
      syncPayload(
        [
          {
            contentExternalId: "missing-short",
            externalCommentId: "comment-x",
            authorDisplayName: null,
            textDetail: "Orphan",
            publishedAt: null,
            likeCount: null,
          },
        ],
        [],
      ),
      new Date("2026-12-03T00:00:00Z"),
      { mode: "all", since: null },
    );

    expect(inserts.filter((insert) => insert.table === schema.contentComments)).toHaveLength(0);
  });

  it("listComments returns newest-first rows with the read-API field names and date window", async () => {
    const now = new Date("2026-12-12T00:00:00Z");
    let capturedWhere: unknown;
    let capturedLimit: number | undefined;
    const db = {
      select: () => ({
        from: () => ({
          innerJoin: () => ({
            innerJoin: () => ({
              where: (condition: unknown) => {
                capturedWhere = condition;
                return {
                  orderBy: () => ({
                    limit: async (value: number) => {
                      capturedLimit = value;
                      return [{
                        comment: {
                          id: "123e4567-e89b-12d3-a456-426614174abc",
                          commentText: "Nice",
                          authorDisplayName: "A Viewer",
                          publishedAt: new Date("2026-12-11T00:00:00Z"),
                          likeCount: 2,
                        },
                        content: { externalContentId: "video-1", title: "A Short", permalink: "https://youtube.com/watch?v=video-1" },
                        account: { id: "123e4567-e89b-12d3-a456-426614174000", displayName: "Studio Channel" },
                      }];
                    },
                  }),
                };
              },
            }),
          }),
        }),
      }),
    };
    const repository = new DrizzleAnalyticsRepository(db as never);

    const comments = await repository.listComments({ limit: 50, sinceDays: 7, accountId: null }, now);

    expect(comments).toEqual([{
      id: "123e4567-e89b-12d3-a456-426614174abc",
      account_id: "123e4567-e89b-12d3-a456-426614174000",
      video_id: "video-1",
      video_title: "A Short",
      channel: "Studio Channel",
      text: "Nice",
      author: "A Viewer",
      published_at: "2026-12-11T00:00:00.000Z",
      like_count: 2,
      url: "https://youtube.com/watch?v=video-1",
    }]);
    expect(capturedLimit).toBe(50);
    // The window starts exactly seven days before `now`: the where clause
    // binds that date as one of its parameters.
    expect(inspect(capturedWhere, { depth: null })).toContain("2026-12-05T00:00:00.000Z");
  });

  it("listComments with sinceDays=0 omits the published-at filter for an unbounded all-time query", async () => {
    // `undefined` is the sentinel drizzle treats as "no WHERE clause" (same
    // convention listContent uses), so a caller asking for all time gets
    // every stored comment instead of the empty set `published_at >= now`
    // would return.
    let whereCalls = 0;
    const db = {
      select: () => ({
        from: () => ({
          innerJoin: () => ({
            innerJoin: () => ({
              where: (condition: unknown) => {
                whereCalls += 1;
                expect(condition).toBeUndefined();
                return {
                  orderBy: () => ({
                    limit: async () => [{
                      comment: {
                        id: "old-comment-id",
                        commentText: "Posted long ago",
                        authorDisplayName: "A Viewer",
                        publishedAt: new Date("2026-01-01T00:00:00Z"),
                        likeCount: null,
                      },
                      content: { externalContentId: "video-old", title: "An Old Short", permalink: "https://youtube.com/watch?v=video-old" },
                      account: { id: "123e4567-e89b-12d3-a456-426614174000", displayName: "Studio Channel" },
                    }],
                  }),
                };
              },
            }),
          }),
        }),
      }),
    };
    const repository = new DrizzleAnalyticsRepository(db as never);

    const comments = await repository.listComments(
      { limit: 200, sinceDays: 0, accountId: null },
      new Date("2026-12-12T00:00:00Z"),
    );

    expect(whereCalls).toBe(1);
    // The January comment is returned even though a `now - 0 days` window
    // would have excluded it.
    expect(comments).toEqual([{
      id: "old-comment-id",
      account_id: "123e4567-e89b-12d3-a456-426614174000",
      video_id: "video-old",
      video_title: "An Old Short",
      channel: "Studio Channel",
      text: "Posted long ago",
      author: "A Viewer",
      published_at: "2026-01-01T00:00:00.000Z",
      like_count: null,
      url: "https://youtube.com/watch?v=video-old",
    }]);
  });
  it("listComments with an accountId binds that account into the where clause", async () => {
    let capturedWhere: unknown;
    const db = {
      select: () => ({
        from: () => ({
          innerJoin: () => ({
            innerJoin: () => ({
              where: (condition: unknown) => {
                capturedWhere = condition;
                return { orderBy: () => ({ limit: async () => [] }) };
              },
            }),
          }),
        }),
      }),
    };
    const repository = new DrizzleAnalyticsRepository(db as never);

    await repository.listComments(
      { limit: 10, sinceDays: 0, accountId: "123e4567-e89b-12d3-a456-426614174999" },
      new Date("2026-12-12T00:00:00Z"),
    );

    expect(capturedWhere).toBeDefined();
    expect(inspect(capturedWhere, { depth: null })).toContain("123e4567-e89b-12d3-a456-426614174999");
  });
});
