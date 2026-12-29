import { describe, expect, it } from "vitest";

import { createMockFetcher } from "../../src/providers/mock/fetcher.js";
import {
  MOCK_ID_PREFIX,
  MOCK_TIKTOK_DISPLAY_NAME,
  MOCK_TIKTOK_OPEN_ID,
  createTikTokMockDefinition,
  mockViewCount,
} from "../../src/providers/mock/tiktok.js";
import { TikTokApiClient } from "../../src/providers/tiktok/api.js";
import { TikTokAdapter } from "../../src/providers/tiktok/adapter.js";

const early = new Date("2026-08-29T00:00:00.000Z");
const later = new Date("2026-08-29T06:00:00.000Z");

function fetcherAt(instant: Date) {
  return createMockFetcher(createTikTokMockDefinition(), () => instant);
}

async function videoPage(instant: Date, cursor?: number) {
  const body = cursor === undefined ? { max_count: 20 } : { cursor, max_count: 20 };
  const response = await fetcherAt(instant)(
    "https://open.tiktokapis.com/v2/video/list/?fields=id,view_count",
    { method: "POST", body: JSON.stringify(body) },
  );
  return (await response.json()) as {
    data: { videos: Array<Record<string, unknown>>; cursor?: number; has_more: boolean };
    error: { code: string };
  };
}

// These three literals are a contract with the operator's database, not an
// implementation detail: the documented cleanup `DELETE ... LIKE 'mock-%'`
// and the "(mock data)" label the dashboard shows both depend on the exact
// strings. Asserting them against the constants they define would let a
// rename pass silently, so they are pinned to literals here.
describe("mock tagging contract", () => {
  it("pins the mock account open id", () => {
    expect(MOCK_TIKTOK_OPEN_ID).toBe("mock-tiktok-account");
  });

  it("pins the mock id prefix the documented cleanup deletes by", () => {
    expect(MOCK_ID_PREFIX).toBe("mock-");
  });

  it("pins the mock account display name", () => {
    expect(MOCK_TIKTOK_DISPLAY_NAME).toBe("TikTok (mock data)");
  });
});

describe("mock drift", () => {
  it("is deterministic for a given instant", () => {
    expect(mockViewCount(1000, 0, early)).toBe(mockViewCount(1000, 0, early));
  });

  it("grows as time passes", () => {
    expect(mockViewCount(1000, 0, later)).toBeGreaterThan(mockViewCount(1000, 0, early));
  });

  it("never goes backwards between two ordered instants", () => {
    for (let index = 0; index < 12; index += 1) {
      expect(mockViewCount(1000, index, later)).toBeGreaterThanOrEqual(
        mockViewCount(1000, index, early),
      );
    }
  });

  it("returns a whole number, since counters are integers", () => {
    expect(Number.isInteger(mockViewCount(1000, 3, later))).toBe(true);
  });
});

describe("mock user info", () => {
  it("returns an ok envelope with the tagged account", async () => {
    const response = await fetcherAt(early)(
      "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name",
      { method: "POST", body: "{}" },
    );
    const parsed = (await response.json()) as {
      data: { user: Record<string, unknown> };
      error: { code: string };
    };

    expect(parsed.error.code).toBe("ok");
    expect(parsed.data.user.open_id).toBe(MOCK_TIKTOK_OPEN_ID);
    expect(parsed.data.user.display_name).toBe(MOCK_TIKTOK_DISPLAY_NAME);
    expect(typeof parsed.data.user.follower_count).toBe("number");
  });
});

describe("mock video list", () => {
  it("returns an ok envelope", async () => {
    expect((await videoPage(early)).error.code).toBe("ok");
  });

  it("never returns more than the client's page cap", async () => {
    expect((await videoPage(early)).data.videos.length).toBeLessThanOrEqual(20);
  });

  it("paginates until has_more is false and yields twelve videos overall", async () => {
    const ids: unknown[] = [];
    let cursor: number | undefined;
    let guard = 0;

    for (;;) {
      const page = await videoPage(early, cursor);
      ids.push(...page.data.videos.map((video) => video.id));
      guard += 1;
      if (!page.data.has_more || page.data.cursor === undefined || guard > 5) break;
      cursor = page.data.cursor;
    }

    expect(ids).toHaveLength(12);
    expect(new Set(ids).size).toBe(12);
  });

  it("reports no more pages when an empty page is requested, so the client cannot loop", async () => {
    const response = await fetcherAt(early)(
      "https://open.tiktokapis.com/v2/video/list/?fields=id,view_count",
      { method: "POST", body: JSON.stringify({ max_count: 0 }) },
    );
    const parsed = (await response.json()) as {
      data: { videos: unknown[]; cursor: number; has_more: boolean };
    };

    expect(parsed.data.videos).toHaveLength(0);
    expect(parsed.data.has_more).toBe(false);
  });

  it("prefixes every video id so mock rows are identifiable", async () => {
    const page = await videoPage(early);

    for (const video of page.data.videos) {
      expect(String(video.id).startsWith(MOCK_ID_PREFIX)).toBe(true);
    }
  });

  it("includes videos on both sides of the 180-second classification boundary", async () => {
    const page = await videoPage(early);
    const durations = page.data.videos.map((video) => Number(video.duration));

    expect(durations.some((duration) => duration <= 180)).toBe(true);
    expect(durations.some((duration) => duration > 180)).toBe(true);
  });

  it("spreads view counts widely enough that median and mean differ", async () => {
    const page = await videoPage(early);
    const views = page.data.videos.map((video) => Number(video.view_count)).sort((a, b) => a - b);
    const mean = views.reduce((total, value) => total + value, 0) / views.length;
    const middle = Math.floor(views.length / 2);
    const median =
      views.length % 2 === 1
        ? (views[middle] as number)
        : ((views[middle - 1] as number) + (views[middle] as number)) / 2;

    expect(Math.abs(mean - median)).toBeGreaterThan(median * 0.1);
  });

  it("supplies every field the real client requests", async () => {
    const page = await videoPage(early);
    const video = page.data.videos[0] as Record<string, unknown>;

    for (const field of [
      "id",
      "create_time",
      "duration",
      "view_count",
      "like_count",
      "comment_count",
      "share_count",
      "share_url",
      "cover_image_url",
      "title",
      "video_description",
    ]) {
      expect(video[field]).toBeDefined();
    }
  });
});

