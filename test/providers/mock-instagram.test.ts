import { describe, expect, it } from "vitest";

import { createMockFetcher } from "../../src/providers/mock/fetcher.js";
import {
  MOCK_ID_PREFIX,
  MOCK_INSTAGRAM_DISPLAY_NAME,
  MOCK_INSTAGRAM_USER_ID,
  createInstagramMockDefinition,
  mockInstagramViewCount,
} from "../../src/providers/mock/instagram.js";
import { InstagramApiClient, REELS_METRICS } from "../../src/providers/instagram/api.js";
import { InstagramAdapter } from "../../src/providers/instagram/adapter.js";
import { ProviderError } from "../../src/domain/errors.js";

/** A Reels seed and a non-Reels seed, by the ids the mock definition builds. */
const REEL_MEDIA_ID = "mock-instagram-media-2";
const NON_REEL_MEDIA_ID = "mock-instagram-media-0";

const early = new Date("2026-08-29T00:00:00.000Z");
const later = new Date("2026-08-29T06:00:00.000Z");

function fetcherAt(instant: Date) {
  return createMockFetcher(createInstagramMockDefinition(), () => instant);
}

type MediaListResponse = {
  data: Array<Record<string, unknown>>;
  paging: { cursors?: { after?: string }; next?: string };
};

async function mediaPage(instant: Date, after?: string): Promise<MediaListResponse> {
  const url = new URL(`https://graph.instagram.com/${MOCK_INSTAGRAM_USER_ID}/media`);
  url.searchParams.set("access_token", "mock-token");
  url.searchParams.set("fields", "id,media_product_type");
  if (after !== undefined) url.searchParams.set("after", after);

  const response = await fetcherAt(instant)(url);
  return (await response.json()) as MediaListResponse;
}

async function fetchAllMedia(instant: Date): Promise<Array<Record<string, unknown>>> {
  const items: Array<Record<string, unknown>> = [];
  let after: string | undefined;
  let guard = 0;

  for (;;) {
    const page = await mediaPage(instant, after);
    items.push(...page.data);
    guard += 1;
    if (!page.paging.next || guard > 5) break;
    after = page.paging.cursors?.after;
  }

  return items;
}

// These three literals are a contract with the operator's database, not an
// implementation detail: the documented cleanup `DELETE ... LIKE 'mock-%'`
// and the "(mock data)" label the dashboard shows both depend on the exact
// strings. Asserting them against the constants they define would let a
// rename pass silently, so they are pinned to literals here.
describe("mock tagging contract", () => {
  it("pins the mock account id", () => {
    expect(MOCK_INSTAGRAM_USER_ID).toBe("mock-instagram-account");
  });

  it("pins the mock id prefix the documented cleanup deletes by", () => {
    expect(MOCK_ID_PREFIX).toBe("mock-");
  });

  it("pins the mock account display name", () => {
    expect(MOCK_INSTAGRAM_DISPLAY_NAME).toBe("Instagram (mock data)");
  });

  it("prefixes every media id so mock rows are identifiable", async () => {
    const items = await fetchAllMedia(early);

    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(String(item.id).startsWith(MOCK_ID_PREFIX)).toBe(true);
    }
  });
});

