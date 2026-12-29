import { describe, expect, it } from "vitest";

import {
  buildAccountAnalytics,
} from "../../src/services/account-analytics.js";
import { RATE_KEYS } from "../../src/services/overview.js";
import type { ProviderCapabilities } from "../../src/providers/types.js";
import type {
  AccountAnalyticsRateObservation,
} from "../../src/services/account-analytics.js";
import type { SafeContentItem } from "../../src/services/leaderboard.js";

function item(id: string, views: number | null, engagementRate: number | null): SafeContentItem {
  return {
    id,
    accountId: "account-1",
    title: `Title ${id}`,
    provider: "youtube",
    contentType: "short",
    classificationStatus: "short",
    permalink: null,
    thumbnailUrl: null,
    publishedAt: "2026-08-01T00:00:00.000Z",
    metrics: { views, averageViewedPercentage: engagementRate },
    availability: { views: views !== null, averageViewedPercentage: engagementRate !== null },
    derived: {
      engagementRate,
      engagementRateInputs: [],
      engagementRateDenominator: "views",
      viewsPerDay: engagementRate,
      likesPerThousandViews: engagementRate,
      percentileRank: 100,
      growthSincePrevious: null,
    },
    status: "healthy",
    lastSyncedAt: "2026-08-02T00:00:00.000Z",
  };
}

function observation(
  contentId: string,
  capturedAt: string,
  engagementRate: number | null,
): AccountAnalyticsRateObservation {
  return {
    contentId,
    capturedAt,
    values: {
      engagementRate,
      averageViewedPercentage: engagementRate,
      viewsPerDay: engagementRate,
      likesPerThousandViews: engagementRate,
    },
  };
}

const youtubeCapabilities: ProviderCapabilities = {
  contentTypes: ["short"],
  metrics: Object.fromEntries(
    RATE_KEYS.map((key) => [key, { label: key, available: true, semantics: key }]),
  ),
  accountMetrics: {
    audience: {
      label: "Subscribers",
      available: true,
      semantics: "Current provider-reported subscriber count.",
    },
  },
};

function input(overrides: Partial<Parameters<typeof buildAccountAnalytics>[0]["data"]> = {}) {
  return {
    data: {
      account: {
        id: "account-1",
        provider: "youtube",
        displayName: "Studio Channel",
        followerCount: 12,
        status: "healthy",
        lastSuccessfulSync: "2026-08-02T00:00:00.000Z",
        lastAttemptedSync: "2026-08-02T00:00:00.000Z",
        errorCategory: null,
        errorMessage: null,
      },
      analyticsDegraded: false,
      audienceHistory: [
        { capturedAt: "2026-08-01T00:00:00.000Z", value: 10 },
        { capturedAt: "2026-08-02T00:00:00.000Z", value: 12 },
      ],
      channelWatchTimeHistory: [
        { capturedAt: "2026-08-01T00:00:00.000Z", value: 120 },
        { capturedAt: "2026-08-02T00:00:00.000Z", value: 180 },
      ],
      items: [item("content-1", 100, 0.1), item("content-2", 50, 0.3)],
      history: [
        observation("content-1", "2026-08-01T00:00:00.000Z", 0.1),
        observation("content-2", "2026-08-01T00:00:00.000Z", 0.3),
        observation("content-1", "2026-08-02T00:00:00.000Z", 0.2),
      ],
      ...overrides,
    },
    capabilities: youtubeCapabilities,
    range: { from: "2026-08-01", to: "2026-08-02" },
  };
}

