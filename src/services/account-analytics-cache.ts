import type { AccountAnalyticsRangeEcho, AccountAnalyticsResponse } from "./account-analytics.js";

export const DEFAULT_ACCOUNT_ANALYTICS_CACHE_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_ACCOUNT_ANALYTICS_CACHE_MAX_ENTRIES = 128;

type CacheEntry = {
  accountId: string;
  value: AccountAnalyticsResponse;
  expiresAt: number;
};

type InFlightEntry = {
  accountId: string;
  promise: Promise<AccountAnalyticsResponse | null>;
};

export type AccountAnalyticsCacheOptions = {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
};

function cacheKey(accountId: string, range: AccountAnalyticsRangeEcho): string {
  return `${accountId}|${range.from ?? ""}|${range.to ?? ""}`;
}

/**
 * Bounded, TTL-based LRU cache for Account Analytics responses keyed by
 * `(accountId, from, to)`. Deduplicates concurrent in-flight loads and uses a
 * per-account generation counter so invalidations (e.g. after a sync finishes)
 * can never be overwritten by an older in-flight query.
 */
export class AccountAnalyticsCache {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, InFlightEntry>();
  private readonly accountGenerations = new Map<string, number>();
  private globalGeneration = 0;

  constructor(options: AccountAnalyticsCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_ACCOUNT_ANALYTICS_CACHE_TTL_MS;
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_ACCOUNT_ANALYTICS_CACHE_MAX_ENTRIES);
    this.now = options.now ?? (() => Date.now());
  }

  get size(): number {
    return this.entries.size;
  }

  get(accountId: string, range: AccountAnalyticsRangeEcho): AccountAnalyticsResponse | undefined {
    const key = cacheKey(accountId, range);
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (this.now() >= entry.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }
    // Refresh LRU order.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(accountId: string, range: AccountAnalyticsRangeEcho, value: AccountAnalyticsResponse): void {
    if (this.ttlMs <= 0) return;
    const key = cacheKey(accountId, range);
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      this.evictOne();
    }
    this.entries.set(key, {
      accountId,
      value,
      expiresAt: this.now() + this.ttlMs,
    });
  }

  async getOrLoad(
    accountId: string,
    range: AccountAnalyticsRangeEcho,
    loader: () => Promise<AccountAnalyticsResponse | null>,
  ): Promise<AccountAnalyticsResponse | null> {
    const cached = this.get(accountId, range);
    if (cached !== undefined) return cached;

    const key = cacheKey(accountId, range);
    const existing = this.inFlight.get(key);
    if (existing) return existing.promise;

    const startGlobalGen = this.globalGeneration;
    const startAccountGen = this.accountGenerations.get(accountId) ?? 0;

    const promise = loader().then((result) => {
      if (
        result !== null &&
        this.globalGeneration === startGlobalGen &&
        (this.accountGenerations.get(accountId) ?? 0) === startAccountGen
      ) {
        this.set(accountId, range, result);
      }
      return result;
    });

    const inFlightEntry: InFlightEntry = { accountId, promise };
    this.inFlight.set(key, inFlightEntry);

    try {
      return await promise;
    } finally {
      if (this.inFlight.get(key) === inFlightEntry) {
        this.inFlight.delete(key);
      }
    }
  }

  invalidateAccount(accountId: string): void {
    this.accountGenerations.set(accountId, (this.accountGenerations.get(accountId) ?? 0) + 1);
    for (const [key, entry] of this.entries) {
      if (entry.accountId === accountId) this.entries.delete(key);
    }
    for (const [key, entry] of this.inFlight) {
      if (entry.accountId === accountId) this.inFlight.delete(key);
    }
  }

  clear(): void {
    this.globalGeneration += 1;
    this.entries.clear();
    this.inFlight.clear();
    this.accountGenerations.clear();
  }

  private evictOne(): void {
    const currentTime = this.now();
    for (const [key, entry] of this.entries) {
      if (currentTime >= entry.expiresAt) {
        this.entries.delete(key);
        return;
      }
    }
    const oldestKey = this.entries.keys().next().value;
    if (oldestKey !== undefined) {
      this.entries.delete(oldestKey);
    }
  }
}