describe("mock drift", () => {
  // Pinned to literals rather than compared with itself: a self-comparison
  // fails only if the function reads a clock or randomness, and says nothing
  // about the value. `early` is 672 whole hours after MOCK_ORIGIN_ISO, and
  // index 0 grows at 4 parts per thousand of baseViews per hour.
  it("returns a pinned value for a pinned instant and index", () => {
    expect(mockInstagramViewCount(1000, 0, early)).toBe(3688);
    expect(mockInstagramViewCount(1000, 3, early)).toBe(5704);
  });

  it("never runs backwards before the drift origin", () => {
    const beforeOrigin = new Date("2026-07-01T00:00:00.000Z");

    expect(mockInstagramViewCount(1000, 0, beforeOrigin)).toBe(1000);
  });

  it("grows as time passes", () => {
    expect(mockInstagramViewCount(1000, 0, later)).toBeGreaterThan(
      mockInstagramViewCount(1000, 0, early),
    );
  });

  it("never goes backwards between two ordered instants", () => {
    for (let index = 0; index < 12; index += 1) {
      expect(mockInstagramViewCount(1000, index, later)).toBeGreaterThanOrEqual(
        mockInstagramViewCount(1000, index, early),
      );
    }
  });

  it("returns a whole number, since counters are integers", () => {
    expect(Number.isInteger(mockInstagramViewCount(1000, 3, later))).toBe(true);
  });

  it("never decreases across a run of closely spaced instants", () => {
    // Guards against a sine/cosine/hour-modulus formula, which would
    // eventually turn over within a short run of hourly samples.
    let previous = mockInstagramViewCount(5000, 7, new Date(early.getTime()));
    for (let hour = 1; hour <= 48; hour += 1) {
      const current = mockInstagramViewCount(5000, 7, new Date(early.getTime() + hour * 60 * 60 * 1000));
      expect(current).toBeGreaterThanOrEqual(previous);
      previous = current;
    }
  });
});

describe("mock user info", () => {
  it("returns the tagged account with no error key", async () => {
    const response = await fetcherAt(early)(
      new URL(`https://graph.instagram.com/me?access_token=mock-token&fields=id,username`),
    );
    const parsed = (await response.json()) as Record<string, unknown>;

    expect(parsed.error).toBeUndefined();
    expect(parsed.id).toBe(MOCK_INSTAGRAM_USER_ID);
    expect(parsed.name).toBe(MOCK_INSTAGRAM_DISPLAY_NAME);
    expect(typeof parsed.followers_count).toBe("number");
  });
});

describe("mock media list", () => {
  it("answers with a data array and a paging object, no error key", async () => {
    const page = await mediaPage(early);

    expect(Array.isArray(page.data)).toBe(true);
    expect(typeof page.paging).toBe("object");
    expect((page as unknown as Record<string, unknown>).error).toBeUndefined();
  });

  it("paginates across at least two pages", async () => {
    const first = await mediaPage(early);
    expect(first.paging.next).toBeTruthy();
    expect(first.data.length).toBeLessThan(12);
  });

  it("terminates pagination at the absence of paging.next, yielding every item exactly once", async () => {
    const items = await fetchAllMedia(early);
    const ids = items.map((item) => item.id);

    expect(ids).toHaveLength(12);
    expect(new Set(ids).size).toBe(12);
  });

  it("has no paging.next on the final page", async () => {
    const first = await mediaPage(early);
    const cursor = first.paging.cursors?.after;
    expect(cursor).toBeDefined();

    const second = await mediaPage(early, cursor);
    expect(second.paging.next).toBeUndefined();
  });

  it("includes a mix of media_product_type values: at least ten REELS and two non-Reels", async () => {
    const items = await fetchAllMedia(early);
    const reels = items.filter((item) => item.media_product_type === "REELS");
    const nonReels = items.filter((item) => item.media_product_type !== "REELS");

    expect(reels.length).toBeGreaterThanOrEqual(10);
    expect(nonReels.length).toBeGreaterThanOrEqual(2);
  });
});

