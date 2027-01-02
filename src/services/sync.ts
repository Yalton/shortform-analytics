import { randomUUID } from "node:crypto";

import { toSafeError, type SafeError } from "../domain/errors.js";
import type { BackfillMode, BackfillSelection } from "../domain/setup.js";
import type {
  ProviderAccount,
  ProviderAdapter,
  ProviderCredentials,
  ProviderName,
  ProviderSyncPayload,
  RefreshedAccessToken,
} from "../providers/types.js";
import { decryptSecret, encryptSecret } from "../security/crypto.js";

export type { ProviderCredentials, RefreshedAccessToken } from "../providers/types.js";

export type SyncAccountContext = {
  accountId: string;
  connectionId: string;
  provider: ProviderName;
  account: ProviderAccount;
  accessTokenCiphertext: string;
  refreshTokenCiphertext: string | null;
  tokenExpiresAt: Date | null;
  backfillMode: BackfillMode | null;
  backfillSince: Date | null;
};

export interface SyncRepository {
  listAccountIds?(): Promise<string[]>;
  withInitialSyncLease<T>(
    operation: (repository: SyncRepository) => Promise<T>,
  ): Promise<{ acquired: true; value: T } | { acquired: false }>;
  initializePendingAccounts(selection: BackfillSelection): Promise<string[]>;
  getAccountContext(accountId: string): Promise<SyncAccountContext | null>;
  createSyncRun(input: { accountId: string; provider: string; correlationId: string }): Promise<string>;
  withAccountLease<T>(
    accountId: string,
    operation: (repository: SyncRepository) => Promise<T>,
  ): Promise<{ acquired: true; value: T } | { acquired: false }>;
  persistSuccessfulSync(
    accountId: string,
    syncRunId: string,
    payload: ProviderSyncPayload,
    capturedAt: Date,
    selection: BackfillSelection,
  ): Promise<{ itemsProcessed: number }>;
  updateConnectionTokens(input: {
    connectionId: string;
    expectedAccessTokenCiphertext: string;
    accessTokenCiphertext: string;
    refreshTokenCiphertext: string | null;
    tokenExpiresAt: Date | null;
    refreshedAt: Date;
  }): Promise<boolean>;
  finishSyncRun(
    syncRunId: string,
    result: {
      status: "completed" | "already_running" | "failed";
      finishedAt: Date;
      pagesProcessed?: number;
      itemsProcessed?: number;
      error?: SafeError;
      /**
       * Set on an otherwise-completed run whose Analytics enrichment
       * degraded. Recorded as error_category "analytics_degraded" without
       * changing the run's status.
       */
      degraded?: { message: string };
    },
  ): Promise<void>;
  markAccountStale(accountId: string, error: SafeError): Promise<void>;
  markAccountStaleAndFinishSyncRun(
    accountId: string,
    syncRunId: string,
    error: SafeError,
    finishedAt: Date,
    connectionId: string,
    expectedAccessTokenCiphertext: string,
  ): Promise<void>;
}

export type SyncResult = {
  status: "completed" | "already_running" | "failed";
  syncRunId: string;
  pagesProcessed: number | null;
  itemsProcessed: number | null;
  safeError?: SafeError;
};

export type InitialSyncAccountResult = {
  accountId: string;
  provider: string;
  displayName: string;
  status: SyncResult["status"];
  syncRunId: string | null;
  pagesProcessed: number | null;
  itemsProcessed: number | null;
  errorMessage: string | null;
};

/**
 * A run still "running" after this long, with nobody holding the account's
 * sync lock, belongs to a process that died. The age covers the moment between
 * a run's creation and its lock; a long sync is protected by the lock itself.
 */
export const INTERRUPTED_SYNC_RUN_AGE_MS = 15 * 60_000;

export interface InterruptedRunStore {
  listAccountIdsWithRunningSyncRuns(startedBefore: Date): Promise<string[]>;
  withAccountLease<T>(
    accountId: string,
    operation: (store: {
      failRunningSyncRuns(accountId: string, startedBefore: Date, finishedAt: Date): Promise<number>;
    }) => Promise<T>,
  ): Promise<{ acquired: true; value: T } | { acquired: false }>;
}

