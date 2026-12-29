import { describe, expect, it } from "vitest";

import { METRIC_CATALOG } from "../../src/domain/metric-catalog.js";
import { buildOverview, mean, median, OVERVIEW_HISTORY_BATCH_LIMIT, RATE_KEYS } from "../../src/services/overview.js";
import type { OverviewAudienceHistoryPoint } from "../../src/services/overview.js";
import type { SafeContentItem } from "../../src/services/leaderboard.js";

function item(overrides: Partial<SafeContentItem> & { id: string; provider: string }): SafeContentItem {
  return {
    accountId: "acc-1",
    title: "Test",
    contentType: "short",
    classificationStatus: "short",
    permalink: null,
    thumbnailUrl: null,
    publishedAt: "2026-08-20T00:00:00.000Z",
    metrics: { views: 100, likes: 5, comments: 1, shares: 0 },
    availability: { views: true, likes: true, comments: true, shares: true },
    derived: {
      engagementRate: 0.06,
      engagementRateInputs: ["likes", "comments", "shares"],
      engagementRateDenominator: "views",
      viewsPerDay: 50,
      likesPerThousandViews: 50,
      percentileRank: 100,
      growthSincePrevious: null,
    },
    status: "healthy",
    lastSyncedAt: "2026-08-29T00:00:00.000Z",
    ...overrides,
  } as SafeContentItem;
}

const account = {
  id: "acc-1",
  provider: "youtube",
  displayName: "YouTube Account",
  followerCount: 0,
  status: "healthy",
  lastSuccessfulSync: "2026-08-29T00:00:00.000Z",
  analyticsDegraded: false,
};

const audienceHistory: OverviewAudienceHistoryPoint[] = [];

const now = new Date("2026-08-29T00:00:00.000Z");
const currentCapturedAt = "2026-08-29T00:00:00.000Z";

describe("median and mean", () => {
  it("takes the middle value of an odd-length set", () => {
    expect(median([1, 5, 100])).toBe(5);
  });

  it("averages the two middle values of an even-length set", () => {
    expect(median([1, 3, 5, 100])).toBe(4);
  });

  it("ignores unavailable values instead of counting them as zero", () => {
    expect(median([null, 10, null, 20])).toBe(15);
    expect(mean([null, 10, 20])).toBe(15);
  });

  it("counts a reported zero as a real value", () => {
    expect(median([0, 0, 6])).toBe(0);
    expect(mean([0, 0, 6])).toBe(2);
  });

  it("returns null when every value is unavailable", () => {
    expect(median([null, null])).toBeNull();
    expect(mean([null, null])).toBeNull();
  });

  it("returns null for an empty set", () => {
    expect(median([])).toBeNull();
    expect(mean([])).toBeNull();
  });
});

