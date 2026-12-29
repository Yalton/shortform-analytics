import { describe, expect, it } from "vitest";

import { summarizeItem } from "../src/tools.js";

const item = (metrics: { views: number | null; engagedViews?: number | null }) => ({
  id: "content-1",
  title: "Test item",
  provider: "youtube",
  permalink: "https://youtube.com/watch?v=detail",
  publishedAt: "2026-08-24T00:00:00.000Z",
  lastSyncedAt: "2026-08-29T00:00:00.000Z",
  metrics,
});

describe("summarizeItem stay share", () => {
  it("reports engaged views divided by views", () => {
    const summary = summarizeItem(item({ views: 100, engagedViews: 50 }));
    expect(summary.stayShare).toBe(0.5);
  });

  it("returns null when views are zero", () => {
    const summary = summarizeItem(item({ views: 0, engagedViews: 50 }));
    expect(summary.stayShare).toBeNull();
  });

  it("returns null when engaged views are missing", () => {
    const summary = summarizeItem(item({ views: 100, engagedViews: null }));
    expect(summary.stayShare).toBeNull();
  });

  it("returns null when views are missing", () => {
    const summary = summarizeItem(item({ views: null, engagedViews: 50 }));
    expect(summary.stayShare).toBeNull();
  });

  it("keeps long-video analytics in the MCP list response", () => {
    const summary = summarizeItem({
      ...item({ views: 1200, engagedViews: null }),
      contentType: "youtube_video",
      metrics: {
        views: 1200,
        watchTimeMinutes: 600,
        averageWatchTimeSeconds: 1800,
        averageViewedPercentage: 50,
        followersGained: 4,
      },
    });

    expect(summary).toMatchObject({
      contentType: "youtube_video",
      watchTimeMinutes: 600,
      averageViewDurationSeconds: 1800,
      averageViewedPercent: 50,
      subscribersGained: 4,
    });
  });

  it("includes providers and per-platform breakdown for merged cross-platform items", () => {
    const summary = summarizeItem({
      ...item({ views: 300, engagedViews: 60 }),
      provider: "tiktok",
      metrics: { views: 300, engagedViews: 60, likes: 30, comments: 6, shares: 4 },
      derived: { engagementRate: 40 / 300, percentileRank: 95 },
      platforms: [
        {
          id: "tt-1",
          provider: "tiktok",
          permalink: "https://tiktok.com/@c/video/1",
          publishedAt: "2026-08-24T00:00:00.000Z",
          contentType: "tiktok_video",
          metrics: { views: 200, engagedViews: null, likes: 20, comments: 4, shares: 3 },
          derived: { engagementRate: 27 / 200, percentileRank: null },
        },
        {
          id: "yt-1",
          provider: "youtube",
          permalink: "https://youtube.com/watch?v=abc",
          publishedAt: "2026-08-24T00:00:00.000Z",
          contentType: "short",
          metrics: { views: 100, engagedViews: 60, likes: 10, comments: 2, shares: 1 },
          derived: { engagementRate: 13 / 100, percentileRank: null },
        },
      ],
    });

    expect(summary).toMatchObject({
      views: 300,
      likes: 30,
      shares: 4,
      stayShare: 0.2,
      providers: ["tiktok", "youtube"],
    });
    expect(summary.platforms).toHaveLength(2);
    expect(summary.platforms?.[0]).toMatchObject({ provider: "tiktok", views: 200, stayShare: null });
    expect(summary.platforms?.[1]).toMatchObject({ provider: "youtube", views: 100, stayShare: 0.6, videoId: "abc" });
  });
});
