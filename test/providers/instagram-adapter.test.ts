import { describe, expect, it, vi } from "vitest";

import {
  INSTAGRAM_WATCH_TIME_UNIT_MS,
  INSTAGRAM_CLASSIFICATION_SOURCE,
  InstagramAdapter,
} from "../../src/providers/instagram/adapter.js";
import type { InstagramApiClient } from "../../src/providers/instagram/api.js";
import { metricDefinition } from "../../src/domain/metric-catalog.js";

const account = {
  provider: "instagram" as const,
  externalId: "ig-user-1",
  providerUserId: "ig-user-1",
  displayName: "Test Creator",
  handle: "test.creator",
  profileUrl: "https://www.instagram.com/test.creator",
  avatarUrl: null,
  accountType: "instagram_business_account",
  followerCount: 4321,
  uploadsPlaylistId: "",
  nativeMetadata: {},
};

function media(overrides: Record<string, unknown> = {}) {
  return {
    id: "media-1",
    media_product_type: "REELS",
    media_type: "VIDEO",
    caption: "A caption",
    permalink: "https://www.instagram.com/reel/media-1/",
    thumbnail_url: "https://cdn.example.test/thumb-1.jpg",
    timestamp: "2026-08-01T00:00:00+0000",
    ...overrides,
  };
}

function client(overrides: {
  user?: unknown;
  media?: unknown[];
  insights?: Record<string, number>;
}): InstagramApiClient {
  return {
    fetchUser: vi.fn().mockResolvedValue(overrides.user ?? { id: "ig-user-1" }),
    fetchMedia: vi.fn().mockResolvedValue({ items: overrides.media ?? [], pagesProcessed: 1 }),
    fetchInsights: vi.fn().mockResolvedValue(overrides.insights ?? {}),
  } as unknown as InstagramApiClient;
}

describe("Instagram adapter classification", () => {
  it("classifies REELS as short from the provider's own signal", async () => {
    const payload = await new InstagramAdapter(
      client({ media: [media({ media_product_type: "REELS" })] }),
    ).syncAccount("token", account);

    expect(payload.content[0]!.classificationStatus).toBe("short");
    expect(payload.content[0]!.classificationSource).toBe(INSTAGRAM_CLASSIFICATION_SOURCE);
  });

  it("classifies FEED and STORY as not_short", async () => {
    const payload = await new InstagramAdapter(
      client({
        media: [
          media({ id: "media-feed", media_product_type: "FEED" }),
          media({ id: "media-story", media_product_type: "STORY" }),
        ],
      }),
    ).syncAccount("token", account);

    expect(payload.content[0]!.classificationStatus).toBe("not_short");
    expect(payload.content[1]!.classificationStatus).toBe("not_short");
  });

  it("classifies missing media_product_type as unknown with no source", async () => {
    const payload = await new InstagramAdapter(
      client({ media: [media({ media_product_type: undefined })] }),
    ).syncAccount("token", account);

    expect(payload.content[0]!.classificationStatus).toBe("unknown");
    expect(payload.content[0]!.classificationSource).toBeNull();
  });
});