describe("mock token exchange", () => {
  it("returns a token payload for an authorization code grant", async () => {
    const response = await fetcherAt(early)("https://open.tiktokapis.com/v2/oauth/token/", {
      method: "POST",
      body: new URLSearchParams({ grant_type: "authorization_code", code: "mock" }).toString(),
    });
    const parsed = (await response.json()) as Record<string, unknown>;

    expect(parsed.access_token).toBeDefined();
    expect(parsed.refresh_token).toBeDefined();
    expect(parsed.open_id).toBe(MOCK_TIKTOK_OPEN_ID);
    expect(String(parsed.scope)).toContain(",");
  });

  it("returns a rotated refresh token for a refresh grant", async () => {
    const response = await fetcherAt(early)("https://open.tiktokapis.com/v2/oauth/token/", {
      method: "POST",
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: "old" }).toString(),
    });
    const parsed = (await response.json()) as Record<string, unknown>;

    expect(parsed.access_token).toBeDefined();
    expect(parsed.refresh_token).toBeDefined();
  });
});

describe("the real TikTok client accepts the mock", () => {
  function realStack(instant: Date) {
    const fetcher = createMockFetcher(createTikTokMockDefinition(), () => instant);
    return new TikTokAdapter(new TikTokApiClient(fetcher));
  }

  it("lists one tagged account through the real adapter", async () => {
    const accounts = await realStack(early).listAccounts("mock-token");

    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.provider).toBe("tiktok");
    expect(accounts[0]?.externalId).toBe(MOCK_TIKTOK_OPEN_ID);
  });

  it("syncs twelve content items through the real adapter", async () => {
    const adapter = realStack(early);
    const account = (await adapter.listAccounts("mock-token"))[0]!;

    const payload = await adapter.syncAccount("mock-token", account);

    expect(payload.content).toHaveLength(12);
    expect(payload.analyticsDegraded).toBe(false);
  });

  it("classifies both short and long content from the mock durations", async () => {
    const adapter = realStack(early);
    const account = (await adapter.listAccounts("mock-token"))[0]!;

    const payload = await adapter.syncAccount("mock-token", account);
    const statuses = new Set(payload.content.map((item) => item.classificationStatus));

    expect(statuses.has("short")).toBe(true);
    expect(statuses.has("not_short")).toBe(true);
  });

  it("populates the four metrics TikTok supplies", async () => {
    const adapter = realStack(early);
    const account = (await adapter.listAccounts("mock-token"))[0]!;

    const metrics = (await adapter.syncAccount("mock-token", account)).content[0]!.metrics;

    expect(typeof metrics.views).toBe("number");
    expect(typeof metrics.likes).toBe("number");
    expect(typeof metrics.comments).toBe("number");
    expect(typeof metrics.shares).toBe("number");
  });

  it("leaves the four metrics TikTok cannot supply null, not zero", async () => {
    const adapter = realStack(early);
    const account = (await adapter.listAccounts("mock-token"))[0]!;

    const metrics = (await adapter.syncAccount("mock-token", account)).content[0]!.metrics;

    expect(metrics.watchTimeMinutes).toBeNull();
    expect(metrics.averageWatchTimeSeconds).toBeNull();
    expect(metrics.averageViewedPercentage).toBeNull();
    expect(metrics.followersGained).toBeNull();
  });

  it("produces higher view counts at a later instant, which is what makes trends visible", async () => {
    const accountEarly = (await realStack(early).listAccounts("mock-token"))[0]!;
    const first = await realStack(early).syncAccount("mock-token", accountEarly);
    const second = await realStack(later).syncAccount("mock-token", accountEarly);

    const firstViews = first.content[0]!.metrics.views as number;
    const secondViews = second.content[0]!.metrics.views as number;
    expect(secondViews).toBeGreaterThan(firstViews);
  });
});
