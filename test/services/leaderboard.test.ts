import { describe, expect, it } from "vitest";

import {
  buildCombinedDetailSummary,
  expandPlatformItems,
  mergeCrossPlatformItems,
  mergeRankBasis,
  percentileRankAcross,
  type SafeContentItem,
} from "../../src/services/leaderboard.js";

describe("percentile rank", () => {
  it("gives the best item in the global cohort a rank of 100", () => {
    const ranks = percentileRankAcross([
      { id: "a", value: 10 },
      { id: "b", value: 100 },
      { id: "c", value: 50 },
    ]);

    expect(ranks.get("b")).toBe(100);
  });

  it("gives the worst item in the global cohort a rank of 0", () => {
    const ranks = percentileRankAcross([
      { id: "a", value: 10 },
      { id: "b", value: 100 },
      { id: "c", value: 50 },
    ]);

    expect(ranks.get("a")).toBe(0);
  });

  it("ranks all accounts in one global cohort", () => {
    const ranks = percentileRankAcross([
      { id: "a", value: 10 },
      { id: "b", value: 20 },
      { id: "x", value: 5000 },
      { id: "y", value: 9000 },
    ]);

    expect(ranks.get("b")).toBeCloseTo(33.333333);
    expect(ranks.get("y")).toBe(100);
    expect(ranks.get("a")).toBe(0);
    expect(ranks.get("x")).toBeCloseTo(66.666667);
  });

  it("gives a lone item in the global cohort a rank of 100", () => {
    const ranks = percentileRankAcross([{ id: "a", value: 7 }]);

    expect(ranks.get("a")).toBe(100);
  });

  it("gives tied items the same rank", () => {
    const ranks = percentileRankAcross([
      { id: "a", value: 5 },
      { id: "b", value: 5 },
      { id: "c", value: 9 },
    ]);

    expect(ranks.get("a")).toBe(ranks.get("b"));
    expect(ranks.get("c")).toBe(100);
  });

  it("omits an item whose value is unavailable rather than ranking it last", () => {
    const ranks = percentileRankAcross([
      { id: "a", value: null },
      { id: "b", value: 5 },
    ]);

    expect(ranks.get("a")).toBeUndefined();
    expect(ranks.get("b")).toBe(100);
  });

  it("treats a reported zero as a real value, not as unavailable", () => {
    const ranks = percentileRankAcross([
      { id: "a", value: 0 },
      { id: "b", value: 10 },
    ]);

    expect(ranks.get("a")).toBe(0);
    expect(ranks.get("b")).toBe(100);
  });
});

function makeItem(overrides: Partial<SafeContentItem> & { id: string; provider: string }): SafeContentItem {
  return {
    accountId: `acc-${overrides.provider}`,
    title: "Cross-platform Short",
    contentType: "short",
    classificationStatus: "short",
    permalink: `https://${overrides.provider}.example/${overrides.id}`,
    thumbnailUrl: null,
    publishedAt: "2026-08-20T00:00:00.000Z",
    metrics: {
      views: 100,
      engagedViews: null,
      likes: 10,
      comments: 2,
      shares: 1,
      saves: null,
      reach: null,
      watchTimeMinutes: null,
      averageWatchTimeSeconds: null,
      averageViewedPercentage: null,
      followersGained: null,
    },
    availability: {
      views: true,
      engagedViews: false,
      likes: true,
      comments: true,
      shares: true,
      saves: false,
      reach: false,
      watchTimeMinutes: false,
      averageWatchTimeSeconds: false,
      averageViewedPercentage: false,
      followersGained: false,
    },
    derived: {
      engagementRate: 0.13,
      engagementRateInputs: ["likes", "comments", "shares"],
      engagementRateDenominator: "views",
      viewsPerDay: 10,
      likesPerThousandViews: 100,
      percentileRank: null,
      growthSincePrevious: 5,
    },
    status: "healthy",
    lastSyncedAt: "2026-08-30T00:00:00.000Z",
    ...overrides,
  };
}

