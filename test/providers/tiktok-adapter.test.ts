import { describe, expect, it, vi } from "vitest";

import { ProviderError } from "../../src/domain/errors.js";
import type { TikTokApiClient } from "../../src/providers/tiktok/api.js";
import { TikTokAdapter } from "../../src/providers/tiktok/adapter.js";

const account = {
  provider: "tiktok" as const,
  externalId: "open-id-1",
  providerUserId: "open-id-1",
  displayName: "Test Creator",
  handle: null,
  profileUrl: "https://www.tiktok.com/@creator",
  avatarUrl: null,
  accountType: "tiktok_account",
  followerCount: 1234,
  uploadsPlaylistId: "",
  nativeMetadata: {},
};

function video(overrides: Record<string, unknown> = {}) {
  return {
    id: "video-1",
    create_time: 1756425600,
    duration: 30,
    view_count: 12000,
    like_count: 340,
    comment_count: 12,
    share_count: 8,
    share_url: "https://www.tiktok.com/@creator/video/video-1",
    cover_image_url: "https://cdn.example.test/cover-1.jpg",
    title: "First short",
    video_description: "A description",
    ...overrides,
  };
}

function clientReturning(videos: Array<Record<string, unknown>>): TikTokApiClient {
  return {
    fetchUserInfo: vi.fn().mockResolvedValue({
      open_id: "open-id-1",
      display_name: "Test Creator",
      avatar_url: null,
      follower_count: 1234,
    }),
    fetchVideos: vi.fn().mockResolvedValue({ items: videos, pagesProcessed: 1 }),
  } as unknown as TikTokApiClient;
}

describe("TikTok metric mapping", () => {
  it("maps the four public counters onto catalog metric names", async () => {
    const payload = await new TikTokAdapter(clientReturning([video()])).syncAccount(
      "token",
      account,
    );
    const metrics = payload.content[0]!.metrics;

    expect(metrics.views).toBe(12000);
    expect(metrics.likes).toBe(340);
    expect(metrics.comments).toBe(12);
    expect(metrics.shares).toBe(8);
  });

  it("reports metrics TikTok cannot supply as null, never zero", async () => {
    const payload = await new TikTokAdapter(clientReturning([video()])).syncAccount(
      "token",
      account,
    );
    const metrics = payload.content[0]!.metrics;

    expect(metrics.watchTimeMinutes).toBeNull();
    expect(metrics.averageWatchTimeSeconds).toBeNull();
    expect(metrics.averageViewedPercentage).toBeNull();
    expect(metrics.followersGained).toBeNull();
  });

  it("keeps a reported zero as a real zero", async () => {
    const payload = await new TikTokAdapter(
      clientReturning([video({ view_count: 0, like_count: 0, comment_count: 0, share_count: 0 })]),
    ).syncAccount("token", account);
    const metrics = payload.content[0]!.metrics;

    expect(metrics.views).toBe(0);
    expect(metrics.likes).toBe(0);
    expect(metrics.shares).toBe(0);
  });

  it("converts the epoch-seconds publish time into a date", async () => {
    const payload = await new TikTokAdapter(clientReturning([video()])).syncAccount(
      "token",
      account,
    );

    // NOTE: the task brief's fixture pairs create_time: 1756425600 with an
    // expected date of 2026-08-29, but that epoch-seconds value actually
    // converts to 2025-08-29T00:00:00.000Z (verified via `date -u -d
    // @1756425600`). The adapter's conversion (`new Date(create_time *
    // 1000)`) is correct per the brief's own instruction; the brief's
    // expected value was the error. Corrected here.
    expect(payload.content[0]!.publishedAt?.toISOString()).toBe("2025-08-29T00:00:00.000Z");
  });

  it("leaves a missing counter null rather than defaulting it to zero", async () => {
    const payload = await new TikTokAdapter(
      clientReturning([video({ view_count: undefined })]),
    ).syncAccount("token", account);

    expect(payload.content[0]!.metrics.views).toBeNull();
  });
});

