import { describe, expect, it, vi } from "vitest";

import type { AccountAnalyticsResponse } from "../../src/services/account-analytics.js";
import { AccountAnalyticsCache } from "../../src/services/account-analytics-cache.js";

function analyticsFixture(accountId: string, shortFormCount = 1): AccountAnalyticsResponse {
  return {
    account: {
      id: accountId,
      provider: "youtube",
      displayName: `Account ${accountId}`,
      followerCount: 100,
      status: "healthy",
      lastSuccessfulSync: "2026-08-30T00:00:00.000Z",
      lastAttemptedSync: "2026-08-30T00:00:00.000Z",
      errorCategory: null,
      errorMessage: null,
      analyticsDegraded: false,
    },
    range: { from: null, to: null },
    capabilities: { contentTypes: ["short"], metrics: {} },
    audience: null,
    summary: { shortFormCount, rates: {} },
    engagementTimeline: {
      points: [],
      observationWindow: { from: null, to: null },
      sampleSize: 0,
      state: "suppressed",
    },
    topContent: [],
  };
}

describe("AccountAnalyticsCache", () => {
  it("serves cached entries for matching account and date range until TTL expires", async () => {
    let clock = 1_000;
    const cache = new AccountAnalyticsCache({ ttlMs: 300_000, now: () => clock });
    const loader = vi.fn(async () => analyticsFixture("acc-1", 5));

    const first = await cache.getOrLoad("acc-1", { from: null, to: null }, loader);
    const second = await cache.getOrLoad("acc-1", { from: null, to: null }, loader);
    expect(first?.summary.shortFormCount).toBe(5);
    expect(second).toBe(first);
    expect(loader).toHaveBeenCalledTimes(1);

    // Different date range caches separately.
    const rangeLoader = vi.fn(async () => analyticsFixture("acc-1", 2));
    const ranged = await cache.getOrLoad("acc-1", { from: "2026-08-01", to: "2026-08-31" }, rangeLoader);
    expect(ranged?.summary.shortFormCount).toBe(2);
    expect(rangeLoader).toHaveBeenCalledTimes(1);

    // Advance past TTL -> misses and reloads.
    clock += 300_000;
    const reloadedLoader = vi.fn(async () => analyticsFixture("acc-1", 9));
    const reloaded = await cache.getOrLoad("acc-1", { from: null, to: null }, reloadedLoader);
    expect(reloaded?.summary.shortFormCount).toBe(9);
    expect(reloadedLoader).toHaveBeenCalledTimes(1);
  });

  it("invalidates all date ranges for one account without disturbing other accounts", async () => {
    const cache = new AccountAnalyticsCache({ ttlMs: 300_000 });
    await cache.getOrLoad("acc-1", { from: null, to: null }, async () => analyticsFixture("acc-1", 1));
    await cache.getOrLoad("acc-1", { from: "2026-08-01", to: "2026-08-31" }, async () => analyticsFixture("acc-1", 2));
    await cache.getOrLoad("acc-2", { from: null, to: null }, async () => analyticsFixture("acc-2", 7));

    cache.invalidateAccount("acc-1");

    expect(cache.get("acc-1", { from: null, to: null })).toBeUndefined();
    expect(cache.get("acc-1", { from: "2026-08-01", to: "2026-08-31" })).toBeUndefined();
    expect(cache.get("acc-2", { from: null, to: null })?.summary.shortFormCount).toBe(7);
  });

  it("enforces bounded LRU capacity", () => {
    const cache = new AccountAnalyticsCache({ ttlMs: 300_000, maxEntries: 2 });
    cache.set("acc-1", { from: null, to: null }, analyticsFixture("acc-1", 1));
    cache.set("acc-2", { from: null, to: null }, analyticsFixture("acc-2", 2));

    // Touch acc-1 so acc-2 becomes the least recently used.
    expect(cache.get("acc-1", { from: null, to: null })?.summary.shortFormCount).toBe(1);

    cache.set("acc-3", { from: null, to: null }, analyticsFixture("acc-3", 3));

    expect(cache.size).toBe(2);
    expect(cache.get("acc-1", { from: null, to: null })?.summary.shortFormCount).toBe(1);
    expect(cache.get("acc-2", { from: null, to: null })).toBeUndefined();
    expect(cache.get("acc-3", { from: null, to: null })?.summary.shortFormCount).toBe(3);
  });

  it("coalesces concurrent loads and prevents pre-invalidation in-flight loads from poisoning the cache", async () => {
    const cache = new AccountAnalyticsCache({ ttlMs: 300_000 });
    let resolveLoad: ((value: AccountAnalyticsResponse) => void) | null = null;
    const loader = vi.fn(
      () => new Promise<AccountAnalyticsResponse>((resolve) => {
        resolveLoad = resolve;
      }),
    );

    const p1 = cache.getOrLoad("acc-1", { from: null, to: null }, loader);
    const p2 = cache.getOrLoad("acc-1", { from: null, to: null }, loader);
    expect(loader).toHaveBeenCalledTimes(1);

    // Sync invalidates while the older read is still running.
    cache.invalidateAccount("acc-1");
    resolveLoad!(analyticsFixture("acc-1", 1));

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1?.summary.shortFormCount).toBe(1);
    expect(r2).toBe(r1);
    // Stale in-flight result must NOT have populated the cache after invalidation.
    expect(cache.get("acc-1", { from: null, to: null })).toBeUndefined();
  });

  it("does not cache null responses or rejected loads", async () => {
    const cache = new AccountAnalyticsCache({ ttlMs: 300_000 });
    const missing = await cache.getOrLoad("missing", { from: null, to: null }, async () => null);
    expect(missing).toBeNull();
    expect(cache.size).toBe(0);

    await expect(
      cache.getOrLoad("err-acc", { from: null, to: null }, async () => {
        throw new Error("db down");
      }),
    ).rejects.toThrow("db down");
    expect(cache.size).toBe(0);
  });
});
