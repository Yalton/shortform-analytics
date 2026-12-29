import { describe, expect, it } from "vitest";

import {
  createSyncService,
  InitialSyncInProgressError,
  syncAccountWith,
  type SyncAccountContext,
  type SyncRepository,
} from "../../src/services/sync.js";
import type { BackfillSelection } from "../../src/domain/setup.js";
import type {
  ProviderAccount,
  ProviderAdapter,
  ProviderName,
  ProviderSyncPayload,
} from "../../src/providers/types.js";
import type { SafeError } from "../../src/domain/errors.js";
import { encryptSecret } from "../../src/security/crypto.js";

const encryptionKey = Buffer.alloc(32, 7);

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

function payload(views: number): ProviderSyncPayload {
  return {
    account,
    pagesProcessed: 1,
    accountMetrics: {
      followers: 10,
      totalLikes: null,
      totalViews: null,
      contentCount: 1,
      nativeMetrics: {},
    },
    analyticsDegraded: false,
    content: [
      {
        externalId: "video-1",
        contentType: "short",
        classificationStatus: "short",
        classificationSource: "youtube_analytics_creator_content_type",
        title: "Test Short",
        permalink: "https://youtube.com/watch?v=video-1",
        thumbnailUrl: null,
        publishedAt: new Date("2026-08-20T00:00:00Z"),
        durationSeconds: 12,
        metrics: {
          views,
          engagedViews: null,
          likes: 1,
          comments: 1,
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
      },
    ],
  };
}

class MemorySyncRepository implements SyncRepository {
  snapshots: ProviderSyncPayload[] = [];
  readonly persistSelections: BackfillSelection[] = [];
  status = "healthy";
  locked = false;
  readonly events: string[] = [];
  readonly finishedRuns: Array<{
    status: string;
    pagesProcessed: number | undefined;
    itemsProcessed: number | undefined;
    errorCategory: string | null;
    errorMessage: string | null;
  }> = [];
  /** accountIds whose sync run finished with status "completed", in order. */
  readonly completedAccountIds: string[] = [];
  /** accountId -> the SafeError it was most recently marked stale with. */
  readonly staleAccounts = new Map<string, SafeError>();
  private runNumber = 0;
  private readonly runAccounts = new Map<string, string>();
  readonly context: SyncAccountContext = {
    accountId: "account-1",
    provider: "youtube" as const,
    account,
    accessTokenCiphertext: encryptSecret("access-token", encryptionKey),
    connectionId: "connection-1",
    refreshTokenCiphertext: null as string | null,
    tokenExpiresAt: null as Date | null,
    backfillMode: "all" as const,
    backfillSince: null as Date | null,
  };
  /** Multi-account contexts, keyed by accountId; seeded with the default single-account context. */
  readonly contexts = new Map<string, SyncAccountContext>([["account-1", this.context]]);
  /** Overrides the iteration order returned by listAccountIds; can include ids with no context. */
  accountIdsOverride: string[] | null = null;
  pendingAccountIds: string[] | null = null;
  readonly initializingAccountIds = new Set<string>();
  failNextCreateSyncRun = false;
  crashAfterClaim = false;
  initialSyncLeaseLocked = false;

  async initializePendingAccounts(selection: BackfillSelection) {
    this.persistSelections.push(selection);
    const candidates = this.pendingAccountIds ?? [...this.contexts.keys()];
    const claimed = candidates.filter((accountId) => !this.completedAccountIds.includes(accountId));
    for (const accountId of claimed) this.initializingAccountIds.add(accountId);
    if (this.crashAfterClaim) {
      this.crashAfterClaim = false;
      throw new Error("process interrupted");
    }
    return claimed;
  }

  async withInitialSyncLease<T>(
    operation: (repository: SyncRepository) => Promise<T>,
  ): Promise<{ acquired: true; value: T } | { acquired: false }> {
    if (this.initialSyncLeaseLocked) return { acquired: false as const };
    this.initialSyncLeaseLocked = true;
    try {
      return { acquired: true as const, value: await operation(this) };
    } finally {
      this.initialSyncLeaseLocked = false;
    }
  }

  addAccount(accountId: string, provider: ProviderName, overrides: Partial<SyncAccountContext> = {}) {
    this.contexts.set(accountId, {
      accountId,
      connectionId: `connection-${accountId}`,
      provider,
      account: { ...account, provider, externalId: accountId, providerUserId: accountId },
      accessTokenCiphertext: encryptSecret("access-token", encryptionKey),
      refreshTokenCiphertext: null,
      tokenExpiresAt: null,
      backfillMode: "all",
      backfillSince: null,
      ...overrides,
    });
  }

  async listAccountIds() { return this.accountIdsOverride ?? [...this.contexts.keys()]; }
  async getAccountContext(accountId: string) { return this.contexts.get(accountId) ?? null; }
  async createSyncRun(input: { accountId: string; provider: string; correlationId: string }) {
    if (this.failNextCreateSyncRun) {
      this.failNextCreateSyncRun = false;
      throw new Error("sync run insert unavailable");
    }
    this.runNumber += 1;
    const runId = `run-${this.runNumber}`;
    this.runAccounts.set(runId, input.accountId);
    return runId;
  }
  async withAccountLease<T>(_accountId: string, operation: (repository: SyncRepository) => Promise<T>): Promise<{ acquired: true; value: T } | { acquired: false }> {
    if (this.locked) return { acquired: false as const };
    this.locked = true;
    this.events.push("lease:start");
    try {
      return { acquired: true as const, value: await operation(this) };
    } finally {
      this.events.push("lease:end");
      this.locked = false;
    }
  }
  async persistSuccessfulSync(
    _accountId: string,
    _runId: string,
    next: ProviderSyncPayload,
    _capturedAt: Date,
    selection: BackfillSelection,
  ) {
    this.events.push("persist");
    this.persistSelections.push(selection);
    this.snapshots.push(next);
    return { itemsProcessed: next.content.length };
  }
  async finishSyncRun(
    syncRunId: string,
    result: {
      status: string;
      pagesProcessed?: number | undefined;
      itemsProcessed?: number | undefined;
      error?: { category: string; message: string } | undefined;
      degraded?: { message: string } | undefined;
    },
  ) {
    this.events.push("finish");
    this.finishedRuns.push({
      status: result.status,
      pagesProcessed: result.pagesProcessed,
      itemsProcessed: result.itemsProcessed,
      errorCategory: result.error?.category ?? (result.degraded ? "analytics_degraded" : null),
      errorMessage: result.error?.message ?? result.degraded?.message ?? null,
    });
    if (result.status === "completed") {
      const accountId = this.runAccounts.get(syncRunId);
      if (accountId) {
        this.completedAccountIds.push(accountId);
        this.initializingAccountIds.delete(accountId);
      }
    }
  }
  async updateConnectionTokens() { return true; }
  async markAccountStale(accountId: string, error: SafeError) {
    this.status = "stale";
    this.initializingAccountIds.delete(accountId);
    this.staleAccounts.set(accountId, error);
  }
  async markAccountStaleAndFinishSyncRun(accountId: string, _syncRunId: string, error: SafeError) {
    this.status = "stale";
    this.initializingAccountIds.delete(accountId);
    this.staleAccounts.set(accountId, error);
    this.events.push("fail-finish");
  }
}

class ClaimAwareSyncRepository extends MemorySyncRepository {
  readonly failContextReadOnceFor = new Set<string>();
  readonly returnNullContextOnceFor = new Set<string>();

  override async getAccountContext(accountId: string) {
    if (this.failContextReadOnceFor.delete(accountId) && this.initializingAccountIds.has(accountId)) {
      throw new Error("context lookup failed with access-token-secret");
    }
    if (this.returnNullContextOnceFor.delete(accountId) && this.initializingAccountIds.has(accountId)) {
      return null;
    }
    return super.getAccountContext(accountId);
  }
}

function adapterReturning(next: ProviderSyncPayload | Error): ProviderAdapter {
  return {
    provider: "youtube",
    describeCapabilities: () => ({ contentTypes: [], metrics: {} }),
    listAccounts: async () => [account],
    syncAccount: async () => {
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

describe("account sync", () => {
  it("skips a null-policy account before calling its adapter or creating a run", async () => {
    const repository = new MemorySyncRepository();
    repository.context.backfillMode = null;
    const syncAdapter = adapterReturning(payload(20));
    const sync = vi.spyOn(syncAdapter, "syncAccount");

    await expect(syncAccountWith({
      accountId: "account-1",
      repository,
      adapter: syncAdapter,
      accessToken: "access-token",
    })).rejects.toThrow("backfill policy");

    expect(sync).not.toHaveBeenCalled();
    expect(repository.events).toEqual([]);
  });

  it("returns the persisted item count for a since policy", async () => {
    const repository = new MemorySyncRepository();
    repository.context.backfillMode = "since";
    repository.context.backfillSince = new Date("2026-08-01T00:00:00.000Z");

    const result = await syncAccountWith({
      accountId: "account-1",
      repository,
      adapter: adapterReturning(payload(20)),
      accessToken: "access-token",
    });

    expect(result).toMatchObject({
      status: "completed",
      pagesProcessed: 1,
      itemsProcessed: 1,
    });
    expect(repository.persistSelections).toEqual([{
      mode: "since",
      since: new Date("2026-08-01T00:00:00.000Z"),
    }]);
  });

  it("creates a new snapshot without changing the previous observation", async () => {
    const repository = new MemorySyncRepository();
    repository.snapshots.push(payload(10));

    const result = await syncAccountWith({
      accountId: "account-1",
      repository,
      adapter: adapterReturning(payload(20)),
      accessToken: "access-token",
    });

    expect(result.status).toBe("completed");
    expect(repository.snapshots.map((snapshot) => snapshot.content[0]!.metrics.views)).toEqual([10, 20]);
  });

  it("records pages and items processed on a completed run", async () => {
    const repository = new MemorySyncRepository();

    const result = await syncAccountWith({
      accountId: "account-1",
      repository,
      adapter: adapterReturning(payload(20)),
      accessToken: "access-token",
    });

    expect(result.status).toBe("completed");
    expect(repository.finishedRuns).toEqual([
      {
        status: "completed",
        pagesProcessed: 1,
        itemsProcessed: 1,
        errorCategory: null,
        errorMessage: null,
      },
    ]);
  });

  it("records analytics degradation on a completed run without failing it", async () => {
    const repository = new MemorySyncRepository();
    const degradedPayload: ProviderSyncPayload = { ...payload(20), analyticsDegraded: true };

    const result = await syncAccountWith({
      accountId: "account-1",
      repository,
      adapter: adapterReturning(degradedPayload),
      accessToken: "access-token",
    });

    expect(result.status).toBe("completed");
    expect(repository.finishedRuns).toEqual([
      {
        status: "completed",
        pagesProcessed: 1,
        itemsProcessed: 1,
        errorCategory: "analytics_degraded",
        errorMessage: expect.any(String),
      },
    ]);
  });

  it("records no degradation for a healthy sync", async () => {
    const repository = new MemorySyncRepository();

    await syncAccountWith({
      accountId: "account-1",
      repository,
      adapter: adapterReturning({ ...payload(20), analyticsDegraded: false }),
      accessToken: "access-token",
    });

    expect(repository.finishedRuns).toEqual([
      {
        status: "completed",
        pagesProcessed: 1,
        itemsProcessed: 1,
        errorCategory: null,
        errorMessage: null,
      },
    ]);
  });

  it("preserves the last good snapshot after a provider failure", async () => {
    const repository = new MemorySyncRepository();
    repository.snapshots.push(payload(10));

    const result = await syncAccountWith({
      accountId: "account-1",
      repository,
      adapter: adapterReturning(new Error("provider down")),
      accessToken: "access-token",
    });

    expect(result.status).toBe("failed");
    expect(repository.snapshots).toHaveLength(1);
    expect(repository.snapshots[0]!.content[0]!.metrics.views).toBe(10);
    expect(repository.status).toBe("stale");
    expect(repository.events).toContain("fail-finish");
  });

  it("reports a held account lease without running the adapter", async () => {
    const repository = new MemorySyncRepository();
    repository.locked = true;
    let called = false;
    const result = await syncAccountWith({
      accountId: "account-1",
      repository,
      adapter: {
        ...adapterReturning(payload(20)),
        syncAccount: async () => {
          called = true;
          return payload(20);
        },
      },
      accessToken: "access-token",
    });

    expect(result.status).toBe("already_running");
    expect(called).toBe(false);
  });

  it("finalizes a successful run before releasing the account lease", async () => {
    const repository = new MemorySyncRepository();

    await syncAccountWith({
      accountId: "account-1",
      repository,
      adapter: adapterReturning(payload(20)),
      accessToken: "access-token",
    });

    expect(repository.events).toEqual([
      "lease:start",
      "persist",
      "finish",
      "lease:end",
    ]);
  });
});

describe("per-provider token refresh", () => {
  it("refreshes an account's token through its own provider's service", async () => {
    const refreshCalls: Array<{ provider: string; refreshToken: string | null }> = [];
    const repository = new MemorySyncRepository();
    // Force the refresh path: an expired token with a refresh token available.
    repository.context.tokenExpiresAt = new Date("2020-01-01T00:00:00Z");
    repository.context.refreshTokenCiphertext = encryptSecret("refresh-token", encryptionKey);
    repository.context.accessTokenCiphertext = encryptSecret("stale-token", encryptionKey);

    const service = createSyncService({
      repository,
      adapters: { youtube: adapterReturning(payload(20)) },
      encryptionKey,
      refreshAccessToken: async (provider, credentials) => {
        refreshCalls.push({ provider, refreshToken: credentials.refreshToken });
        return { accessToken: "fresh-token", tokenExpiresAt: null };
      },
    });

    await service.syncAccount("account-1");

    expect(refreshCalls).toEqual([{ provider: "youtube", refreshToken: "refresh-token" }]);
  });

  it("passes a null refresh token through to the provider", async () => {
    const seen: Array<{ accessToken: string; refreshToken: string | null }> = [];
    const repository = new MemorySyncRepository();
    repository.context.tokenExpiresAt = new Date("2020-01-01T00:00:00Z");
    repository.context.refreshTokenCiphertext = null;

    const service = createSyncService({
      repository,
      adapters: { youtube: adapterReturning(payload(20)) },
      encryptionKey,
      refreshAccessToken: async (_provider, credentials) => {
        seen.push(credentials);
        return { accessToken: "fresh", tokenExpiresAt: null };
      },
    });

    await service.syncAccount("account-1");

    expect(seen).toHaveLength(1);
    expect(seen[0]?.refreshToken).toBeNull();
    expect(seen[0]?.accessToken.length).toBeGreaterThan(0);
  });
});

describe("syncAllAccounts", () => {
  it("syncs every other account when one has an unregistered provider", async () => {
    const repository = new MemorySyncRepository();
    repository.addAccount("account-2", "tiktok");
    repository.addAccount("account-3", "youtube");

    const service = createSyncService({
      repository,
      adapters: { youtube: adapterReturning(payload(20)) },
      encryptionKey,
      refreshAccessToken: async () => ({ accessToken: "unused", tokenExpiresAt: null }),
    });

    await expect(service.syncAllAccounts()).resolves.toBeUndefined();

    expect(repository.completedAccountIds).toEqual(["account-1", "account-3"]);
  });

  it("marks the unregistered-provider account stale instead of throwing out of the loop", async () => {
    const repository = new MemorySyncRepository();
    repository.addAccount("account-2", "tiktok");

    const service = createSyncService({
      repository,
      adapters: { youtube: adapterReturning(payload(20)) },
      encryptionKey,
      refreshAccessToken: async () => ({ accessToken: "unused", tokenExpiresAt: null }),
    });

    await service.syncAllAccounts();

    expect(repository.staleAccounts.has("account-2")).toBe(true);
    expect(repository.completedAccountIds).not.toContain("account-2");
    const error = repository.staleAccounts.get("account-2");
    expect(error?.message ?? "").not.toMatch(/undefined/);
  });

  it("does not stop later accounts when an earlier account's sync fails", async () => {
    const repository = new MemorySyncRepository();
    repository.addAccount("account-3", "youtube");
    repository.accountIdsOverride = ["account-1", "account-3"];
    const adapter: ProviderAdapter = {
      ...adapterReturning(payload(20)),
      syncAccount: async (_accessToken, providerAccount) => {
        if (providerAccount.externalId === "channel-1") throw new Error("provider down");
        return payload(20);
      },
    };

    const service = createSyncService({
      repository,
      adapters: { youtube: adapter },
      encryptionKey,
      refreshAccessToken: async () => ({ accessToken: "unused", tokenExpiresAt: null }),
    });

    await expect(service.syncAllAccounts()).resolves.toBeUndefined();

    expect(repository.staleAccounts.has("account-1")).toBe(true);
    expect(repository.completedAccountIds).toEqual(["account-3"]);
  });
});

describe("initial sync", () => {
  it("rejects a concurrent coordinator without claiming accounts", async () => {
    const repository = new MemorySyncRepository();
    repository.initialSyncLeaseLocked = true;
    const service = createSyncService({
      repository,
      adapters: { youtube: adapterReturning(payload(20)) },
      encryptionKey,
      refreshAccessToken: async () => ({ accessToken: "unused", tokenExpiresAt: null }),
    });

    await expect(service.initialSync({ mode: "all", since: null })).rejects.toBeInstanceOf(
      InitialSyncInProgressError,
    );
    expect(repository.persistSelections).toEqual([]);
  });

  it("reclaims an initializing account after the coordinator is interrupted", async () => {
    const repository = new MemorySyncRepository();
    repository.pendingAccountIds = ["account-1"];
    repository.crashAfterClaim = true;
    const service = createSyncService({
      repository,
      adapters: { youtube: adapterReturning(payload(20)) },
      encryptionKey,
      refreshAccessToken: async () => ({ accessToken: "unused", tokenExpiresAt: null }),
    });

    await expect(service.initialSync({ mode: "all", since: null })).rejects.toThrow(
      "process interrupted",
    );

    const results = await service.initialSync({ mode: "all", since: null });

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      accountId: "account-1",
      status: "completed",
    });
  });

  it("recovers a claimed account when its context disappears and keeps it retryable", async () => {
    const repository = new ClaimAwareSyncRepository();
    repository.returnNullContextOnceFor.add("account-1");
    repository.pendingAccountIds = ["account-1"];
    const service = createSyncService({
      repository,
      adapters: { youtube: adapterReturning(payload(20)) },
      encryptionKey,
      refreshAccessToken: async () => ({ accessToken: "unused", tokenExpiresAt: null }),
    });

    const failedResults = await service.initialSync({ mode: "all", since: null });

    expect(failedResults[0]?.status).toBe("failed");
    expect(repository.staleAccounts.get("account-1")?.message).toBe(
      "Analytics account was not found",
    );
    expect(repository.initializingAccountIds.has("account-1")).toBe(false);

    const retriedResults = await service.initialSync({ mode: "all", since: null });

    expect(retriedResults[0]).toMatchObject({
      accountId: "account-1",
      status: "completed",
      syncRunId: "run-1",
    });
  });

  it("recovers a claimed account when reading its context fails and continues to later accounts", async () => {
    const repository = new ClaimAwareSyncRepository();
    repository.addAccount("account-2", "youtube");
    repository.pendingAccountIds = ["account-1", "account-2"];
    repository.failContextReadOnceFor.add("account-1");
    const service = createSyncService({
      repository,
      adapters: { youtube: adapterReturning(payload(20)) },
      encryptionKey,
      refreshAccessToken: async () => ({ accessToken: "unused", tokenExpiresAt: null }),
    });

    const results = await service.initialSync({ mode: "all", since: null });

    expect(results).toEqual([
      {
        accountId: "account-1",
        provider: "unknown",
        displayName: "Unknown account",
        status: "failed",
        syncRunId: null,
        pagesProcessed: null,
        itemsProcessed: null,
        errorMessage: "Analytics account could not be synchronized",
      },
      {
        accountId: "account-2",
        provider: "youtube",
        displayName: "Studio Channel",
        status: "completed",
        syncRunId: "run-1",
        pagesProcessed: 1,
        itemsProcessed: 1,
        errorMessage: null,
      },
    ]);
    expect(repository.staleAccounts.get("account-1")?.message).toBe(
      "The analytics operation could not be completed.",
    );
    expect(repository.initializingAccountIds.has("account-1")).toBe(false);
    expect(repository.completedAccountIds).toEqual(["account-2"]);
    expect(results[0]?.errorMessage).not.toContain("access-token-secret");

    const retriedResults = await service.initialSync({ mode: "all", since: null });

    expect(retriedResults).toHaveLength(1);
    expect(retriedResults[0]).toMatchObject({
      accountId: "account-1",
      status: "completed",
      syncRunId: "run-2",
    });
  });

  it("marks a claimed account stale when creating its first sync run fails so it can be claimed again", async () => {
    const repository = new MemorySyncRepository();
    repository.pendingAccountIds = ["account-1"];
    repository.failNextCreateSyncRun = true;
    const service = createSyncService({
      repository,
      adapters: { youtube: adapterReturning(payload(20)) },
      encryptionKey,
      refreshAccessToken: async () => ({ accessToken: "unused", tokenExpiresAt: null }),
    });

    const failedResults = await service.initialSync({ mode: "all", since: null });

    expect(failedResults).toEqual([{
      accountId: "account-1",
      provider: "youtube",
      displayName: "Studio Channel",
      status: "failed",
      syncRunId: null,
      pagesProcessed: null,
      itemsProcessed: null,
      errorMessage: "Analytics account could not be synchronized",
    }]);
    expect(repository.staleAccounts.get("account-1")?.message).toBe(
      "The analytics operation could not be completed.",
    );

    const retriedResults = await service.initialSync({ mode: "all", since: null });

    expect(retriedResults).toHaveLength(1);
    expect(retriedResults[0]).toMatchObject({
      accountId: "account-1",
      status: "completed",
      syncRunId: "run-1",
    });
  });

  it("continues after one account returns a provider failure", async () => {
    const repository = new MemorySyncRepository();
    repository.addAccount("account-2", "youtube");
    repository.pendingAccountIds = ["account-1", "account-2"];
    const adapter: ProviderAdapter = {
      ...adapterReturning(payload(20)),
      syncAccount: async (_accessToken, providerAccount) => {
        if (providerAccount.externalId === "account-2") throw new Error("provider down");
        return payload(20);
      },
    };
    const service = createSyncService({
      repository,
      adapters: { youtube: adapter },
      encryptionKey,
      refreshAccessToken: async () => ({ accessToken: "unused", tokenExpiresAt: null }),
    });

    const results = await service.initialSync({ mode: "all", since: null });

    expect(results.map((result) => [result.accountId, result.status])).toEqual([
      ["account-1", "completed"],
      ["account-2", "failed"],
    ]);
    expect(results[0]).toMatchObject({
      provider: "youtube",
      displayName: "Studio Channel",
      pagesProcessed: 1,
      itemsProcessed: 1,
    });
  });
});