describe("TikTok classification", () => {
  it("classifies a video under the boundary as short", async () => {
    const payload = await new TikTokAdapter(
      clientReturning([video({ duration: 179 })]),
    ).syncAccount("token", account);

    expect(payload.content[0]!.classificationStatus).toBe("short");
  });

  it("classifies a video exactly at the boundary as short", async () => {
    const payload = await new TikTokAdapter(
      clientReturning([video({ duration: 180 })]),
    ).syncAccount("token", account);

    expect(payload.content[0]!.classificationStatus).toBe("short");
  });

  it("classifies a video over the boundary as not short", async () => {
    const payload = await new TikTokAdapter(
      clientReturning([video({ duration: 181 })]),
    ).syncAccount("token", account);

    expect(payload.content[0]!.classificationStatus).toBe("not_short");
  });

  it("classifies a video with no duration as unknown rather than guessing", async () => {
    const payload = await new TikTokAdapter(
      clientReturning([video({ duration: undefined })]),
    ).syncAccount("token", account);

    expect(payload.content[0]!.classificationStatus).toBe("unknown");
  });

  it("records that the classification was inferred, not provider-confirmed", async () => {
    const payload = await new TikTokAdapter(
      clientReturning([video({ duration: 30 })]),
    ).syncAccount("token", account);

    expect(payload.content[0]!.classificationSource).toBe("tiktok_duration_heuristic");
  });

  it("records no classification source when the duration is unknown", async () => {
    const payload = await new TikTokAdapter(
      clientReturning([video({ duration: undefined })]),
    ).syncAccount("token", account);

    expect(payload.content[0]!.classificationSource).toBeNull();
  });
});

describe("TikTok capabilities", () => {
  it("reports the four supplied counters as available", () => {
    const capabilities = new TikTokAdapter({} as unknown as TikTokApiClient).describeCapabilities();

    expect(capabilities.metrics.views?.available).toBe(true);
    expect(capabilities.metrics.likes?.available).toBe(true);
    expect(capabilities.metrics.comments?.available).toBe(true);
    expect(capabilities.metrics.shares?.available).toBe(true);
  });

  it("reports retention and watch time as unavailable", () => {
    const capabilities = new TikTokAdapter({} as unknown as TikTokApiClient).describeCapabilities();

    expect(capabilities.metrics.watchTimeMinutes?.available).toBe(false);
    expect(capabilities.metrics.averageViewedPercentage?.available).toBe(false);
    expect(capabilities.metrics.averageWatchTimeSeconds?.available).toBe(false);
    expect(capabilities.metrics.followersGained?.available).toBe(false);
  });

  it("labels a native count with the platform and a normalized rate without it", () => {
    const capabilities = new TikTokAdapter({} as unknown as TikTokApiClient).describeCapabilities();

    expect(capabilities.metrics.views?.label).toBe("TikTok views");
    expect(capabilities.metrics.engagementRate?.label).toBe("Engagement rate");
  });

  it("advertises its audience capability", () => {
    const capabilities = new TikTokAdapter({} as unknown as TikTokApiClient).describeCapabilities();

    expect(capabilities.accountMetrics?.audience).toEqual({
      label: "Followers",
      available: true,
      semantics: "Current provider-reported follower count.",
    });
  });
});

describe("TikTok account listing", () => {
  it("returns one account built from the user info", async () => {
    const accounts = await new TikTokAdapter(clientReturning([])).listAccounts("token");

    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.provider).toBe("tiktok");
    expect(accounts[0]?.externalId).toBe("open-id-1");
    expect(accounts[0]?.followerCount).toBe(1234);
  });

  it("returns no accounts when the user info is absent", async () => {
    const client = {
      fetchUserInfo: vi.fn().mockResolvedValue(null),
      fetchVideos: vi.fn(),
    } as unknown as TikTokApiClient;

    expect(await new TikTokAdapter(client).listAccounts("token")).toEqual([]);
  });

  it("propagates a provider error from the user info call", async () => {
    const client = {
      fetchUserInfo: vi.fn().mockRejectedValue(new ProviderError("authorization", "denied")),
      fetchVideos: vi.fn(),
    } as unknown as TikTokApiClient;

    await expect(new TikTokAdapter(client).listAccounts("token")).rejects.toBeInstanceOf(
      ProviderError,
    );
  });
});