describe("buildAccountAnalytics", () => {
  it("reports long-video totals beside Shorts totals", () => {
    const longVideo = {
      ...item("long-video-1", 2400, 0.5),
      contentType: "youtube_video",
      classificationStatus: "not_short",
      metrics: {
        views: 2400,
        watchTimeMinutes: 180,
        averageViewDuration: 270,
        averageViewedPercentage: 50,
        followersGained: 8,
      },
    } as SafeContentItem;

    const result = buildAccountAnalytics(input({ items: [item("short-1", 100, 0.1), longVideo] }));

    expect(result.summary).toMatchObject({ shortFormCount: 1, longFormCount: 1 });
    expect(result.summary.longForm).toEqual({ views: 2400, watchTimeMinutes: 180, subscribersGained: 8 });
  });

  it("aggregates one account's latest item values and chronological engagement batches", () => {
    const result = buildAccountAnalytics(input());

    expect(result.summary.shortFormCount).toBe(2);
    expect(result.summary.rates.engagementRate).toMatchObject({ median: 0.2, mean: 0.2, sampleSize: 2 });
    expect(result.engagementTimeline.state).toBe("ready");
    expect(result.engagementTimeline.points.map((point) => point.sampleSize)).toEqual([2, 1]);
    expect(result.engagementTimeline.points.map((point) => point.value)).toEqual([0.2, 0.2]);
    expect(result.topContent.map((content) => content.id)).toEqual(["content-1", "content-2"]);
    expect(result.topContent.every((content) => content.percentileRank === null)).toBe(true);
    expect(result.audience).toMatchObject({ current: 12, sampleSize: 2, available: true });
    expect(result.audience?.history.map((point) => point.value)).toEqual([10, 12]);
  });

  it("keeps zeroes in calculations while omitting nulls and exposing observation windows", () => {
    const result = buildAccountAnalytics(input({
      account: {
        id: "account-1",
        provider: "youtube",
        displayName: "Studio Channel",
        followerCount: 0,
        status: "healthy",
      },
      audienceHistory: [{ capturedAt: "2026-08-01T00:00:00.000Z", value: null }],
      items: [item("content-1", 0, 0), item("content-2", null, null)],
      history: [observation("content-1", "2026-08-01T00:00:00.000Z", 0)],
    }));

    expect(result.summary.rates.engagementRate).toMatchObject({ median: 0, mean: 0, sampleSize: 1 });
    expect(result.summary.rates.averageViewedPercentage).toMatchObject({
      median: 0,
      mean: 0,
      sampleSize: 1,
    });
    expect(result.summary.rates.engagementRate?.observationWindow).toEqual({
      from: "2026-08-02T00:00:00.000Z",
      to: "2026-08-02T00:00:00.000Z",
    });
    expect(result.audience).toMatchObject({ current: 0, sampleSize: 0 });
    expect(result.engagementTimeline.points).toEqual([
      { capturedAt: "2026-08-01T00:00:00.000Z", value: 0, sampleSize: 1 },
    ]);

    const empty = buildAccountAnalytics(input({ items: [], history: [] }));
    expect(empty.summary.rates.engagementRate).toMatchObject({ median: null, mean: null, sampleSize: 0 });
  });

  it("omits unavailable rates and audience capabilities", () => {
    const capabilities: ProviderCapabilities = {
      ...youtubeCapabilities,
      metrics: { ...youtubeCapabilities.metrics, engagementRate: { label: "Engagement", available: false, semantics: "" } },
      accountMetrics: { audience: { ...youtubeCapabilities.accountMetrics!.audience!, available: false } },
    };

    const result = buildAccountAnalytics({ ...input(), capabilities });

    expect(result.summary.rates).not.toHaveProperty("engagementRate");
    expect(result.summary.rates).toHaveProperty("viewsPerDay");
    expect(result.audience).toBeNull();
    expect(result.engagementTimeline.state).toBe("suppressed");
    expect(result.engagementTimeline.points).toEqual([]);
  });

  it("returns collecting when fewer than two non-null engagement points exist", () => {
    const result = buildAccountAnalytics(input({
      history: [
        observation("content-1", "2026-08-01T00:00:00.000Z", null),
        observation("content-1", "2026-08-02T00:00:00.000Z", 0.2),
      ],
    }));

    expect(result.engagementTimeline.state).toBe("collecting");
    expect(result.engagementTimeline.points.map((point) => point.value)).toEqual([null, 0.2]);
    expect(result.engagementTimeline.sampleSize).toBe(1);
  });

  it("suppresses stale engagement while retaining current summaries and bounded top content", () => {
    const result = buildAccountAnalytics(input({
      account: {
        id: "account-1",
        provider: "youtube",
        displayName: "Studio Channel",
        followerCount: 12,
        status: "stale",
      },
      items: [
        item("content-5", 50, 0.3),
        item("content-4", 50, 0.3),
        item("content-3", 75, 0.3),
        item("content-2", null, 0.3),
        item("content-1", 100, 0.1),
        item("content-6", 25, 0.3),
      ],
    }));

    expect(result.engagementTimeline.state).toBe("suppressed");
    expect(result.summary.rates.engagementRate?.median).toBe(0.3);
    expect(result.topContent.map((content) => content.id)).toEqual([
      "content-1", "content-3", "content-4", "content-5", "content-6",
    ]);
  });

  it("uses SQL pre-aggregated engagementTimelinePoints when provided", () => {
    const result = buildAccountAnalytics(input({
      history: [],
      engagementTimelinePoints: [
        { capturedAt: "2026-08-03T00:00:00.000Z", value: 0.25, sampleSize: 4 },
        { capturedAt: "2026-08-01T00:00:00.000Z", value: 0, sampleSize: 2 },
        { capturedAt: "2026-08-02T00:00:00.000Z", value: null, sampleSize: 0 },
      ],
    }));

    expect(result.engagementTimeline).toEqual({
      points: [
        { capturedAt: "2026-08-01T00:00:00.000Z", value: 0, sampleSize: 2 },
        { capturedAt: "2026-08-02T00:00:00.000Z", value: null, sampleSize: 0 },
        { capturedAt: "2026-08-03T00:00:00.000Z", value: 0.25, sampleSize: 4 },
      ],
      observationWindow: {
        from: "2026-08-01T00:00:00.000Z",
        to: "2026-08-03T00:00:00.000Z",
      },
      sampleSize: 6,
      state: "ready",
    });
  });
});