describe("mock insights", () => {
  // REELS_METRICS is the client's own list, imported rather than copied: the
  // mock serves it and these tests assert against it, so there is one source
  // and a third copy cannot drift out from under either.
  it("serves exactly what the real client requests, round-tripped through the client", async () => {
    const api = new InstagramApiClient(fetcherAt(early));

    const insights = await api.fetchInsights("mock-token", REEL_MEDIA_ID);

    expect(Object.keys(insights).sort()).toEqual([...REELS_METRICS].sort());
    for (const value of Object.values(insights)) expect(typeof value).toBe("number");
  });

  // The ig_reels_* metrics do not exist for a non-Reel, and Meta answers an
  // unavailable metric on this endpoint with an error envelope rather than by
  // omitting the key. A mock that served them anyway would be strictly more
  // permissive than the API in exactly the place a blanket insights call
  // breaks a real account, so no test could catch the regression.
  it("answers a non-Reels media with a Graph error envelope and no data", async () => {
    const url = new URL(
      `https://graph.instagram.com/${NON_REEL_MEDIA_ID}/insights?access_token=mock-token&metric=` +
        REELS_METRICS.join(","),
    );
    const response = await fetcherAt(early)(url);
    const parsed = (await response.json()) as {
      data?: unknown;
      error?: { code?: number; message?: string; type?: string };
    };

    expect(parsed.data).toBeUndefined();
    expect(parsed.error).toBeDefined();
    expect(typeof parsed.error?.code).toBe("number");
    expect(typeof parsed.error?.message).toBe("string");
  });

  it("makes the real client reject that envelope, so a blanket request cannot pass", async () => {
    const api = new InstagramApiClient(fetcherAt(early), { maxAttempts: 1 });

    const error = await api
      .fetchInsights("mock-token", NON_REEL_MEDIA_ID)
      .then(() => null)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as Error).message).not.toContain("mock-token");
    expect((error as Error).message).not.toContain("graph.instagram.com");
  });

  it("grows the views metric deterministically and monotonically with the instant", async () => {
    const url = new URL(
      `https://graph.instagram.com/${REEL_MEDIA_ID}/insights?access_token=mock-token&metric=views`,
    );
    const firstResponse = await fetcherAt(early)(url);
    const secondResponse = await fetcherAt(later)(url);
    const first = (await firstResponse.json()) as { data: Array<{ name: string; values: Array<{ value: number }> }> };
    const second = (await secondResponse.json()) as { data: Array<{ name: string; values: Array<{ value: number }> }> };

    const firstViews = first.data.find((entry) => entry.name === "views")?.values[0]?.value;
    const secondViews = second.data.find((entry) => entry.name === "views")?.values[0]?.value;

    expect(secondViews).toBeGreaterThan(firstViews as number);
  });
});

describe("mock token endpoints", () => {
  it("the authorization-code exchange returns no error key", async () => {
    const response = await fetcherAt(early)("https://api.instagram.com/oauth/access_token", {
      method: "POST",
      body: new URLSearchParams({ grant_type: "authorization_code", code: "mock" }).toString(),
    });
    const parsed = (await response.json()) as Record<string, unknown>;

    expect(parsed.error).toBeUndefined();
    expect(parsed.access_token).toBeDefined();
    expect(parsed.user_id).toBe(MOCK_INSTAGRAM_USER_ID);
  });

  it("the long-lived exchange returns a bearer token payload with no error key", async () => {
    const response = await fetcherAt(early)(
      "https://graph.instagram.com/access_token?grant_type=ig_exchange_token&client_secret=x&access_token=y",
    );
    const parsed = (await response.json()) as Record<string, unknown>;

    expect(parsed.error).toBeUndefined();
    expect(parsed.access_token).toBeDefined();
    expect(parsed.token_type).toBe("bearer");
    expect(typeof parsed.expires_in).toBe("number");
  });

  it("the refresh endpoint returns a bearer token payload with no error key", async () => {
    const response = await fetcherAt(early)(
      "https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=y",
    );
    const parsed = (await response.json()) as Record<string, unknown>;

    expect(parsed.error).toBeUndefined();
    expect(parsed.access_token).toBeDefined();
    expect(parsed.token_type).toBe("bearer");
  });
});