/** Fails the sync runs a dead process left behind. Returns how many. */
export async function failInterruptedSyncRuns(
  store: InterruptedRunStore,
  now: () => Date = () => new Date(),
): Promise<number> {
  const finishedAt = now();
  const startedBefore = new Date(finishedAt.getTime() - INTERRUPTED_SYNC_RUN_AGE_MS);
  let failed = 0;
  for (const accountId of await store.listAccountIdsWithRunningSyncRuns(startedBefore)) {
    const lease = await store.withAccountLease(accountId, (leased) =>
      leased.failRunningSyncRuns(accountId, startedBefore, finishedAt),
    );
    if (lease.acquired) failed += lease.value;
  }
  return failed;
}

export class InitialSyncInProgressError extends Error {
  constructor() {
    super("An initial sync is already in progress.");
    this.name = "InitialSyncInProgressError";
  }
}

export async function syncAccountWith(input: {
  accountId: string;
  repository: SyncRepository;
  adapter: ProviderAdapter;
  accessToken: string | (() => Promise<string>);
  expectedAccessTokenCiphertext?: () => string;
  now?: () => Date;
}): Promise<SyncResult> {
  const now = input.now ?? (() => new Date());
  const context = await input.repository.getAccountContext(input.accountId);
  if (!context) {
    throw new Error("Analytics account was not found");
  }
  if (context.backfillMode === null) {
    throw new Error("Analytics account backfill policy is not initialized");
  }
  const selection: BackfillSelection = {
    mode: context.backfillMode,
    since: context.backfillSince,
  };

  const correlationId = randomUUID();
  const syncRunId = await input.repository.createSyncRun({
    accountId: input.accountId,
    provider: context.provider,
    correlationId,
  });
  try {
    const lease = await input.repository.withAccountLease(input.accountId, async (transactionRepository) => {
      const accessToken =
        typeof input.accessToken === "function" ? await input.accessToken() : input.accessToken;
      const payload = await input.adapter.syncAccount(accessToken, context.account);
      const capturedAt = now();
      const persisted = await transactionRepository.persistSuccessfulSync(
        input.accountId,
        syncRunId,
        payload,
        capturedAt,
        selection,
      );
      await transactionRepository.finishSyncRun(syncRunId, {
        status: "completed",
        finishedAt: now(),
        pagesProcessed: payload.pagesProcessed,
        itemsProcessed: persisted.itemsProcessed,
        ...(payload.analyticsDegraded
          ? {
              degraded: {
                message: "YouTube Analytics enrichment failed; Data API counters still imported.",
              },
            }
          : {}),
      });
      return { payload, persisted };
    });
    if (!lease.acquired) {
      await input.repository.finishSyncRun(syncRunId, {
        status: "already_running",
        finishedAt: now(),
      });
      return { status: "already_running", syncRunId, pagesProcessed: null, itemsProcessed: null };
    }
    return {
      status: "completed",
      syncRunId,
      pagesProcessed: lease.value.payload.pagesProcessed,
      itemsProcessed: lease.value.persisted.itemsProcessed,
    };
  } catch (error) {
    const safeError = toSafeError(error, correlationId);
    await input.repository.markAccountStaleAndFinishSyncRun(
      input.accountId,
      syncRunId,
      safeError,
      now(),
      context.connectionId,
      input.expectedAccessTokenCiphertext?.() ?? context.accessTokenCiphertext,
    );
    return { status: "failed", syncRunId, pagesProcessed: null, itemsProcessed: null, safeError };
  }
}

