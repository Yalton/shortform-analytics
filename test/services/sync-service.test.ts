import { describe, expect, it, vi } from "vitest";

import { ProviderError } from "../../src/domain/errors.js";
import { decryptSecret, encryptSecret } from "../../src/security/crypto.js";
import {
  createSyncService,
  type ProviderCredentials,
  type SyncRepository,
} from "../../src/services/sync.js";
import type { ProviderAccount, ProviderAdapter, ProviderSyncPayload } from "../../src/providers/types.js";

const key = Buffer.alloc(32, 7);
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

const payload: ProviderSyncPayload = {
  account,
  content: [],
  pagesProcessed: 1,
  accountMetrics: {
    followers: 10,
    totalLikes: null,
    totalViews: null,
    contentCount: 0,
    nativeMetrics: {},
  },
  analyticsDegraded: false,
};

class RefreshRepository implements SyncRepository {
  context = {
    accountId: "account-1",
    connectionId: "connection-1",
    provider: "youtube" as const,
    account,
    accessTokenCiphertext: encryptSecret("expired-access", key),
    refreshTokenCiphertext: encryptSecret("refresh-token", key),
    tokenExpiresAt: new Date("2026-08-27T00:00:00Z"),
    backfillMode: "all" as const,
    backfillSince: null,
  };
  updatedTokens: Parameters<NonNullable<SyncRepository["updateConnectionTokens"]>>[0] | undefined;
  updateResult = true;
  failedExpectedAccessTokenCiphertext: string | undefined;

  async getAccountContext() { return this.context; }
  async initializePendingAccounts() { return ["account-1"]; }
  async withInitialSyncLease<T>(
    operation: (repository: SyncRepository) => Promise<T>,
  ): Promise<{ acquired: true; value: T } | { acquired: false }> {
    return { acquired: true as const, value: await operation(this) };
  }
  async createSyncRun() { return "run-1"; }
  async withAccountLease<T>(_accountId: string, operation: (repository: SyncRepository) => Promise<T>): Promise<{ acquired: true; value: T } | { acquired: false }> {
    return { acquired: true as const, value: await operation(this) };
  }
  async persistSuccessfulSync() { return { itemsProcessed: 0 }; }
  async finishSyncRun() {}
  async markAccountStale() {}
  async markAccountStaleAndFinishSyncRun(
    _accountId: string,
    _syncRunId: string,
    _error: unknown,
    _finishedAt: Date,
    _connectionId: string,
    expectedAccessTokenCiphertext: string,
  ) {
    this.failedExpectedAccessTokenCiphertext = expectedAccessTokenCiphertext;
  }
  async updateConnectionTokens(input: Parameters<NonNullable<SyncRepository["updateConnectionTokens"]>>[0]) {
    this.updatedTokens = input;
    return this.updateResult;
  }
}

describe("sync token lifecycle", () => {
  it("refreshes an expired access token and persists the rotated token", async () => {
    const repository = new RefreshRepository();
    const adapter: ProviderAdapter = {
      provider: "youtube",
      describeCapabilities: () => ({ contentTypes: [], metrics: {} }),
      listAccounts: async () => [account],
      syncAccount: vi.fn(async (accessToken) => {
        expect(accessToken).toBe("fresh-access");
        return payload;
      }),
    };
    const refreshAccessToken = vi.fn(async (provider: string, credentials: ProviderCredentials) => {
      expect(provider).toBe("youtube");
      expect(credentials.refreshToken).toBe("refresh-token");
      return { accessToken: "fresh-access", refreshToken: "rotated-refresh", tokenExpiresAt: new Date("2026-08-27T02:00:00Z") };
    });

    const service = createSyncService({
      repository,
      adapters: { youtube: adapter },
      encryptionKey: key,
      refreshAccessToken,
      now: () => new Date("2026-08-27T01:00:00Z"),
    });

    await expect(service.syncAccount("account-1")).resolves.toMatchObject({ status: "completed" });

    expect(refreshAccessToken).toHaveBeenCalledOnce();
    expect(repository.updatedTokens).toBeDefined();
    expect(repository.updatedTokens!.expectedAccessTokenCiphertext).toBe(
      repository.context.accessTokenCiphertext,
    );
    expect(decryptSecret(repository.updatedTokens!.accessTokenCiphertext, key)).toBe("fresh-access");
    expect(decryptSecret(repository.updatedTokens!.refreshTokenCiphertext!, key)).toBe("rotated-refresh");
  });

  it("does not mark a reconnected account stale after a compare-and-swap miss", async () => {
    const repository = new RefreshRepository();
    repository.updateResult = false;
    const adapter: ProviderAdapter = {
      provider: "youtube",
      describeCapabilities: () => ({ contentTypes: [], metrics: {} }),
      listAccounts: async () => [account],
      syncAccount: async () => { throw new Error("old token rejected"); },
    };
    const service = createSyncService({
      repository,
      adapters: { youtube: adapter },
      encryptionKey: key,
      refreshAccessToken: async () => ({
        accessToken: "fresh-access",
        refreshToken: "rotated-refresh",
        tokenExpiresAt: new Date("2026-08-27T02:00:00Z"),
      }),
      now: () => new Date("2026-08-27T01:00:00Z"),
    });

    await expect(service.syncAccount("account-1")).resolves.toMatchObject({ status: "failed" });
    expect(repository.failedExpectedAccessTokenCiphertext).toBe(
      repository.context.accessTokenCiphertext,
    );
  });
});