describe("the real Instagram client and adapter accept the mock", () => {
  function realStack(instant: Date) {
    const fetcher = createMockFetcher(createInstagramMockDefinition(), () => instant);
    return new InstagramAdapter(new InstagramApiClient(fetcher));
  }

  it("lists one tagged account through the real adapter", async () => {
    const accounts = await realStack(early).listAccounts("mock-token");

    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.provider).toBe("instagram");
    expect(accounts[0]?.externalId).toBe(MOCK_INSTAGRAM_USER_ID);
  });

  it("syncs twelve content items across two pages through the real adapter", async () => {
    const adapter = realStack(early);
    const account = (await adapter.listAccounts("mock-token"))[0]!;

    const payload = await adapter.syncAccount("mock-token", account);

    expect(payload.content).toHaveLength(12);
    expect(payload.pagesProcessed).toBe(2);
    expect(payload.analyticsDegraded).toBe(false);
  });

  it("classifies both short and non-short content from the mock media types", async () => {
    const adapter = realStack(early);
    const account = (await adapter.listAccounts("mock-token"))[0]!;

    const payload = await adapter.syncAccount("mock-token", account);
    const statuses = new Set(payload.content.map((item) => item.classificationStatus));

    expect(statuses.has("short")).toBe(true);
    expect(statuses.has("not_short")).toBe(true);
  });

  it("makes no insights request for a non-Reels item", async () => {
    const base = createMockFetcher(createInstagramMockDefinition(), () => early);
    const insightPaths: string[] = [];
    const fetcher = async (input: string | URL, init?: RequestInit) => {
      const url = new URL(input.toString());
      if (url.pathname.endsWith("/insights")) insightPaths.push(url.pathname);
      return base(input, init);
    };
    const adapter = new InstagramAdapter(new InstagramApiClient(fetcher));
    const account = (await adapter.listAccounts("mock-token"))[0]!;

    await adapter.syncAccount("mock-token", account);

    expect(insightPaths).toContain(`/${REEL_MEDIA_ID}/insights`);
    expect(insightPaths).not.toContain(`/${NON_REEL_MEDIA_ID}/insights`);
    expect(insightPaths).not.toContain("/mock-instagram-media-1/insights");
  });

  it("leaves a non-Reels item's metrics null rather than zero", async () => {
    const adapter = realStack(early);
    const account = (await adapter.listAccounts("mock-token"))[0]!;

    const payload = await adapter.syncAccount("mock-token", account);
    const nonReel = payload.content.find((item) => item.classificationStatus === "not_short")!;

    expect(nonReel.metrics.views).toBeNull();
    expect(nonReel.metrics.watchTimeMinutes).toBeNull();
    expect(nonReel.metrics.averageWatchTimeSeconds).toBeNull();
    expect(nonReel.metrics.views).not.toBe(0);
  });

  it("populates the metrics Instagram supplies and leaves the rest null, not zero", async () => {
    const adapter = realStack(early);
    const account = (await adapter.listAccounts("mock-token"))[0]!;

    const payload = await adapter.syncAccount("mock-token", account);
    const metrics = payload.content.find((item) => item.classificationStatus === "short")!.metrics;

    expect(typeof metrics.views).toBe("number");
    expect(typeof metrics.likes).toBe("number");
    expect(typeof metrics.comments).toBe("number");
    expect(typeof metrics.shares).toBe("number");
    expect(typeof metrics.saves).toBe("number");
    expect(typeof metrics.reach).toBe("number");
    expect(metrics.averageViewedPercentage).toBeNull();
    expect(metrics.followersGained).toBeNull();
  });

  it("produces higher view counts at a later instant, which is what makes trends visible", async () => {
    const accountEarly = (await realStack(early).listAccounts("mock-token"))[0]!;
    const first = await realStack(early).syncAccount("mock-token", accountEarly);
    const second = await realStack(later).syncAccount("mock-token", accountEarly);

    const reelViews = (payload: { content: Array<{ classificationStatus: string; metrics: { views: number | null } }> }) =>
      payload.content.find((item) => item.classificationStatus === "short")!.metrics.views as number;

    const firstViews = reelViews(first);
    const secondViews = reelViews(second);
    expect(secondViews).toBeGreaterThan(firstViews);
  });
});