export function createSyncService(input: {
  repository: SyncRepository;
  adapters: Partial<Record<ProviderName, ProviderAdapter>>;
  encryptionKey: Buffer;
  refreshAccessToken: (
    provider: ProviderName,
    credentials: ProviderCredentials,
  ) => Promise<RefreshedAccessToken>;
  now?: () => Date;
  refreshSkewMs?: number;
  /**
   * Called after a sync fails with an authentication error. Errors it throws
   * are logged and swallowed: alerting must never change a sync result.
   */
  onAuthenticationFailure?: (accountId: string) => Promise<unknown>;
  /**
   * Called whenever a sync mutates an account's stored snapshots or status
   * (completed or failed) so derived caches can be invalidated immediately.
   */
  onAccountSynced?: (accountId: string) => void;
  logger?: { warn: (message: string) => void };
}): {
  syncAccount: (accountId: string) => Promise<SyncResult>;
  syncAllAccounts: () => Promise<void>;
  initialSync: (selection: BackfillSelection) => Promise<InitialSyncAccountResult[]>;
} {
  const now = input.now ?? (() => new Date());
  const refreshSkewMs = input.refreshSkewMs ?? 60_000;
  const logger = input.logger ?? { warn: (message: string) => console.warn(message) };

  const syncAccount = async (
    accountId: string,
    repository: SyncRepository = input.repository,
  ): Promise<SyncResult> => {
    const result = await syncAccountOnce(accountId, repository);
    if (result.status !== "already_running") {
      input.onAccountSynced?.(accountId);
    }
    if (
      result.status === "failed" &&
      result.safeError?.category === "authentication" &&
      input.onAuthenticationFailure
    ) {
      try {
        await input.onAuthenticationFailure(accountId);
      } catch (error) {
        logger.warn(
          `authentication-failure alert for account ${accountId} failed: ${
            error instanceof Error ? error.name : "unknown error"
          }`,
        );
      }
    }
    return result;
  };

  const syncAccountOnce = async (
    accountId: string,
    repository: SyncRepository = input.repository,
  ): Promise<SyncResult> => {
    const context = await repository.getAccountContext(accountId);
    if (!context) throw new Error("Analytics account was not found");
    if (context.backfillMode === null) {
      throw new Error("Analytics account backfill policy is not initialized");
    }
    const adapter = input.adapters[context.provider];
    if (!adapter) {
      const correlationId = randomUUID();
      const syncRunId = await repository.createSyncRun({
        accountId,
        provider: context.provider,
        correlationId,
      });
      const safeError: SafeError = {
        correlationId,
        category: "application",
        message: `No ${context.provider} connector is configured on this instance.`,
      };
      await repository.markAccountStaleAndFinishSyncRun(
        accountId,
        syncRunId,
        safeError,
        now(),
        context.connectionId,
        context.accessTokenCiphertext,
      );
      return { status: "failed", syncRunId, pagesProcessed: null, itemsProcessed: null, safeError };
    }
    let expectedAccessTokenCiphertext = context.accessTokenCiphertext;
    return syncAccountWith({
      accountId,
      repository,
      adapter,
      accessToken: async () => {
        const resolved = await resolveAccessToken({
          context,
          repository,
          encryptionKey: input.encryptionKey,
          refreshAccessToken: (credentials: ProviderCredentials) =>
            input.refreshAccessToken(context.provider, credentials),
          now,
          refreshSkewMs,
        });
        expectedAccessTokenCiphertext = resolved.accessTokenCiphertext;
        return resolved.accessToken;
      },
      expectedAccessTokenCiphertext: () => expectedAccessTokenCiphertext,
      now,
    });
  };

  return {
    syncAccount,
    initialSync: async (selection) => {
      const lease = await input.repository.withInitialSyncLease(async (repository) => {
        const accountIds = await repository.initializePendingAccounts(selection);
        const results: InitialSyncAccountResult[] = [];
        for (const accountId of accountIds) {
          let context: SyncAccountContext | null = null;
          try {
            context = await repository.getAccountContext(accountId);
            if (!context) {
              await repository.markAccountStale(accountId, {
                correlationId: randomUUID(),
                category: "application",
                message: "Analytics account was not found",
              }).catch(() => {
                // Best effort: the account may have been deleted while the
                // initial-sync claim was being processed.
              });
              results.push({
                accountId,
                provider: "unknown",
                displayName: "Unknown account",
                status: "failed",
                syncRunId: null,
                pagesProcessed: null,
                itemsProcessed: null,
                errorMessage: "Analytics account was not found",
              });
              continue;
            }
            const result = await syncAccount(accountId, repository);
            results.push({
              accountId,
              provider: context.provider,
              displayName: context.account.displayName,
              status: result.status,
              syncRunId: result.syncRunId,
              pagesProcessed: result.pagesProcessed,
              itemsProcessed: result.itemsProcessed,
              errorMessage: result.safeError?.message ?? null,
            });
          } catch (error) {
            const safeError = toSafeError(error, randomUUID());
            await repository.markAccountStale(accountId, safeError).catch(() => {
              // Best effort: the safe generic result below still preserves
              // continuation if the account cannot be updated.
            });
            input.onAccountSynced?.(accountId);
            results.push({
              accountId,
              provider: context?.provider ?? "unknown",
              displayName: context?.account.displayName ?? "Unknown account",
              status: "failed",
              syncRunId: null,
              pagesProcessed: null,
              itemsProcessed: null,
              errorMessage: "Analytics account could not be synchronized",
            });
          }
        }
        return results;
      });
      if (!lease.acquired) throw new InitialSyncInProgressError();
      return lease.value;
    },
    syncAllAccounts: async () => {
      if (!input.repository.listAccountIds) return;
      for (const accountId of await input.repository.listAccountIds()) {
        try {
          await syncAccount(accountId);
        } catch (error) {
          // A single account must never abort the sweep: record the failure
          // against that account so it is visible on the dashboard, and move
          // on to the remaining accounts.
          const safeError = toSafeError(error, randomUUID());
          await input.repository.markAccountStale(accountId, safeError).catch(() => {
            // Best effort: if the account itself cannot be found or updated
            // (e.g. it was deleted mid-sweep), there is nothing further to
            // persist for it.
          });
          input.onAccountSynced?.(accountId);
        }
      }
    },
  };
}