describe("Instagram adapter metrics", () => {
  it("maps every metric Instagram supplies", async () => {
    const payload = await new InstagramAdapter(
      client({
        media: [media()],
        insights: { views: 1000, likes: 90, comments: 12, shares: 5, saved: 34, reach: 800 },
      }),
    ).syncAccount("token", account);
    const metrics = payload.content[0]!.metrics;

    expect(metrics.views).toBe(1000);
    expect(metrics.likes).toBe(90);
    expect(metrics.comments).toBe(12);
    expect(metrics.shares).toBe(5);
    expect(metrics.saves).toBe(34);
    expect(metrics.reach).toBe(800);
  });

  it("reports metrics Instagram cannot supply as null, never zero", async () => {
    const payload = await new InstagramAdapter(
      client({
        media: [media()],
        insights: { views: 1000, likes: 90, comments: 12, shares: 5, saved: 34, reach: 800 },
      }),
    ).syncAccount("token", account);
    const metrics = payload.content[0]!.metrics;

    expect(metrics.averageViewedPercentage).toBeNull();
    expect(metrics.followersGained).toBeNull();
    expect(metrics.engagedViews).toBeNull();
    expect(metrics.averageViewedPercentage).not.toBe(0);
    expect(metrics.followersGained).not.toBe(0);
    expect(metrics.engagedViews).not.toBe(0);
  });

  it("converts watch time through the documented-unit constant", async () => {
    const payload = await new InstagramAdapter(
      client({
        media: [media()],
        insights: { ig_reels_video_view_total_time: 600_000, ig_reels_avg_watch_time: 12_000 },
      }),
    ).syncAccount("token", account);
    const metrics = payload.content[0]!.metrics;

    expect(metrics.watchTimeMinutes).toBe(10);
    expect(metrics.averageWatchTimeSeconds).toBe(12);
    expect(INSTAGRAM_WATCH_TIME_UNIT_MS).toBe(1000);
  });

  it("leaves averageViewedPercentage null because duration is not retrievable", async () => {
    const payload = await new InstagramAdapter(
      client({ media: [media()], insights: { ig_reels_avg_watch_time: 12_000 } }),
    ).syncAccount("token", account);

    expect(payload.content[0]!.metrics.averageViewedPercentage).toBeNull();
  });

  it("carries provider-only metrics in nativeMetrics", async () => {
    const payload = await new InstagramAdapter(
      client({
        media: [media()],
        insights: { total_interactions: 141, reels_skip_rate: 0.2, reposts: 3 },
      }),
    ).syncAccount("token", account);
    const nativeMetrics = payload.content[0]!.nativeMetrics;

    expect(nativeMetrics.total_interactions).toBe(141);
    expect(nativeMetrics.reels_skip_rate).toBe(0.2);
    expect(nativeMetrics.reposts).toBe(3);
  });

  it("declares its capabilities honestly", () => {
    const capabilities = new InstagramAdapter({} as never).describeCapabilities();

    expect(capabilities.metrics.saves?.available).toBe(true);
    expect(capabilities.metrics.reach?.available).toBe(true);
    expect(capabilities.metrics.watchTimeMinutes?.available).toBe(true);
    expect(capabilities.metrics.averageViewedPercentage?.available).toBe(false);
    expect(capabilities.metrics.followersGained?.available).toBe(false);
    expect(capabilities.metrics.saves?.label).toBe("Instagram saves");
  });

  it("advertises its audience capability", () => {
    const capabilities = new InstagramAdapter({} as never).describeCapabilities();

    expect(capabilities.accountMetrics?.audience).toEqual({
      label: "Followers",
      available: true,
      semantics: "Current provider-reported follower count.",
    });
  });
});

