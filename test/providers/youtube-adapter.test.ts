import { describe, expect, it, vi } from "vitest";

import { ProviderError } from "../../src/domain/errors.js";
import { YouTubeApiClient } from "../../src/providers/youtube/api.js";
import { YouTubeAdapter } from "../../src/providers/youtube/adapter.js";
import type { DashboardCapabilities } from "../../web/components/ContentTable.js";

const account = {
  provider: "youtube" as const,
  externalId: "channel-1",
  providerUserId: "channel-1",
  displayName: "Studio Channel",
  handle: "@studiochannel",
  profileUrl: "https://www.youtube.com/channel/channel-1",
  avatarUrl: null,
  accountType: "youtube_channel",
  followerCount: 12,
  uploadsPlaylistId: "uploads-1",
  nativeMetadata: {},
};

describe("YouTube adapter", () => {
  it("normalizes official metadata and leaves unproven classification unknown", async () => {
    const client = {
      fetchChannels: vi.fn().mockResolvedValue([
        {
          id: "channel-1",
          snippet: {
            title: "Studio Channel",
            customUrl: "@studiochannel",
            thumbnails: { high: { url: "https://img/channel.jpg" } },
          },
          contentDetails: { relatedPlaylists: { uploads: "uploads-1" } },
          statistics: { subscriberCount: "12" },
        },
      ]),
      fetchChannel: vi.fn().mockResolvedValue({ statistics: { subscriberCount: "12" } }),
      fetchUploads: vi.fn().mockResolvedValue({
        pagesProcessed: 1,
        items: [
          {
            id: "video-1",
            snippet: {
              title: "An official Short",
              publishedAt: "2026-08-20T00:00:00Z",
              thumbnails: { high: { url: "https://img/video.jpg" } },
            },
            contentDetails: { duration: "PT12S" },
            statistics: { viewCount: "0", likeCount: "0", commentCount: "2" },
          },
          {
            id: "video-2",
            snippet: {
              title: "Unclassified upload",
              publishedAt: "2026-08-21T00:00:00Z",
              thumbnails: {},
            },
            contentDetails: { duration: "PT20S" },
            statistics: { viewCount: "15" },
          },
        ],
      }),
      fetchCreatorContentTypes: vi.fn().mockResolvedValue(
        new Map([["video-1", "SHORTS"]]),
      ),
      fetchVideoMetrics: vi.fn().mockResolvedValue(new Map()),
    } as unknown as YouTubeApiClient;
    const adapter = new YouTubeAdapter(client);
    const [listedAccount] = await adapter.listAccounts("token");

    const payload = await adapter.syncAccount("token", listedAccount!);

    expect(payload.content[0]!.metrics.views).toBe(0);
    expect(payload.content[0]!.metrics.shares).toBeNull();
    expect(payload.content[0]!.classificationStatus).toBe("short");
    expect(payload.content[0]!.classificationSource).toBe(
      "youtube_analytics_creator_content_type",
    );
    expect(payload.content[1]!.classificationStatus).toBe("unknown");
    expect(payload.content[1]!.metrics.likes).toBeNull();
  });

  it("imports data when optional Analytics classification is unavailable", async () => {
    const client = {
      fetchChannel: vi.fn().mockResolvedValue({ statistics: { subscriberCount: "12" } }),
      fetchUploads: vi.fn().mockResolvedValue({
        pagesProcessed: 1,
        items: [{
          id: "video-1",
          snippet: { title: "Unclassified upload" },
          statistics: { viewCount: "15" },
        }],
      }),
      fetchCreatorContentTypes: vi.fn().mockRejectedValue(
        new ProviderError("authorization", "Analytics scope unavailable", 403),
      ),
      fetchVideoMetrics: vi.fn().mockResolvedValue(new Map()),
    } as unknown as YouTubeApiClient;
    const adapter = new YouTubeAdapter(client);

    const payload = await adapter.syncAccount("token", account);

    expect(payload.content).toHaveLength(1);
    expect(payload.content[0]!.classificationStatus).toBe("unknown");
    expect(payload.content[0]!.metrics.views).toBe(15);
  });

  it("refreshes subscriber count for every sync", async () => {
    const fetchChannel = vi
      .fn()
      .mockResolvedValueOnce({ statistics: { subscriberCount: "12" } })
      .mockResolvedValueOnce({ statistics: { subscriberCount: "34" } });
    const adapter = new YouTubeAdapter({
      fetchChannel,
      fetchUploads: vi.fn().mockResolvedValue({ pagesProcessed: 1, items: [] }),
      fetchCreatorContentTypes: vi.fn().mockResolvedValue(new Map()),
      fetchVideoMetrics: vi.fn().mockResolvedValue(new Map()),
    } as unknown as YouTubeApiClient);

    const first = await adapter.syncAccount("token", account);
    const second = await adapter.syncAccount("token", account);

    expect(first.account.followerCount).toBe(12);
    expect(second.account.followerCount).toBe(34);
    expect(fetchChannel).toHaveBeenNthCalledWith(1, "token", "channel-1");
    expect(fetchChannel).toHaveBeenNthCalledWith(2, "token", "channel-1");
  });

  it("keeps importing when Analytics is temporarily unavailable", async () => {
    const client = {
      fetchChannel: vi.fn().mockResolvedValue({ statistics: { subscriberCount: "12" } }),
      fetchUploads: vi.fn().mockResolvedValue({
        pagesProcessed: 1,
        items: [{ id: "video-1", statistics: { viewCount: "15" } }],
      }),
      fetchCreatorContentTypes: vi.fn().mockRejectedValue(
        new ProviderError("temporary", "Analytics is unavailable", 503),
      ),
      fetchVideoMetrics: vi.fn().mockResolvedValue(new Map()),
    } as unknown as YouTubeApiClient;
    const adapter = new YouTubeAdapter(client);

    const payload = await adapter.syncAccount("token", account);

    expect(payload.content[0]!.classificationStatus).toBe("unknown");
    expect(payload.content[0]!.metrics.views).toBe(15);
  });
});