async function resolveAccessToken(input: {
  context: SyncAccountContext;
  repository: SyncRepository;
  encryptionKey: Buffer;
  refreshAccessToken: (credentials: ProviderCredentials) => Promise<RefreshedAccessToken>;
  now: () => Date;
  refreshSkewMs: number;
}): Promise<{ accessToken: string; accessTokenCiphertext: string }> {
  const shouldRefresh =
    input.context.tokenExpiresAt !== null &&
    input.context.tokenExpiresAt.getTime() <= input.now().getTime() + input.refreshSkewMs;
  if (!shouldRefresh) {
    return {
      accessToken: decryptSecret(input.context.accessTokenCiphertext, input.encryptionKey),
      accessTokenCiphertext: input.context.accessTokenCiphertext,
    };
  }

  const refreshed = await input.refreshAccessToken({
    accessToken: decryptSecret(input.context.accessTokenCiphertext, input.encryptionKey),
    refreshToken: input.context.refreshTokenCiphertext
      ? decryptSecret(input.context.refreshTokenCiphertext, input.encryptionKey)
      : null,
  });
  const refreshTokenCiphertext =
    refreshed.refreshToken === undefined
      ? input.context.refreshTokenCiphertext
      : refreshed.refreshToken === null
        ? null
        : encryptSecret(refreshed.refreshToken, input.encryptionKey);
  const accessTokenCiphertext = encryptSecret(refreshed.accessToken, input.encryptionKey);
  const updated = await input.repository.updateConnectionTokens({
    connectionId: input.context.connectionId,
    expectedAccessTokenCiphertext: input.context.accessTokenCiphertext,
    accessTokenCiphertext,
    refreshTokenCiphertext,
    tokenExpiresAt: refreshed.tokenExpiresAt,
    refreshedAt: input.now(),
  });
  return {
    accessToken: refreshed.accessToken,
    accessTokenCiphertext: updated ? accessTokenCiphertext : input.context.accessTokenCiphertext,
  };
}