describe("authentication-failure alert hook", () => {
  function serviceWith(
    refreshAccessToken: () => Promise<{ accessToken: string; tokenExpiresAt: Date | null }>,
    onAuthenticationFailure: (accountId: string) => Promise<unknown>,
    logger = { warn: vi.fn() },
  ) {
    const adapter: ProviderAdapter = {
      provider: "youtube",
      describeCapabilities: () => ({ contentTypes: [], metrics: {} }),
      listAccounts: async () => [account],
      syncAccount: async () => payload,
    };
    return createSyncService({
      repository: new RefreshRepository(),
      adapters: { youtube: adapter },
      encryptionKey: key,
      refreshAccessToken,
      now: () => new Date("2026-08-27T01:00:00Z"),
      onAuthenticationFailure,
      logger,
    });
  }

  it("fires when the token refresh is rejected as an authentication failure", async () => {
    const hook = vi.fn(async () => undefined);
    const service = serviceWith(async () => {
      throw new ProviderError("authentication", "Google token refresh was rejected", 400);
    }, hook);

    await expect(service.syncAccount("account-1")).resolves.toMatchObject({
      status: "failed",
      safeError: { category: "authentication" },
    });
    expect(hook).toHaveBeenCalledExactlyOnceWith("account-1");
  });

  it("does not fire for other failure categories or for a successful sync", async () => {
    const hook = vi.fn(async () => undefined);
    const temporary = serviceWith(async () => {
      throw new ProviderError("temporary", "Google token refresh failed");
    }, hook);
    await expect(temporary.syncAccount("account-1")).resolves.toMatchObject({ status: "failed" });

    const healthy = serviceWith(
      async () => ({ accessToken: "fresh-access", tokenExpiresAt: new Date("2026-08-27T02:00:00Z") }),
      hook,
    );
    await expect(healthy.syncAccount("account-1")).resolves.toMatchObject({ status: "completed" });
    expect(hook).not.toHaveBeenCalled();
  });

  it("keeps the sync result when the alert hook throws", async () => {
    const logger = { warn: vi.fn() };
    const service = serviceWith(
      async () => {
        throw new ProviderError("authentication", "Google token refresh was rejected", 400);
      },
      async () => {
        throw new Error("database unavailable");
      },
      logger,
    );

    await expect(service.syncAccount("account-1")).resolves.toMatchObject({ status: "failed" });
    expect(logger.warn).toHaveBeenCalledOnce();
  });
});

describe("onAccountSynced cache invalidation hook", () => {
  it("invokes onAccountSynced after completed and failed syncs, but not when already_running", async () => {
    const invalidated: string[] = [];
    const repository = new RefreshRepository();
    const adapter: ProviderAdapter = {
      provider: "youtube",
      describeCapabilities: () => ({ contentTypes: [], metrics: {} }),
      listAccounts: async () => [account],
      syncAccount: async () => payload,
    };

    const service = createSyncService({
      repository,
      adapters: { youtube: adapter },
      encryptionKey: key,
      refreshAccessToken: async () => ({
        accessToken: "fresh-access",
        tokenExpiresAt: new Date("2026-08-27T02:00:00Z"),
      }),
      now: () => new Date("2026-08-27T01:00:00Z"),
      onAccountSynced: (accountId) => invalidated.push(accountId),
    });

    await expect(service.syncAccount("account-1")).resolves.toMatchObject({ status: "completed" });
    expect(invalidated).toEqual(["account-1"]);

    // When lease is not acquired (already_running), do not invalidate unnecessarily.
    repository.withAccountLease = async () => ({ acquired: false });
    await expect(service.syncAccount("account-1")).resolves.toMatchObject({ status: "already_running" });
    expect(invalidated).toEqual(["account-1"]);

    // When sync fails (account transitions to stale), invalidate so stale status is visible immediately.
    const failingService = createSyncService({
      repository: new RefreshRepository(),
      adapters: {
        youtube: {
          ...adapter,
          syncAccount: async () => {
            throw new ProviderError("temporary", "upstream outage");
          },
        },
      },
      encryptionKey: key,
      refreshAccessToken: async () => ({
        accessToken: "fresh-access",
        tokenExpiresAt: new Date("2026-08-27T02:00:00Z"),
      }),
      now: () => new Date("2026-08-27T01:00:00Z"),
      onAccountSynced: (accountId) => invalidated.push(accountId),
    });

    await expect(failingService.syncAccount("account-1")).resolves.toMatchObject({ status: "failed" });
    expect(invalidated).toEqual(["account-1", "account-1"]);
  });
});