describe("overview aggregation", () => {
  it("includes long videos in dashboard inventory and top content", () => {
    const overview = buildOverview({
      items: [
        item({ id: "short", provider: "youtube", metrics: { views: 100 } }),
        item({
          id: "long", provider: "youtube", contentType: "youtube_video",
          classificationStatus: "not_short", metrics: { views: 1200, watchTimeMinutes: 600 },
        }),
      ],
      accounts: [account],
      history: [],
      audienceHistory,
      currentCapturedAt,
      now,
    });

    expect(overview.summary).toMatchObject({ shortFormCount: 1, longFormCount: 1 });
    expect(overview.platforms[0]).toMatchObject({ shortFormCount: 1, longFormCount: 1 });
    expect(overview.topContent[0]?.id).toBe("short");
  });

  it("reports the median rate, not the mean, as the headline", () => {
    const overview = buildOverview({
      items: [
        item({ id: "a", provider: "youtube", derived: { ...item({ id: "x", provider: "youtube" }).derived, viewsPerDay: 10 } }),
        item({ id: "b", provider: "youtube", derived: { ...item({ id: "x", provider: "youtube" }).derived, viewsPerDay: 20 } }),
        item({ id: "c", provider: "youtube", derived: { ...item({ id: "x", provider: "youtube" }).derived, viewsPerDay: 3000 } }),
      ],
      accounts: [account],
      history: [],
      audienceHistory,
      currentCapturedAt,
      now,
    });

    const platform = overview.platforms[0]!;
    expect(platform.rates.viewsPerDay?.median).toBe(20);
    expect(platform.rates.viewsPerDay?.mean).toBeCloseTo(1010, 5);
  });

  it("never sums a count across platforms", () => {
    const overview = buildOverview({
      items: [
        item({ id: "a", provider: "youtube" }),
        item({ id: "b", provider: "tiktok", accountId: "acc-2" }),
      ],
      accounts: [account, { ...account, id: "acc-2", provider: "tiktok" }],
      history: [],
      audienceHistory,
      currentCapturedAt,
      now,
    });

    expect(overview.platforms).toHaveLength(2);
    expect(overview.platforms.map((platform) => platform.provider).sort()).toEqual([
      "tiktok",
      "youtube",
    ]);
    for (const platform of overview.platforms) {
      expect(platform.counts.views).toBe(100);
    }
    expect(overview).not.toHaveProperty("totals");
  });

  it("counts saves and reach when a provider reports them", () => {
    const overview = buildOverview({
      items: [
        item({
          id: "a",
          provider: "instagram",
          metrics: { views: 100, likes: 5, comments: 1, shares: 0, saves: 7, reach: 300 },
          availability: {
            views: true,
            likes: true,
            comments: true,
            shares: true,
            saves: true,
            reach: true,
          },
        }),
      ],
      accounts: [{ ...account, provider: "instagram" }],
      history: [],
      audienceHistory,
      currentCapturedAt,
      now,
    });

    const platform = overview.platforms[0]!;
    expect(platform.counts.saves).toBe(7);
    expect(platform.counts.reach).toBe(300);
  });

  it("reports saves and reach counts as null, not zero, when no provider supplies them", () => {
    const overview = buildOverview({
      items: [item({ id: "a", provider: "youtube" })],
      accounts: [account],
      history: [],
      audienceHistory,
      currentCapturedAt,
      now,
    });

    const platform = overview.platforms[0]!;
    expect(platform.counts.saves).toBeNull();
    expect(platform.counts.reach).toBeNull();
  });

  it("includes every catalog count metric in the platform counts", () => {
    const overview = buildOverview({
      items: [item({ id: "a", provider: "youtube" })],
      accounts: [account],
      history: [],
      audienceHistory,
      currentCapturedAt,
      now,
    });
    const expectedKeys = Object.values(METRIC_CATALOG)
      .filter((definition) => definition.overviewCount)
      .map((definition) => definition.id);

    expect(Object.keys(overview.platforms[0]!.counts)).toEqual(expectedKeys);
  });

  it("retains watch time in the platform count summary", () => {
    const overview = buildOverview({
      items: [
        item({
          id: "a",
          provider: "youtube",
          metrics: { ...item({ id: "base", provider: "youtube" }).metrics, watchTimeMinutes: 12 },
        }),
      ],
      accounts: [account],
      history: [],
      audienceHistory,
      currentCapturedAt,
      now,
    });

    expect(overview.platforms[0]!.counts.watchTimeMinutes).toBe(12);
  });

  it("reports insufficient history when no prior observation exists", () => {
    const overview = buildOverview({
      items: [item({ id: "a", provider: "youtube" })],
      accounts: [account],
      history: [],
      audienceHistory,
      currentCapturedAt,
      now,
    });

    const trend = overview.platforms[0]!.rates.engagementRate!;
    expect(trend.sincePrevious.value).toBeNull();
    expect(trend.sincePrevious.reason).toBe("insufficient_history");
    expect(trend.sevenDay.value).toBeNull();
    expect(trend.sevenDay.reason).toBe("insufficient_history");
  });

  it("computes a delta against the most recent prior observation", () => {
    const overview = buildOverview({
      items: [item({ id: "a", provider: "youtube" })],
      accounts: [account],
      history: [
        { provider: "youtube", capturedAt: "2026-08-28T18:00:00.000Z", rate: "engagementRate", value: 0.04 },
      ],
      audienceHistory,
      currentCapturedAt,
      now,
    });

    const trend = overview.platforms[0]!.rates.engagementRate!;
    expect(trend.sincePrevious.value).toBeCloseTo(0.02, 10);
    expect(trend.sincePrevious.reason).toBeNull();
  });

  it("reports insufficient history for the seven-day window when history is younger than seven days", () => {
    const overview = buildOverview({
      items: [item({ id: "a", provider: "youtube" })],
      accounts: [account],
      history: [
        { provider: "youtube", capturedAt: "2026-08-28T18:00:00.000Z", rate: "engagementRate", value: 0.04 },
      ],
      audienceHistory,
      currentCapturedAt,
      now,
    });

    expect(overview.platforms[0]!.rates.engagementRate!.sevenDay.reason).toBe(
      "insufficient_history",
    );
  });

  it("computes the seven-day delta once an observation older than seven days exists", () => {
    const overview = buildOverview({
      items: [item({ id: "a", provider: "youtube" })],
      accounts: [account],
      history: [
        { provider: "youtube", capturedAt: "2026-08-20T00:00:00.000Z", rate: "engagementRate", value: 0.01 },
        { provider: "youtube", capturedAt: "2026-08-28T18:00:00.000Z", rate: "engagementRate", value: 0.04 },
      ],
      audienceHistory,
      currentCapturedAt,
      now,
    });

    const trend = overview.platforms[0]!.rates.engagementRate!;
    expect(trend.sevenDay.value).toBeCloseTo(0.05, 10);
    expect(trend.sevenDay.reason).toBeNull();
  });

  it("suppresses trend deltas for a stale account even when history exists", () => {
    const overview = buildOverview({
      items: [item({ id: "a", provider: "youtube" })],
      accounts: [{ ...account, status: "stale" }],
      history: [
        { provider: "youtube", capturedAt: "2026-08-20T00:00:00.000Z", rate: "engagementRate", value: 0.01 },
        { provider: "youtube", capturedAt: "2026-08-28T18:00:00.000Z", rate: "engagementRate", value: 0.04 },
      ],
      audienceHistory,
      currentCapturedAt,
      now,
    });

    const trend = overview.platforms[0]!.rates.engagementRate!;
    expect(trend.sincePrevious.value).toBeNull();
    expect(trend.sincePrevious.reason).toBe("stale_account");
    expect(trend.sevenDay.reason).toBe("stale_account");
  });

  it("still reports the last good rates for a stale account", () => {
    const overview = buildOverview({
      items: [item({ id: "a", provider: "youtube" })],
      accounts: [{ ...account, status: "stale" }],
      history: [],
      audienceHistory,
      currentCapturedAt,
      now,
    });

    expect(overview.platforms[0]!.rates.engagementRate!.median).toBeCloseTo(0.06, 10);
  });

  it("returns a null rate rather than zero when every input is unavailable", () => {
    const bare = item({ id: "a", provider: "youtube" });
    const overview = buildOverview({
      items: [
        {
          ...bare,
          metrics: { views: null, likes: null, comments: null, shares: null },
          availability: { views: false, likes: false, comments: false, shares: false },
          derived: { ...bare.derived, engagementRate: null, viewsPerDay: null, likesPerThousandViews: null },
        },
      ],
      accounts: [account],
      history: [],
      audienceHistory,
      currentCapturedAt,
      now,
    });

    const platform = overview.platforms[0]!;
    expect(platform.rates.engagementRate!.median).toBeNull();
    expect(platform.counts.views).toBeNull();
  });

  it("counts only short-form items in the short-form count", () => {
    const overview = buildOverview({
      items: [
        item({ id: "a", provider: "youtube" }),
        item({ id: "b", provider: "youtube", classificationStatus: "not_short" }),
      ],
      accounts: [account],
      history: [],
      audienceHistory,
      currentCapturedAt,
      now,
    });

    expect(overview.platforms[0]!.shortFormCount).toBe(1);
  });

  it("carries the analytics degraded flag through to the platform", () => {
    const overview = buildOverview({
      items: [item({ id: "a", provider: "youtube" })],
      accounts: [{ ...account, analyticsDegraded: true }],
      history: [],
      audienceHistory,
      currentCapturedAt,
      now,
    });

    expect(overview.platforms[0]!.analyticsDegraded).toBe(true);
  });

  it("returns chronological chart history capped to the newest batches", () => {
    const history = Array.from({ length: OVERVIEW_HISTORY_BATCH_LIMIT + 2 }, (_, index) => {
      const capturedAt = new Date(Date.UTC(2026, 0, index + 1)).toISOString();
      return RATE_KEYS.map((rate, rateIndex) => ({
        provider: "youtube" as const,
        capturedAt,
        rate,
        value: index * 10 + rateIndex,
      }));
    }).flat();

    const overview = buildOverview({
      items: [item({ id: "a", provider: "youtube" })],
      accounts: [account],
      history,
      audienceHistory,
      currentCapturedAt,
      now,
    });

    const chartHistory = overview.platforms[0]!.history;
    expect(chartHistory).toHaveLength(OVERVIEW_HISTORY_BATCH_LIMIT * RATE_KEYS.length);
    expect(chartHistory?.[0]?.capturedAt).toBe("2026-01-03T00:00:00.000Z");
    expect(chartHistory?.at(-1)?.capturedAt).toBe("2026-02-01T00:00:00.000Z");
    expect(chartHistory?.map((point) => point.capturedAt)).toEqual(
      expect.arrayContaining(["2026-01-03T00:00:00.000Z", "2026-02-01T00:00:00.000Z"]),
    );
  });
});