describe("mergeCrossPlatformItems", () => {
  it("merges exact-titled posts across platforms and sums counts while recomputing rates", () => {
    // YouTube: 10 likes / 100 views = 10% engagement, 50/100 = 50% stay share
    const yt = makeItem({
      id: "yt-1",
      provider: "youtube",
      title: "Same Title",
      publishedAt: "2026-08-20T00:00:00.000Z",
      lastSyncedAt: "2026-08-30T00:00:00.000Z",
      metrics: {
        views: 100,
        engagedViews: 50,
        likes: 10,
        comments: 0,
        shares: 0,
        saves: null,
        reach: null,
        watchTimeMinutes: 12,
        averageWatchTimeSeconds: 18,
        averageViewedPercentage: 80,
        followersGained: 2,
      },
      derived: {
        engagementRate: 0.1,
        engagementRateInputs: ["likes", "comments", "shares"],
        engagementRateDenominator: "views",
        viewsPerDay: 10,
        likesPerThousandViews: 100,
        percentileRank: null,
        growthSincePrevious: 10,
      },
    });
    // TikTok: 100 likes / 10000 views = 1% engagement, 0/10000 engagedViews null
    // Naive average of engagement rates would be (0.10 + 0.01) / 2 = 0.055.
    // Recomputed from summed counts: (10 + 100) / (100 + 10000) = 110 / 10100 ≈ 0.010891.
    const tt = makeItem({
      id: "tt-1",
      provider: "tiktok",
      title: "Same Title",
      publishedAt: "2026-08-22T00:00:00.000Z",
      lastSyncedAt: "2026-08-31T00:00:00.000Z",
      metrics: {
        views: 10000,
        engagedViews: 1000,
        likes: 100,
        comments: 0,
        shares: 0,
        saves: 40,
        reach: null,
        watchTimeMinutes: null,
        averageWatchTimeSeconds: null,
        averageViewedPercentage: null,
        followersGained: 8,
      },
      derived: {
        engagementRate: 0.01,
        engagementRateInputs: ["likes", "comments", "shares"],
        engagementRateDenominator: "views",
        viewsPerDay: 1111,
        likesPerThousandViews: 10,
        percentileRank: null,
        growthSincePrevious: 50,
      },
    });

    const merged = mergeCrossPlatformItems([yt, tt]);
    expect(merged).toHaveLength(1);
    const row = merged[0]!;
    expect(row.title).toBe("Same Title");
    expect(row.metrics.views).toBe(10100);
    expect(row.metrics.engagedViews).toBe(1050);
    expect(row.metrics.likes).toBe(110);
    expect(row.metrics.saves).toBe(40);
    expect(row.metrics.watchTimeMinutes).toBe(12);
    expect(row.metrics.followersGained).toBe(10);
    expect(row.derived.growthSincePrevious).toBe(60);
    // Recomputed from summed counts, NOT averaged (0.055)
    expect(row.derived.engagementRate).toBeCloseTo(110 / 10100, 6);
    expect(row.derived.likesPerThousandViews).toBeCloseTo((110 / 10100) * 1000, 6);
    // Earliest publishedAt, latest lastSyncedAt
    expect(row.publishedAt).toBe("2026-08-20T00:00:00.000Z");
    expect(row.lastSyncedAt).toBe("2026-08-31T00:00:00.000Z");
    expect(row.platforms).toHaveLength(2);
    expect(row.platforms?.map((p) => p.provider)).toEqual(["tiktok", "youtube"]);

    const summary = buildCombinedDetailSummary([yt, tt]);
    expect(summary.derived.stayShare).toBeCloseTo(1050 / 10100, 6);
  });

  it("matches exact titles byte-for-byte without normalizing case or whitespace", () => {
    const items = [
      makeItem({ id: "yt-1", provider: "youtube", title: "My Short" }),
      makeItem({ id: "tt-1", provider: "tiktok", title: "my short" }),
      makeItem({ id: "ig-1", provider: "instagram", title: "My Short " }),
    ];

    const result = mergeCrossPlatformItems(items);
    expect(result).toHaveLength(3);
    expect(result.every((entry) => entry.platforms === undefined)).toBe(true);
  });

  it("never merges posts with null or empty titles", () => {
    const items = [
      makeItem({ id: "yt-null", provider: "youtube", title: null }),
      makeItem({ id: "tt-null", provider: "tiktok", title: null }),
      makeItem({ id: "yt-empty", provider: "youtube", title: "" }),
      makeItem({ id: "tt-empty", provider: "tiktok", title: "" }),
    ];

    const result = mergeCrossPlatformItems(items);
    expect(result).toHaveLength(4);
    expect(result.every((entry) => entry.platforms === undefined)).toBe(true);
  });

  it("does not merge two posts on the same platform even with the same title", () => {
    const items = [
      makeItem({ id: "yt-1", provider: "youtube", title: "Duplicate YT" }),
      makeItem({ id: "yt-2", provider: "youtube", title: "Duplicate YT" }),
    ];

    const result = mergeCrossPlatformItems(items);
    expect(result).toHaveLength(2);
    expect(result.every((entry) => entry.platforms === undefined)).toBe(true);
  });

  it("ranks merged entries by combined views in mergeRankBasis and round-trips via expandPlatformItems", () => {
    const yt = makeItem({ id: "yt-1", provider: "youtube", title: "Viral", metrics: { views: 100 } });
    const tt = makeItem({ id: "tt-1", provider: "tiktok", title: "Viral", metrics: { views: 250 } });
    const solo = makeItem({ id: "yt-2", provider: "youtube", title: "Solo", metrics: { views: 200 } });

    const merged = mergeCrossPlatformItems([yt, tt, solo]);
    const basis = mergeRankBasis([
      { id: "yt-1", title: "Viral", provider: "youtube", views: 100 },
      { id: "tt-1", title: "Viral", provider: "tiktok", views: 250 },
      { id: "yt-2", title: "Solo", provider: "youtube", views: 200 },
    ]);
    const ranks = percentileRankAcross(basis);

    expect(ranks.get("tt-1")).toBe(100);
    expect(ranks.get("yt-2")).toBe(0);
    expect(expandPlatformItems(merged)).toHaveLength(3);
  });
});
