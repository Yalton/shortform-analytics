import { describe, expect, it } from "vitest";

import { computeStayShare, deriveMetrics } from "../../src/domain/metrics.js";

describe("derived metrics", () => {
  it("computes engagement rate from likes and comments when shares are unavailable, preserving an explicit zero share count", () => {
    const base = {
      views: 100,
      likes: 0,
      comments: 2,
      publishedAt: new Date("2026-08-20T00:00:00.000Z"),
      now: new Date("2026-08-27T00:00:00.000Z"),
    };

    expect(deriveMetrics({ ...base, shares: null }).engagementRate).toBe(0.02);
    expect(deriveMetrics({ ...base, shares: 0 }).engagementRate).toBe(0.02);
  });

  it("calculates views per day using at least one day", () => {
    expect(
      deriveMetrics({
        views: 50,
        likes: null,
        comments: null,
        shares: null,
        publishedAt: new Date("2026-08-26T23:00:00.000Z"),
        now: new Date("2026-08-27T00:00:00.000Z"),
      }).viewsPerDay,
    ).toBe(50);
  });
});

const publishedAt = new Date("2026-08-27T00:00:00Z");
const now = new Date("2026-08-29T00:00:00Z");

describe("engagement rate", () => {
  it("computes from likes and comments when shares are unavailable", () => {
    const result = deriveMetrics({
      views: 1000,
      likes: 10,
      comments: 5,
      shares: null,
      publishedAt,
      now,
    });

    expect(result.engagementRate).toBeCloseTo(0.015, 10);
    expect(result.engagementRateInputs).toEqual(["likes", "comments"]);
    expect(result.engagementRateDenominator).toBe("views");
  });

  it("includes shares when the provider reports them", () => {
    const result = deriveMetrics({
      views: 1000,
      likes: 10,
      comments: 5,
      shares: 5,
      publishedAt,
      now,
    });

    expect(result.engagementRate).toBeCloseTo(0.02, 10);
    expect(result.engagementRateInputs).toEqual(["likes", "comments", "shares"]);
  });

  it("counts a reported zero as a real zero, not as missing", () => {
    const result = deriveMetrics({
      views: 1000,
      likes: 0,
      comments: 0,
      shares: 0,
      publishedAt,
      now,
    });

    expect(result.engagementRate).toBe(0);
    expect(result.engagementRateInputs).toEqual(["likes", "comments", "shares"]);
  });

  it("returns null when every interaction input is unavailable", () => {
    const result = deriveMetrics({
      views: 1000,
      likes: null,
      comments: null,
      shares: null,
      publishedAt,
      now,
    });

    expect(result.engagementRate).toBeNull();
    expect(result.engagementRateInputs).toEqual([]);
    expect(result.engagementRateDenominator).toBeNull();
  });

  it("returns null when views are zero, rather than dividing by zero", () => {
    const result = deriveMetrics({
      views: 0,
      likes: 3,
      comments: 0,
      shares: null,
      publishedAt,
      now,
    });

    expect(result.engagementRate).toBeNull();
  });
});

describe("views per day", () => {
  it("floors the divisor at one day", () => {
    const result = deriveMetrics({
      views: 500,
      likes: null,
      comments: null,
      shares: null,
      publishedAt: new Date("2026-08-29T00:00:00Z"),
      now: new Date("2026-08-29T01:00:00Z"),
    });

    expect(result.viewsPerDay).toBe(500);
  });
});

describe("likes per thousand views", () => {
  it("computes a normalized rate from likes and views", () => {
    const result = deriveMetrics({
      views: 2000,
      likes: 30,
      comments: null,
      shares: null,
      publishedAt,
      now,
    });

    expect(result.likesPerThousandViews).toBe(15);
  });

  it("preserves an explicit zero and treats missing inputs as unavailable", () => {
    const base = {
      comments: null,
      shares: null,
      publishedAt,
      now,
    };

    expect(deriveMetrics({ ...base, views: 2000, likes: 0 }).likesPerThousandViews).toBe(0);
    expect(deriveMetrics({ ...base, views: 2000, likes: null }).likesPerThousandViews).toBeNull();
    expect(deriveMetrics({ ...base, views: 0, likes: 30 }).likesPerThousandViews).toBeNull();
  });
});

describe("stay share", () => {
  it("computes engaged views divided by views", () => {
    expect(computeStayShare(50, 100)).toBe(0.5);
    expect(computeStayShare(3, 300)).toBe(0.01);
  });

  it("returns null when views are zero rather than dividing by zero", () => {
    expect(computeStayShare(50, 0)).toBeNull();
  });

  it("returns null when engaged views are missing", () => {
    expect(computeStayShare(null, 100)).toBeNull();
  });

  it("returns null when views are missing", () => {
    expect(computeStayShare(50, null)).toBeNull();
  });
});