describe("Instagram adapter insight requests", () => {
  // The Reels-only metric list is the only list the client can send, and Meta
  // answers an unavailable metric on /{id}/insights with an error envelope
  // rather than by omitting the key. Asking for it on a photo post therefore
  // fails the whole sync, permanently, on every attempt.
  it("requests insights only for Reels, never for other media", async () => {
    const api = client({
      media: [
        media({ id: "reel-1", media_product_type: "REELS" }),
        media({ id: "photo-1", media_product_type: "FEED" }),
        media({ id: "story-1", media_product_type: "STORY" }),
        media({ id: "carousel-1", media_product_type: "CAROUSEL_CONTAINER" }),
        media({ id: "unknown-1", media_product_type: undefined }),
        media({ id: "reel-2", media_product_type: "REELS" }),
      ],
      insights: { views: 10 },
    });

    await new InstagramAdapter(api).syncAccount("token", account);

    const requested = vi.mocked(api.fetchInsights).mock.calls.map(([, mediaId]) => mediaId);
    expect(requested).toEqual(["reel-1", "reel-2"]);
  });

  it("still returns the non-Reels items, with null metrics rather than zero", async () => {
    const payload = await new InstagramAdapter(
      client({
        media: [media({ id: "photo-1", media_product_type: "FEED" })],
        insights: { views: 10, likes: 2, ig_reels_avg_watch_time: 4200 },
      }),
    ).syncAccount("token", account);
    const item = payload.content[0]!;

    expect(payload.content).toHaveLength(1);
    expect(item.classificationStatus).toBe("not_short");
    expect(item.metrics.views).toBeNull();
    expect(item.metrics.likes).toBeNull();
    expect(item.metrics.watchTimeMinutes).toBeNull();
    expect(item.metrics.averageWatchTimeSeconds).toBeNull();
    expect(item.metrics.watchTimeMinutes).not.toBe(0);
    expect(item.metrics.averageWatchTimeSeconds).not.toBe(0);
  });

  it("issues insight requests one at a time, not as an unbounded fan-out", async () => {
    let inFlight = 0;
    let peak = 0;
    const api = client({
      media: Array.from({ length: 6 }, (_unused, index) =>
        media({ id: `reel-${index}`, media_product_type: "REELS" }),
      ),
    });
    vi.mocked(api.fetchInsights).mockImplementation(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 0));
      inFlight -= 1;
      return { views: 1 };
    });

    await new InstagramAdapter(api).syncAccount("token", account);

    expect(vi.mocked(api.fetchInsights)).toHaveBeenCalledTimes(6);
    expect(peak).toBe(1);
  });
});

describe("Instagram watch-time semantics", () => {
  const WATCH_TIME_IDS = ["watchTimeMinutes", "averageWatchTimeSeconds"] as const;

  // The unit assumption is worth nothing if the person who would notice it is
  // wrong never sees it, and source comments do not reach the dashboard.
  it("appends the unverified-unit caveat to both watch-time metrics", () => {
    const capabilities = new InstagramAdapter({} as never).describeCapabilities();

    for (const id of WATCH_TIME_IDS) {
      const semantics = capabilities.metrics[id]?.semantics ?? "";
      expect(semantics).toContain(metricDefinition(id).semantics);
      expect(semantics).toMatch(/does not document/i);
      expect(semantics).toMatch(/millisecond/i);
      expect(semantics).toMatch(/unverified/i);
    }
  });

  // The caveat is Instagram's alone; the catalog is shared by all three
  // providers, so YouTube and TikTok must not inherit it.
  it("leaves the shared catalog and every other metric untouched", () => {
    const capabilities = new InstagramAdapter({} as never).describeCapabilities();

    for (const id of WATCH_TIME_IDS) {
      expect(metricDefinition(id).semantics).not.toMatch(/millisecond/i);
    }
    expect(capabilities.metrics.views?.semantics).toBe(metricDefinition("views").semantics);
    expect(capabilities.metrics.reach?.semantics).toBe(metricDefinition("reach").semantics);
  });
});

describe("Instagram content type", () => {
  // A photo post stored as `instagram_reel` is a false statement in persisted
  // data. Both other connectors use a neutral bucket asserting nothing about
  // format: `youtube_video`, `tiktok_video`.
  it("stores a non-Reels item under a neutral bucket, not as a reel", async () => {
    const payload = await new InstagramAdapter(
      client({
        media: [
          media({ id: "photo-1", media_product_type: "FEED" }),
          media({ id: "story-1", media_product_type: "STORY" }),
          media({ id: "unknown-1", media_product_type: undefined }),
        ],
      }),
    ).syncAccount("token", account);

    for (const item of payload.content) {
      expect(item.contentType).toBe("instagram_media");
    }
  });

  it("stores a Reel under the shared short bucket", async () => {
    const payload = await new InstagramAdapter(
      client({ media: [media({ media_product_type: "REELS" })] }),
    ).syncAccount("token", account);

    expect(payload.content[0]!.contentType).toBe("short");
  });

  it("declares exactly the content types it writes", () => {
    const capabilities = new InstagramAdapter({} as never).describeCapabilities();

    expect(capabilities.contentTypes).toEqual(["short", "instagram_media"]);
  });
});