describe("sincePrevious batch boundary", () => {
  // Regression test for the bug where sincePrevious compared the latest
  // snapshot batch against itself: listAccountRateHistory has no batch
  // exclusion filter, so its newest row is always the same batch that
  // produced `current`. Without an explicit, strictly-older boundary the
  // delta collapses to `current - current`, which is exactly 0 every time.
  it("computes the delta against the strictly older entry, not the batch that produced current", () => {
    const overview = buildOverview({
      items: [item({ id: "a", provider: "youtube" })],
      accounts: [account],
      history: [
        // Same batch as `current` (same timestamp) — must be excluded.
        { provider: "youtube", capturedAt: currentCapturedAt, rate: "engagementRate", value: 0.06 },
        // A genuinely older observation — this is the one the delta must use.
        { provider: "youtube", capturedAt: "2026-08-20T00:00:00.000Z", rate: "engagementRate", value: 0.04 },
      ],
      audienceHistory,
      currentCapturedAt,
      now,
    });

    const trend = overview.platforms[0]!.rates.engagementRate!;
    expect(trend.sincePrevious.value).toBeCloseTo(0.02, 10);
    expect(trend.sincePrevious.reason).toBeNull();
  });

  it("reports insufficient_history when the only history entry is the current batch itself", () => {
    const overview = buildOverview({
      items: [item({ id: "a", provider: "youtube" })],
      accounts: [account],
      history: [
        { provider: "youtube", capturedAt: currentCapturedAt, rate: "engagementRate", value: 0.06 },
      ],
      audienceHistory,
      currentCapturedAt,
      now,
    });

    const trend = overview.platforms[0]!.rates.engagementRate!;
    expect(trend.sincePrevious.value).toBeNull();
    expect(trend.sincePrevious.reason).toBe("insufficient_history");
  });

  it("reports a genuine zero delta between two distinct batches with equal values", () => {
    const overview = buildOverview({
      items: [item({ id: "a", provider: "youtube" })],
      accounts: [account],
      history: [
        { provider: "youtube", capturedAt: "2026-08-20T00:00:00.000Z", rate: "engagementRate", value: 0.06 },
      ],
      audienceHistory,
      currentCapturedAt,
      now,
    });

    const trend = overview.platforms[0]!.rates.engagementRate!;
    expect(trend.sincePrevious.value).toBe(0);
    expect(trend.sincePrevious.reason).toBeNull();
  });

  it("reports insufficient_history when currentCapturedAt is null, even with older history present", () => {
    const overview = buildOverview({
      items: [item({ id: "a", provider: "youtube" })],
      accounts: [account],
      history: [
        { provider: "youtube", capturedAt: "2026-08-20T00:00:00.000Z", rate: "engagementRate", value: 0.04 },
      ],
      audienceHistory,
      currentCapturedAt: null,
      now,
    });

    const trend = overview.platforms[0]!.rates.engagementRate!;
    expect(trend.sincePrevious.value).toBeNull();
    expect(trend.sincePrevious.reason).toBe("insufficient_history");
  });

  it("still reports stale_account for sincePrevious on a stale account, never a computed delta", () => {
    const overview = buildOverview({
      items: [item({ id: "a", provider: "youtube" })],
      accounts: [{ ...account, status: "stale" }],
      history: [
        { provider: "youtube", capturedAt: "2026-08-20T00:00:00.000Z", rate: "engagementRate", value: 0.01 },
      ],
      audienceHistory,
      currentCapturedAt,
      now,
    });

    expect(overview.platforms[0]!.rates.engagementRate!.sincePrevious.reason).toBe("stale_account");
  });
});