describe("Short comment ingestion", () => {
  const shortVideo = { id: "video-1", snippet: { title: "A Short" }, statistics: { viewCount: "10" } };
  const longVideo = { id: "video-2", snippet: { title: "Long" }, statistics: { viewCount: "20" } };

  function adapterWith(clientOverrides: Record<string, unknown>) {
    return new YouTubeAdapter({
      fetchChannel: vi.fn().mockResolvedValue({ statistics: { subscriberCount: "12" } }),
      fetchUploads: vi.fn().mockResolvedValue({
        items: [shortVideo, longVideo],
        pagesProcessed: 1,
      }),
      fetchCreatorContentTypes: vi.fn().mockResolvedValue(new Map([["video-1", "SHORTS"]])),
      fetchVideoMetrics: vi.fn().mockResolvedValue(new Map()),
      ...clientOverrides,
    } as unknown as YouTubeApiClient);
  }

  it("ingests comment text for Shorts only, normalized onto the payload", async () => {
    const fetchVideoComments = vi.fn(async (_token: string, videoId: string) => [
      {
        id: `comment-${videoId}`,
        authorDisplayName: "A Viewer",
        textDisplay: `Nice ${videoId}`,
        publishedAt: "2026-12-01T00:00:00Z",
        likeCount: 7,
      },
    ]);

    const payload = await adapterWith({ fetchVideoComments }).syncAccount("token", account);

    expect(fetchVideoComments).toHaveBeenCalledTimes(1);
    expect(fetchVideoComments).toHaveBeenCalledWith("token", "video-1");
    expect(payload.comments).toEqual([
      {
        contentExternalId: "video-1",
        externalCommentId: "comment-video-1",
        authorDisplayName: "A Viewer",
        textDetail: "Nice video-1",
        publishedAt: new Date("2026-12-01T00:00:00Z"),
        likeCount: 7,
      },
    ]);
  });

  it("dedupes comments by id within one sync", async () => {
    const payload = await adapterWith({
      fetchVideoComments: vi.fn().mockResolvedValue([
        { id: "comment-1", authorDisplayName: "A", textDisplay: "one", publishedAt: null, likeCount: 0 },
        { id: "comment-1", authorDisplayName: "A", textDisplay: "one", publishedAt: null, likeCount: 0 },
      ]),
    }).syncAccount("token", account);

    expect(payload.comments).toHaveLength(1);
  });

  it("keeps the metric import when comment fetching fails for a video", async () => {
    const payload = await adapterWith({
      fetchVideoComments: vi.fn().mockRejectedValue(new ProviderError("temporary", "quota exhausted")),
    }).syncAccount("token", account);

    expect(payload.content).toHaveLength(2);
    expect(payload.comments).toEqual([]);
  });

  function adapterWithTwoShorts(fetchVideoComments: ReturnType<typeof vi.fn>) {
    return new YouTubeAdapter({
      fetchChannel: vi.fn().mockResolvedValue({ statistics: { subscriberCount: "12" } }),
      fetchUploads: vi.fn().mockResolvedValue({
        pagesProcessed: 1,
        items: [shortVideo, { ...longVideo, id: "video-3" }],
      }),
      fetchCreatorContentTypes: vi.fn().mockResolvedValue(
        new Map([["video-1", "SHORTS"], ["video-3", "SHORTS"]]),
      ),
      fetchVideoMetrics: vi.fn().mockResolvedValue(new Map()),
      fetchVideoComments,
    } as unknown as YouTubeApiClient);
  }

  it("stops fetching comments for the rest of the sync after a rate limit", async () => {
    const fetchVideoComments = vi
      .fn()
      .mockRejectedValue(new ProviderError("rate_limit", "slow down", 429));

    const payload = await adapterWithTwoShorts(fetchVideoComments).syncAccount("token", account);

    expect(fetchVideoComments).toHaveBeenCalledTimes(1);
    expect(payload.comments).toEqual([]);
    // The metric import still completed normally.
    expect(payload.content.map((item) => item.externalId)).toEqual(["video-1", "video-3"]);
  });

  it("stops fetching comments for the rest of the sync after a 401", async () => {
    const fetchVideoComments = vi
      .fn()
      .mockRejectedValue(new ProviderError("authentication", "token expired", 401));

    const payload = await adapterWithTwoShorts(fetchVideoComments).syncAccount("token", account);

    expect(fetchVideoComments).toHaveBeenCalledTimes(1);
    expect(payload.comments).toEqual([]);
  });

  it.each(["commentsDisabled", "videoNotFound", "forbidden", undefined])(
    "keeps fetching later Shorts after a per-video 403 (reason %s)",
    async (reason) => {
      const fetchVideoComments = vi
        .fn()
        .mockRejectedValueOnce(new ProviderError("authorization", "not allowed", 403, reason))
        .mockResolvedValueOnce([
          { id: "comment-3", authorDisplayName: "A", textDisplay: "hi", publishedAt: null, likeCount: 0 },
        ]);

      const payload = await adapterWithTwoShorts(fetchVideoComments).syncAccount("token", account);

      expect(fetchVideoComments).toHaveBeenCalledTimes(2);
      expect(payload.comments?.map((comment) => comment.externalCommentId)).toEqual(["comment-3"]);
    },
  );

  // End-to-end through the real API client with stubbed HTTP responses, so the
  // error.errors[0].reason parsing decides whether later Shorts are fetched.
  function adapterWithStubbedCommentHttp(commentResponse: (videoId: string) => Response) {
    const requestedVideoIds: string[] = [];
    const client = new YouTubeApiClient(
      async (input) => {
        const url = new URL(input.toString());
        const videoId = url.searchParams.get("videoId") ?? "";
        requestedVideoIds.push(videoId);
        return commentResponse(videoId);
      },
      { sleep: async () => undefined, maxAttempts: 1 },
    );
    Object.assign(client, {
      fetchChannel: vi.fn().mockResolvedValue({ statistics: { subscriberCount: "12" } }),
      fetchUploads: vi.fn().mockResolvedValue({
        pagesProcessed: 1,
        items: [shortVideo, { ...longVideo, id: "video-3" }],
      }),
      fetchCreatorContentTypes: vi.fn().mockResolvedValue(
        new Map([["video-1", "SHORTS"], ["video-3", "SHORTS"]]),
      ),
      fetchVideoMetrics: vi.fn().mockResolvedValue(new Map()),
      fetchChannelMetrics: vi.fn().mockResolvedValue({ watchTimeMinutes: null }),
    });
    return { adapter: new YouTubeAdapter(client), requestedVideoIds };
  }

  function youtubeError(status: number, reason: string): Response {
    return new Response(
      JSON.stringify({ error: { code: status, message: "denied", errors: [{ reason, domain: "youtube.commentThread" }] } }),
      { status, headers: { "content-type": "application/json" } },
    );
  }

  it("ingests the second Short's comments when the first has comments disabled (403)", async () => {
    const { adapter, requestedVideoIds } = adapterWithStubbedCommentHttp((videoId) =>
      videoId === "video-1"
        ? youtubeError(403, "commentsDisabled")
        : new Response(
            JSON.stringify({
              items: [
                {
                  snippet: {
                    topLevelComment: {
                      id: "comment-3",
                      snippet: {
                        authorDisplayName: "A Viewer",
                        textDisplay: "Second Short works",
                        publishedAt: "2026-12-10T00:00:00Z",
                        likeCount: 4,
                      },
                    },
                  },
                },
              ],
            }),
            { status: 200 },
          ),
    );

    const payload = await adapter.syncAccount("token", account);

    expect(requestedVideoIds).toEqual(["video-1", "video-3"]);
    expect(payload.comments).toEqual([
      {
        contentExternalId: "video-3",
        externalCommentId: "comment-3",
        authorDisplayName: "A Viewer",
        textDetail: "Second Short works",
        publishedAt: new Date("2026-12-10T00:00:00Z"),
        likeCount: 4,
      },
    ]);
  });

  // insufficientPermissions: the sign-in lacks the youtube.force-ssl scope
  // commentThreads.list needs (bead sfa-ezc), so every Short fails the same way.
  // keyInvalid / keyExpired / accessNotConfigured: the API key itself is
  // refused, so every Short would fail the same way.
  it.each(["quotaExceeded", "rateLimitExceeded", "insufficientPermissions", "keyInvalid", "keyExpired", "accessNotConfigured", "API_KEY_INVALID", "API_KEY_SERVICE_BLOCKED", "SERVICE_DISABLED"])(
    "stops fetching comments for the rest of the sync after a %s 403",
    async (reason) => {
      const { adapter, requestedVideoIds } = adapterWithStubbedCommentHttp(() => youtubeError(403, reason));

      const payload = await adapter.syncAccount("token", account);

      expect(requestedVideoIds).toEqual(["video-1"]);
      expect(payload.comments).toEqual([]);
      expect(payload.content.map((item) => item.externalId)).toEqual(["video-1", "video-3"]);
    },
  );

  it("stops fetching comments for the rest of the sync after an HTTP 401", async () => {
    const { adapter, requestedVideoIds } = adapterWithStubbedCommentHttp(() => youtubeError(401, "authError"));

    const payload = await adapter.syncAccount("token", account);

    expect(requestedVideoIds).toEqual(["video-1"]);
    expect(payload.comments).toEqual([]);
  });

  it("keeps fetching later Shorts after a per-video temporary error", async () => {
    const fetched: string[] = [];
    const fetchVideoComments = vi.fn(async (_token: string, videoId: string) => {
      fetched.push(videoId);
      if (videoId === "video-1") throw new ProviderError("temporary", "outage");
      return [
        {
          id: `comment-${videoId}`,
          authorDisplayName: "A Viewer",
          textDisplay: `Nice ${videoId}`,
          publishedAt: "2026-12-01T00:00:00Z",
          likeCount: 1,
        },
      ];
    });

    const payload = await adapterWithTwoShorts(fetchVideoComments).syncAccount("token", account);

    expect(fetched).toEqual(["video-1", "video-3"]);
    expect(payload.comments?.map((comment) => comment.contentExternalId)).toEqual(["video-3"]);
  });

  it("skips comment fetching entirely when the client predates the endpoint", async () => {
    const payload = await adapterWith({ fetchVideoComments: undefined }).syncAccount("token", account);

    expect(payload.comments).toEqual([]);
  });
});

