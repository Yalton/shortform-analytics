import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ProviderError } from "../../src/domain/errors.js";
import { YouTubeApiClient, MAX_COMMENT_PAGES } from "../../src/providers/youtube/api.js";

type FixtureFetch = ((
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>) & {
  videoRequestIds: string[][];
  requestUrls: string[];
  calls: number;
};

function fixture(name: string): unknown {
  return JSON.parse(
    readFileSync(join(process.cwd(), "test/fixtures/youtube", name), "utf8"),
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function fixtureFetch(): FixtureFetch {
  const fetcher = (async (input: string | URL): Promise<Response> => {
    const url = new URL(input.toString());
    fetcher.requestUrls.push(url.toString());
    if (url.pathname.endsWith("/channels")) {
      return jsonResponse(fixture("channels.json"));
    }
    if (url.pathname.endsWith("/playlistItems")) {
      return jsonResponse(
        url.searchParams.get("pageToken") === "page-2"
          ? fixture("playlist-page-2.json")
          : fixture("playlist-page-1.json"),
      );
    }
    if (url.pathname.endsWith("/videos")) {
      const ids = url.searchParams.get("id")?.split(",") ?? [];
      fetcher.videoRequestIds.push(ids);
      return jsonResponse(fixture("videos.json"));
    }
    throw new Error(`Unhandled fixture URL: ${url}`);
  }) as unknown as FixtureFetch;
  fetcher.videoRequestIds = [];
  fetcher.requestUrls = [];
  fetcher.calls = 0;
  return fetcher;
}

function sequenceFetch(responses: Response[]): FixtureFetch {
  const fetcher = (async (): Promise<Response> => {
    fetcher.calls += 1;
    const response = responses.shift();
    if (!response) {
      throw new Error("No fixture response left");
    }
    return response;
  }) as unknown as FixtureFetch;
  fetcher.videoRequestIds = [];
  fetcher.requestUrls = [];
  fetcher.calls = 0;
  return fetcher;
}

describe("YouTube API client", () => {
  it("fetches authorized channels through channels.list", async () => {
    const fetcher = fixtureFetch();
    const client = new YouTubeApiClient(fetcher);

    await expect(client.fetchChannels("access-token")).resolves.toHaveLength(1);

    const request = new URL(fetcher.requestUrls[0]!);
    expect(request.pathname).toBe("/youtube/v3/channels");
    expect(request.searchParams.get("mine")).toBe("true");
    expect(request.searchParams.get("part")).toBe("snippet,contentDetails,statistics");
  });

  it("fetches every upload page and batches video lookups", async () => {
    const fetcher = fixtureFetch();
    const client = new YouTubeApiClient(fetcher, {
      sleep: async () => undefined,
    });

    const result = await client.fetchUploads("access-token", "uploads-playlist");

    expect(result.items).toHaveLength(3);
    expect(result.pagesProcessed).toBe(2);
    expect(fetcher.videoRequestIds).toHaveLength(1);
    expect(fetcher.videoRequestIds[0]).toHaveLength(3);
  });

  it("splits video requests at the provider limit of 50 IDs", async () => {
    const requestedIds = Array.from({ length: 51 }, (_, index) => `video-${index}`);
    const fetcher = (async (input: string | URL): Promise<Response> => {
      const url = new URL(input.toString());
      const ids = url.searchParams.get("id")?.split(",") ?? [];
      fetcher.videoRequestIds.push(ids);
      return jsonResponse({ items: [] });
    }) as FixtureFetch;
    fetcher.videoRequestIds = [];
    fetcher.calls = 0;
    const client = new YouTubeApiClient(fetcher);

    await client.fetchVideos("access-token", requestedIds);

    expect(fetcher.videoRequestIds.map((ids) => ids.length)).toEqual([50, 1]);
  });

  it("chunks and paginates Analytics classification queries", async () => {
    const requestedIds = Array.from({ length: 501 }, (_, index) => `video-${index}`);
    const filterLengths: number[] = [];
    const startIndexes: number[] = [];
    const fetcher = (async (input: string | URL): Promise<Response> => {
      const url = new URL(input.toString());
      const ids = (url.searchParams.get("filters") ?? "").replace("video==", "").split(",");
      const startIndex = Number(url.searchParams.get("startIndex") ?? "1");
      filterLengths.push(ids.length);
      startIndexes.push(startIndex);
      const pageIds = ids.slice(startIndex - 1, startIndex - 1 + 200);
      return jsonResponse({
        columnHeaders: [{ name: "video" }, { name: "creatorContentType" }],
        rows: pageIds.map((id) => [id, "SHORTS"]),
      });
    }) as unknown as FixtureFetch;
    fetcher.videoRequestIds = [];
    fetcher.requestUrls = [];
    fetcher.calls = 0;
    const client = new YouTubeApiClient(fetcher);

    const result = await client.fetchCreatorContentTypes("access-token", "channel-1", requestedIds);

    expect(result).toHaveLength(501);
    expect(result.get("video-500")).toBe("SHORTS");
    expect(filterLengths).toEqual([500, 500, 500, 1]);
    expect(startIndexes).toEqual([1, 201, 401, 1]);
  });

  it("scopes every Analytics query to its requested channel", async () => {
    const analyticsIds: string[] = [];
    const client = new YouTubeApiClient(async (input) => {
      const url = new URL(input.toString());
      analyticsIds.push(url.searchParams.get("ids") ?? "");
      return jsonResponse({ columnHeaders: [], rows: [] });
    });

    for (const channelId of ["channel-a", "channel-b"]) {
      await client.fetchCreatorContentTypes("token", channelId, ["video-1"]);
      await client.fetchVideoMetrics("token", channelId, ["video-1"]);
      await client.fetchChannelMetrics("token", channelId);
    }

    expect(analyticsIds).toEqual([
      "channel==channel-a",
      "channel==channel-a",
      "channel==channel-a",
      "channel==channel-b",
      "channel==channel-b",
      "channel==channel-b",
    ]);
  });

  it("retries a rate limit and then succeeds", async () => {
    const fetcher = sequenceFetch([
      jsonResponse({ error: { message: "slow down" } }, 429),
      jsonResponse(fixture("videos.json")),
    ]);
    const client = new YouTubeApiClient(fetcher, {
      sleep: async () => undefined,
    });

    await expect(client.fetchVideos("token", ["video-1"])).resolves.toHaveLength(
      3,
    );
    expect(fetcher.calls).toBe(2);
  });
});

describe("video metrics", () => {
  it("maps analytics columns onto normalized metric fields", async () => {
    const requestUrls: string[] = [];
    const client = new YouTubeApiClient(async (input) => {
      requestUrls.push(input.toString());
      return jsonResponse(fixture("analytics-metrics.json"));
    });

    const metrics = await client.fetchVideoMetrics("token", "channel-1", ["video-1", "video-2"]);

    expect(metrics.get("video-1")).toEqual({
      shares: 4,
      watchTimeMinutes: 120,
      averageWatchTimeSeconds: 7,
      averageViewedPercentage: 62.5,
      followersGained: 3,
      engagedViews: 50,
    });

    const url = new URL(requestUrls[0]!);
    expect(url.searchParams.get("dimensions")).toBe("video");
    expect(url.searchParams.get("ids")).toBe("channel==channel-1");
    expect(url.searchParams.get("filters")).toBe("video==video-1,video-2");
    expect(url.searchParams.get("metrics")).toBe(
      "shares,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,engagedViews",
    );
  });

  it("keeps a provider zero as zero rather than treating it as missing", async () => {
    const client = new YouTubeApiClient(async () =>
      jsonResponse(fixture("analytics-metrics.json")),
    );

    const metrics = await client.fetchVideoMetrics("token", "channel-1", ["video-1", "video-2"]);

    expect(metrics.get("video-2")?.shares).toBe(0);
    expect(metrics.get("video-2")?.averageViewedPercentage).toBe(0);
  });

  it("returns null for a column the response omits", async () => {
    const client = new YouTubeApiClient(async () =>
      jsonResponse({
        columnHeaders: [
          { name: "video" },
          { name: "shares" },
        ],
        rows: [["video-1", 4]],
      }),
    );

    const metrics = await client.fetchVideoMetrics("token", "channel-1", ["video-1"]);

    expect(metrics.get("video-1")).toEqual({
      shares: 4,
      watchTimeMinutes: null,
      averageWatchTimeSeconds: null,
      averageViewedPercentage: null,
      followersGained: null,
      engagedViews: null,
    });
  });

  it("paginates with startIndex until a short page arrives", async () => {
    const startIndexes: string[] = [];
    let call = 0;
    const client = new YouTubeApiClient(async (input) => {
      startIndexes.push(new URL(input.toString()).searchParams.get("startIndex") ?? "");
      call += 1;
      if (call === 1) {
        const full = fixture("analytics-metrics.json") as { rows: unknown[][] };
        return jsonResponse({
          ...full,
          rows: Array.from({ length: 200 }, (_, index) => [
            `video-${index}`,
            1,
            1,
            1,
            1,
            1,
          ]),
        });
      }
      return jsonResponse(fixture("analytics-metrics-page-2.json"));
    });

    const metrics = await client.fetchVideoMetrics("token", "channel-1", ["video-1"]);

    expect(startIndexes).toEqual(["1", "201"]);
    expect(metrics.get("video-3")?.followersGained).toBe(12);
  });

  it("returns an empty map without calling the API for no video ids", async () => {
    let called = false;
    const client = new YouTubeApiClient(async () => {
      called = true;
      return jsonResponse({});
    });

    const metrics = await client.fetchVideoMetrics("token", "channel-1", []);

    expect(metrics.size).toBe(0);
    expect(called).toBe(false);
  });
});

describe("comment threads", () => {
  function threadFixture(ids: string[]) {
    return {
      items: ids.map((id) => ({
        kind: "youtube#commentThread",
        snippet: {
          topLevelComment: {
            id,
            snippet: {
              authorDisplayName: ` commenter ${id} `,
              textDisplay: `Text of ${id}`,
              publishedAt: "2026-12-01T12:00:00Z",
              likeCount: 3,
            },
          },
        },
      })),
    };
  }

  it("fetches comment threads through commentThreads.list with pagination", async () => {
    const requestUrls: string[] = [];
    const pageTokens: Array<string | null> = [];
    let call = 0;
    const client = new YouTubeApiClient(async (input) => {
      const url = new URL(input.toString());
      requestUrls.push(url.toString());
      pageTokens.push(url.searchParams.get("pageToken"));
      call += 1;
      return jsonResponse(
        call === 1
          ? { ...threadFixture(["comment-1"]), nextPageToken: "page-2" }
          : threadFixture(["comment-2"]),
      );
    });

    const comments = await client.fetchVideoComments("token", "video-1");

    expect(comments).toEqual([
      {
        id: "comment-1",
        authorDisplayName: " commenter comment-1 ",
        textDisplay: "Text of comment-1",
        publishedAt: "2026-12-01T12:00:00Z",
        likeCount: 3,
      },
      {
        id: "comment-2",
        authorDisplayName: " commenter comment-2 ",
        textDisplay: "Text of comment-2",
        publishedAt: "2026-12-01T12:00:00Z",
        likeCount: 3,
      },
    ]);
    const request = new URL(requestUrls[0]!);
    expect(request.pathname).toBe("/youtube/v3/commentThreads");
    expect(request.searchParams.get("part")).toBe("snippet");
    expect(request.searchParams.get("videoId")).toBe("video-1");
    // Without an explicit textFormat the API defaults to html, which would
    // store markup instead of plain comment text.
    expect(request.searchParams.get("textFormat")).toBe("plainText");
    expect(pageTokens).toEqual([null, "page-2"]);
  });

  it("reads public comments with the API key in the X-Goog-Api-Key header, never in the URL or as OAuth (bead sfa-ezc)", async () => {
    const apiKey = "test-api-key-not-real";
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const client = new YouTubeApiClient(async (input, init) => {
      seen.push({ url: input.toString(), headers: { ...(init?.headers as Record<string, string>) } });
      return jsonResponse(threadFixture(["comment-1"]));
    }, { apiKey });

    const comments = await client.fetchVideoComments("oauth-token", "video-1");

    expect(comments.map((comment) => comment.id)).toEqual(["comment-1"]);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.headers["X-Goog-Api-Key"]).toBe(apiKey);
    expect(seen[0]!.headers.Authorization).toBeUndefined();
    expect(seen[0]!.url).not.toContain(apiKey);
    expect(new URL(seen[0]!.url).searchParams.has("key")).toBe(false);
  });

  it("keeps the API key out of the error when Google refuses it", async () => {
    const apiKey = "test-api-key-not-real";
    const client = new YouTubeApiClient(
      async () => jsonResponse({ error: { code: 403, message: `API key ${apiKey} is not valid`, errors: [{ reason: "forbidden" }] } }, 403),
      { apiKey, sleep: async () => undefined, maxAttempts: 1 },
    );

    const error = await client.fetchVideoComments("oauth-token", "video-1").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderError);
    expect(JSON.stringify(error)).not.toContain(apiKey);
    expect(String((error as Error).message)).not.toContain(apiKey);
    expect(String((error as Error).stack)).not.toContain(apiKey);
  });

  it.each([
    [400, "badRequest", "API_KEY_INVALID"],
    [403, "forbidden", "API_KEY_SERVICE_BLOCKED"],
    [403, "accessNotConfigured", "SERVICE_DISABLED"],
  ])("reports Google's key-level reason for a %s %s refusal (%s)", async (status, legacyReason, infoReason) => {
    const client = new YouTubeApiClient(
      async () => jsonResponse({
        error: {
          code: status,
          message: "refused",
          errors: [{ reason: legacyReason }],
          details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: infoReason, domain: "googleapis.com" }],
        },
      }, status),
      { apiKey: "test-api-key-not-real", sleep: async () => undefined, maxAttempts: 1 },
    );

    const error = (await client.fetchVideoComments("oauth-token", "video-1").catch((caught: unknown) => caught)) as ProviderError;

    expect(error.reason).toBe(infoReason);
  });

  it("still uses the OAuth bearer for every other call when an API key is set", async () => {
    const headers: Array<Record<string, string>> = [];
    const client = new YouTubeApiClient(async (_input, init) => {
      headers.push({ ...(init?.headers as Record<string, string>) });
      return jsonResponse({ items: [] });
    }, { apiKey: "test-api-key-not-real" });

    await client.fetchChannels("oauth-token");

    expect(headers[0]!.Authorization).toBe("Bearer oauth-token");
    expect(headers[0]!["X-Goog-Api-Key"]).toBeUndefined();
  });

  it("bounds pagination per video so one Short cannot drain the quota", async () => {
    let call = 0;
    const client = new YouTubeApiClient(async () => {
      call += 1;
      // Every page claims there is another, simulating a very popular Short.
      return jsonResponse({
        ...threadFixture([`comment-${call}`]),
        nextPageToken: `page-${call + 1}`,
      });
    });

    const comments = await client.fetchVideoComments("token", "video-1");

    expect(call).toBe(MAX_COMMENT_PAGES);
    expect(comments).toHaveLength(MAX_COMMENT_PAGES);
    expect(comments.map((comment) => comment.id)).toEqual(
      Array.from({ length: MAX_COMMENT_PAGES }, (_, index) => `comment-${index + 1}`),
    );
  });

  it("skips threads without a top-level comment id and tolerates missing fields", async () => {
    const client = new YouTubeApiClient(async () =>
      jsonResponse({
        items: [
          { snippet: {} },
          { snippet: { topLevelComment: { id: "comment-9" } } },
        ],
      }),
    );

    await expect(client.fetchVideoComments("token", "video-1")).resolves.toEqual([
      {
        id: "comment-9",
        authorDisplayName: null,
        textDisplay: "",
        publishedAt: null,
        likeCount: null,
      },
    ]);
  });

  it("raises a ProviderError when comments are disabled on the video", async () => {
    const client = new YouTubeApiClient(async () =>
      jsonResponse({ error: { message: "Comments are disabled" } }, 403),
      { sleep: async () => undefined, maxAttempts: 1 },
    );

    await expect(client.fetchVideoComments("token", "video-1")).rejects.toMatchObject({
      name: "ProviderError",
    });
  });

  it("carries YouTube's error reason on the ProviderError", async () => {
    const client = new YouTubeApiClient(async () =>
      jsonResponse({ error: { code: 403, errors: [{ reason: "commentsDisabled" }] } }, 403),
      { sleep: async () => undefined, maxAttempts: 1 },
    );

    await expect(client.fetchVideoComments("token", "video-1")).rejects.toMatchObject({
      category: "authorization",
      statusCode: 403,
      reason: "commentsDisabled",
    });
  });

  it("leaves the reason unset when the error body is not JSON", async () => {
    const client = new YouTubeApiClient(async () => new Response("<html>denied</html>", { status: 403 }), {
      sleep: async () => undefined,
      maxAttempts: 1,
    });

    await expect(client.fetchVideoComments("token", "video-1")).rejects.toMatchObject({
      statusCode: 403,
      reason: undefined,
    });
  });
});

describe("channel metrics", () => {
  it("aggregates every daily page of channel watch time", async () => {
    const startIndexes: string[] = [];
    let call = 0;
    const client = new YouTubeApiClient(async (input) => {
      const url = new URL(input.toString());
      startIndexes.push(url.searchParams.get("startIndex") ?? "");
      call += 1;
      return jsonResponse({
        columnHeaders: [{ name: "day" }, { name: "estimatedMinutesWatched" }],
        rows: call === 1
          ? Array.from({ length: 200 }, (_, index) => [`2026-01-${index + 1}`, 1])
          : [["2026-08-01", 25]],
      });
    });

    await expect(client.fetchChannelMetrics("token", "channel-1")).resolves.toEqual({ watchTimeMinutes: 225 });
    expect(startIndexes).toEqual(["1", "201"]);
  });
});