describe("overview insights", () => {
  it("summarizes providers without crossing native-view boundaries", () => {
    const overview = buildOverview({
      items: [
        item({ id: "yt-item", title: "YouTube Short", provider: "youtube", metrics: { views: 100, likes: 5, comments: 1, shares: 0 } }),
        item({ id: "tt-item", title: "TikTok Short", provider: "tiktok", accountId: "acc-2", metrics: { views: 0, likes: 5, comments: 1, shares: 0 } }),
      ],
      accounts: [account, { ...account, id: "acc-2", provider: "tiktok", displayName: "TikTok Account" }],
      history: [],
      audienceHistory: [],
      currentCapturedAt,
      now,
    });

    expect(overview.summary.accountCount).toBe(2);
    expect(overview.summary.shortFormCount).toBe(2);
    expect(overview.summary.providers).toEqual([
      { provider: "tiktok", accountCount: 1, shortFormCount: 1, longFormCount: 0, nativeViews: 0 },
      { provider: "youtube", accountCount: 1, shortFormCount: 1, longFormCount: 0, nativeViews: 100 },
    ]);
    expect(overview.summary).not.toHaveProperty("nativeViews");
  });

  it("merges same-titled Shorts across platforms in overview totals and topContent while keeping per-platform counts", () => {
    const overview = buildOverview({
      items: [
        item({ id: "yt-item", title: "Shared Short", provider: "youtube", metrics: { views: 100, likes: 10, comments: 2, shares: 0 } }),
        item({ id: "tt-item", title: "Shared Short", provider: "tiktok", accountId: "acc-2", metrics: { views: 250, likes: 25, comments: 3, shares: 2 } }),
      ],
      accounts: [account, { ...account, id: "acc-2", provider: "tiktok", displayName: "TikTok Account" }],
      history: [],
      audienceHistory: [],
      currentCapturedAt,
      now,
    });

    expect(overview.summary.shortFormCount).toBe(1);
    expect(overview.summary.providers).toEqual([
      { provider: "tiktok", accountCount: 1, shortFormCount: 1, longFormCount: 0, nativeViews: 250 },
      { provider: "youtube", accountCount: 1, shortFormCount: 1, longFormCount: 0, nativeViews: 100 },
    ]);
    expect(overview.topContent).toHaveLength(1);
    expect(overview.topContent[0]).toMatchObject({
      title: "Shared Short",
      nativeViews: 350,
      providers: ["tiktok", "youtube"],
    });
    expect(overview.topContent[0]?.platforms).toHaveLength(2);
  });

  it("supports platform drill-down in overview without merging across platforms", () => {
    const overview = buildOverview({
      items: [
        item({ id: "yt-item", title: "Shared Short", provider: "youtube", metrics: { views: 100, likes: 10, comments: 2, shares: 0 } }),
        item({ id: "tt-item", title: "Shared Short", provider: "tiktok", accountId: "acc-2", metrics: { views: 250, likes: 25, comments: 3, shares: 2 } }),
      ],
      accounts: [account, { ...account, id: "acc-2", provider: "tiktok", displayName: "TikTok Account" }],
      history: [],
      audienceHistory: [],
      currentCapturedAt,
      now,
      platform: "youtube",
    });

    expect(overview.platforms.map((p) => p.provider)).toEqual(["youtube"]);
    expect(overview.summary.accountCount).toBe(1);
    expect(overview.summary.shortFormCount).toBe(1);
    expect(overview.topContent).toHaveLength(1);
    expect(overview.topContent[0]).toMatchObject({
      id: "yt-item",
      provider: "youtube",
      nativeViews: 100,
    });
    expect(overview.topContent[0]?.platforms).toBeUndefined();
  });

  it("preserves audience current values, chronological history, and null gaps", () => {
    const overview = buildOverview({
      items: [],
      accounts: [
        account,
        { ...account, id: "acc-2", provider: "tiktok", displayName: "TikTok Account", followerCount: null },
      ],
      history: [],
      audienceHistory: [
        { accountId: "acc-1", capturedAt: "2026-08-31T00:00:00.000Z", value: 31 },
        { accountId: "acc-1", capturedAt: "2026-08-15T00:00:00.000Z", value: null },
        { accountId: "acc-1", capturedAt: "2026-08-01T00:00:00.000Z", value: 1 },
        { accountId: "acc-1", capturedAt: "2026-08-23T00:00:00.000Z", value: 23 },
        { accountId: "acc-1", capturedAt: "2026-08-07T00:00:00.000Z", value: 7 },
        { accountId: "acc-1", capturedAt: "2026-08-28T00:00:00.000Z", value: 28 },
        { accountId: "acc-1", capturedAt: "2026-08-12T00:00:00.000Z", value: 12 },
        { accountId: "acc-1", capturedAt: "2026-08-19T00:00:00.000Z", value: 19 },
        { accountId: "acc-1", capturedAt: "2026-08-04T00:00:00.000Z", value: 4 },
        { accountId: "acc-1", capturedAt: "2026-08-26T00:00:00.000Z", value: 26 },
        { accountId: "acc-1", capturedAt: "2026-08-10T00:00:00.000Z", value: 10 },
        { accountId: "acc-1", capturedAt: "2026-08-21T00:00:00.000Z", value: 21 },
        { accountId: "acc-1", capturedAt: "2026-08-03T00:00:00.000Z", value: 3 },
        { accountId: "acc-1", capturedAt: "2026-08-30T00:00:00.000Z", value: 30 },
        { accountId: "acc-1", capturedAt: "2026-08-16T00:00:00.000Z", value: 16 },
        { accountId: "acc-1", capturedAt: "2026-08-25T00:00:00.000Z", value: 25 },
        { accountId: "acc-1", capturedAt: "2026-08-09T00:00:00.000Z", value: 9 },
        { accountId: "acc-1", capturedAt: "2026-08-18T00:00:00.000Z", value: 18 },
        { accountId: "acc-1", capturedAt: "2026-08-06T00:00:00.000Z", value: 6 },
        { accountId: "acc-1", capturedAt: "2026-08-27T00:00:00.000Z", value: 27 },
        { accountId: "acc-1", capturedAt: "2026-08-14T00:00:00.000Z", value: 14 },
        { accountId: "acc-1", capturedAt: "2026-08-22T00:00:00.000Z", value: 22 },
        { accountId: "acc-1", capturedAt: "2026-08-02T00:00:00.000Z", value: 2 },
        { accountId: "acc-1", capturedAt: "2026-08-29T00:00:00.000Z", value: 29 },
        { accountId: "acc-1", capturedAt: "2026-08-11T00:00:00.000Z", value: 11 },
        { accountId: "acc-1", capturedAt: "2026-08-24T00:00:00.000Z", value: 24 },
        { accountId: "acc-1", capturedAt: "2026-08-08T00:00:00.000Z", value: 8 },
        { accountId: "acc-1", capturedAt: "2026-08-20T00:00:00.000Z", value: 20 },
        { accountId: "acc-1", capturedAt: "2026-08-05T00:00:00.000Z", value: 5 },
        { accountId: "acc-1", capturedAt: "2026-08-17T00:00:00.000Z", value: 17 },
        { accountId: "acc-1", capturedAt: "2026-08-13T00:00:00.000Z", value: 13 },
      ],
      currentCapturedAt,
      now,
    });

    const youtubeAudience = overview.audience[0]!;
    const tiktokAudience = overview.audience[1]!;
    expect(youtubeAudience.current).toBe(0);
    expect(youtubeAudience.history).toHaveLength(30);
    expect(youtubeAudience.history[0]).toEqual({
      capturedAt: "2026-08-02T00:00:00.000Z",
      value: 2,
    });
    expect(youtubeAudience.history.at(-1)).toEqual({
      capturedAt: "2026-08-31T00:00:00.000Z",
      value: 31,
    });
    expect(youtubeAudience.history).toContainEqual({
      capturedAt: "2026-08-15T00:00:00.000Z",
      value: null,
    });
    expect(youtubeAudience.history.map((point) => point.capturedAt)).toEqual(
      Array.from({ length: 30 }, (_, index) =>
        `2026-08-${String(index + 2).padStart(2, "0")}T00:00:00.000Z`,
      ),
    );
    expect(tiktokAudience.current).toBeNull();
    expect(tiktokAudience.history).toEqual([]);
  });

  it("orders and limits top short-form content with null views last", () => {
    const views = [50, null, 200, 200, 0, 10];
    const overview = buildOverview({
      items: [
        ...views.map((views, index) =>
          item({
            id: String.fromCharCode(97 + index),
            provider: "youtube",
            metrics: { views, likes: 5, comments: 1, shares: 0 },
            accountId: "acc-1",
            title: index === 0 ? null : `Item ${index}`,
            thumbnailUrl: index === 0 ? null : `https://example.com/${index}.jpg`,
            publishedAt:
              index === 0
                ? null
                : `2026-08-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
            derived:
              index === 0
                ? { ...item({ id: "base", provider: "youtube" }).derived, percentileRank: null }
                : item({ id: "base", provider: "youtube" }).derived,
            status: index === 0 ? "stale" : "healthy",
          }),
        ),
        item({
          id: "high-non-short",
          provider: "youtube",
          classificationStatus: "not_short",
          metrics: { views: 10000, likes: 5, comments: 1, shares: 0 },
        }),
      ],
      accounts: [account],
      history: [],
      audienceHistory: [],
      currentCapturedAt,
      now,
    });

    expect(overview.topContent.map((content) => [content.id, content.nativeViews])).toEqual([
      ["c", 200], ["d", 200], ["a", 50], ["f", 10], ["e", 0],
    ]);
    expect(overview.topContent).toHaveLength(5);
    expect(overview.topContent).not.toContainEqual(
      expect.objectContaining({ id: "high-non-short" }),
    );
    expect(overview.topContent.find((content) => content.id === "a")).toEqual({
      id: "a",
      accountId: "acc-1",
      accountName: "YouTube Account",
      provider: "youtube",
      title: null,
      thumbnailUrl: null,
      publishedAt: null,
      nativeViews: 50,
      percentileRank: null,
      status: "stale",
    });

    const overviewWithUnavailableViews = buildOverview({
      items: [
        item({
          id: "null-views",
          provider: "youtube",
          metrics: { views: null, likes: 5, comments: 1, shares: 0 },
        }),
        item({
          id: "zero-views",
          provider: "youtube",
          metrics: { views: 0, likes: 5, comments: 1, shares: 0 },
        }),
        item({
          id: "ten-views",
          provider: "youtube",
          metrics: { views: 10, likes: 5, comments: 1, shares: 0 },
        }),
      ],
      accounts: [account],
      history: [],
      audienceHistory: [],
      currentCapturedAt,
      now,
    });

    expect(
      overviewWithUnavailableViews.topContent.map((content) => [content.id, content.nativeViews]),
    ).toEqual([
      ["ten-views", 10],
      ["zero-views", 0],
      ["null-views", null],
    ]);
  });
});