describe("capabilities", () => {
  it("labels native metrics with the platform and normalized metrics without it", () => {
    const adapter = new YouTubeAdapter({} as unknown as YouTubeApiClient);
    const capabilities = adapter.describeCapabilities();

    expect(capabilities.metrics.views?.label).toBe("YouTube views");
    expect(capabilities.metrics.engagementRate?.label).toBe("Engagement rate");
  });

  it("reports the analytics-sourced metrics as available", () => {
    const adapter = new YouTubeAdapter({} as unknown as YouTubeApiClient);
    const capabilities = adapter.describeCapabilities();

    expect(capabilities.metrics.shares?.available).toBe(true);
    expect(capabilities.metrics.watchTimeMinutes?.available).toBe(true);
    expect(capabilities.metrics.averageViewedPercentage?.available).toBe(true);
  });

  it("carries the catalog semantics through to the capability entry", () => {
    const adapter = new YouTubeAdapter({} as unknown as YouTubeApiClient);
    const capabilities = adapter.describeCapabilities();

    expect(capabilities.metrics.views?.semantics.length).toBeGreaterThan(0);
  });

  it("advertises its audience capability", () => {
    const adapter = new YouTubeAdapter({} as unknown as YouTubeApiClient);
    const capabilities = adapter.describeCapabilities();

    expect(capabilities.accountMetrics?.audience).toEqual({
      label: "Subscribers",
      available: true,
      semantics: "Current provider-reported subscriber count.",
    });
  });

  it("advertises channel watch-time history", () => {
    const adapter = new YouTubeAdapter({} as unknown as YouTubeApiClient);

    expect(adapter.describeCapabilities().accountMetrics?.channelWatchTime).toMatchObject({
      available: true,
      semantics: expect.stringContaining("estimated minutes"),
    });
  });

  it("accepts legacy dashboard capability fixtures without account metrics", () => {
    const capabilities: DashboardCapabilities = {
      youtube: { contentTypes: ["short"], metrics: {} },
    };

    expect(capabilities.youtube?.accountMetrics).toBeUndefined();
  });
});

function videoResource(id: string) {
  return {
    id,
    snippet: { title: `Title ${id}`, publishedAt: "2026-08-27T00:00:00Z", thumbnails: {} },
    contentDetails: { duration: "PT30S" },
    statistics: { viewCount: "1000", likeCount: "10", commentCount: "5" },
  };
}

describe("analytics metric merge", () => {
  it("keeps non-Short videos and their analytics metrics", async () => {
    const adapter = new YouTubeAdapter({
      fetchChannel: vi.fn().mockResolvedValue({ statistics: { subscriberCount: "12" } }),
      fetchUploads: vi.fn().mockResolvedValue({ items: [videoResource("long-video")], pagesProcessed: 1 }),
      fetchCreatorContentTypes: vi.fn().mockResolvedValue(new Map([["long-video", "VIDEO_ON_DEMAND"]])),
      fetchVideoMetrics: vi.fn().mockResolvedValue(new Map([["long-video", {
        shares: null, watchTimeMinutes: 600, averageWatchTimeSeconds: 1800,
        averageViewedPercentage: 50, followersGained: 4, engagedViews: null,
      }]])),
      fetchChannelMetrics: vi.fn().mockResolvedValue({ watchTimeMinutes: 900 }),
    } as unknown as YouTubeApiClient);

    const payload = await adapter.syncAccount("token", account);

    expect(payload.content[0]).toMatchObject({
      contentType: "youtube_video",
      classificationStatus: "not_short",
      metrics: { watchTimeMinutes: 600, averageWatchTimeSeconds: 1800, averageViewedPercentage: 50, followersGained: 4 },
    });
    expect(payload.accountMetrics.channelWatchTimeMinutes).toBe(900);
  });

  it("copies analytics values onto the normalized metrics", async () => {
    const adapter = new YouTubeAdapter({
      fetchChannel: vi.fn().mockResolvedValue({ statistics: { subscriberCount: "12" } }),
      fetchUploads: vi.fn().mockResolvedValue({
        items: [videoResource("video-1")],
        pagesProcessed: 1,
      }),
      fetchCreatorContentTypes: vi.fn().mockResolvedValue(new Map([["video-1", "SHORTS"]])),
      fetchVideoMetrics: vi.fn().mockResolvedValue(
        new Map([
          [
            "video-1",
            {
              shares: 4,
              watchTimeMinutes: 120,
              averageWatchTimeSeconds: 7,
              averageViewedPercentage: 62.5,
              followersGained: 3,
              engagedViews: 50,
            },
          ],
        ]),
      ),
    } as unknown as YouTubeApiClient);

    const payload = await adapter.syncAccount("token", account);
    const metrics = payload.content[0]!.metrics;

    expect(metrics.shares).toBe(4);
    expect(metrics.watchTimeMinutes).toBe(120);
    expect(metrics.averageWatchTimeSeconds).toBe(7);
    expect(metrics.averageViewedPercentage).toBe(62.5);
    expect(metrics.followersGained).toBe(3);
    expect(metrics.engagedViews).toBe(50);
    expect(metrics.views).toBe(1000);
    expect(payload.analyticsDegraded).toBe(false);
  });

  it("completes the sync with null analytics metrics when analytics fails", async () => {
    const adapter = new YouTubeAdapter({
      fetchChannel: vi.fn().mockResolvedValue({ statistics: { subscriberCount: "12" } }),
      fetchUploads: vi.fn().mockResolvedValue({
        items: [videoResource("video-1")],
        pagesProcessed: 1,
      }),
      fetchCreatorContentTypes: vi.fn().mockResolvedValue(new Map([["video-1", "SHORTS"]])),
      fetchVideoMetrics: vi
        .fn()
        .mockRejectedValue(new ProviderError("temporary", "analytics unavailable")),
    } as unknown as YouTubeApiClient);

    const payload = await adapter.syncAccount("token", account);
    const metrics = payload.content[0]!.metrics;

    expect(metrics.views).toBe(1000);
    expect(metrics.shares).toBeNull();
    expect(metrics.averageViewedPercentage).toBeNull();
    expect(payload.analyticsDegraded).toBe(true);
  });

  it("leaves metrics null for a video analytics did not return", async () => {
    const adapter = new YouTubeAdapter({
      fetchChannel: vi.fn().mockResolvedValue({ statistics: { subscriberCount: "12" } }),
      fetchUploads: vi.fn().mockResolvedValue({
        items: [videoResource("video-1"), videoResource("video-2")],
        pagesProcessed: 1,
      }),
      fetchCreatorContentTypes: vi.fn().mockResolvedValue(new Map()),
      fetchVideoMetrics: vi.fn().mockResolvedValue(
        new Map([
          [
            "video-1",
            {
              shares: 4,
              watchTimeMinutes: 120,
              averageWatchTimeSeconds: 7,
              averageViewedPercentage: 62.5,
              followersGained: 3,
            },
          ],
        ]),
      ),
    } as unknown as YouTubeApiClient);

    const payload = await adapter.syncAccount("token", account);
    const second = payload.content.find((item) => item.externalId === "video-2");

    expect(second?.metrics.shares).toBeNull();
  });

  it("preserves a real reported zero instead of collapsing it to null", async () => {
    const adapter = new YouTubeAdapter({
      fetchChannel: vi.fn().mockResolvedValue({ statistics: { subscriberCount: "12" } }),
      fetchUploads: vi.fn().mockResolvedValue({
        items: [videoResource("video-1")],
        pagesProcessed: 1,
      }),
      fetchCreatorContentTypes: vi.fn().mockResolvedValue(new Map([["video-1", "SHORTS"]])),
      fetchVideoMetrics: vi.fn().mockResolvedValue(
        new Map([
          [
            "video-1",
            {
              shares: 0,
              watchTimeMinutes: 0,
              averageWatchTimeSeconds: 0,
              averageViewedPercentage: 0,
              followersGained: 0,
            },
          ],
        ]),
      ),
    } as unknown as YouTubeApiClient);

    const payload = await adapter.syncAccount("token", account);
    const metrics = payload.content[0]!.metrics;

    expect(metrics.shares).toBe(0);
    expect(metrics.watchTimeMinutes).toBe(0);
    expect(metrics.averageWatchTimeSeconds).toBe(0);
    expect(metrics.averageViewedPercentage).toBe(0);
    expect(metrics.followersGained).toBe(0);
  });
});
