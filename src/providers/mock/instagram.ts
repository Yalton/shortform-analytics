import { REELS_METRICS } from "../instagram/api.js";
import type { MockRequest, ProviderMockDefinition } from "./types.js";
import { MOCK_ID_PREFIX } from "./tiktok.js";

export { MOCK_ID_PREFIX };

/** The single account this definition ever serves. */
export const MOCK_INSTAGRAM_USER_ID = "mock-instagram-account";

/** The account display name, so the dashboard itself says the data is fabricated. */
export const MOCK_INSTAGRAM_DISPLAY_NAME = "Instagram (mock data)";

/** Drift clock zero: elapsed hours for the growth function are measured from here. */
export const MOCK_ORIGIN_ISO = "2026-08-01T00:00:00.000Z";

const ORIGIN_MS = new Date(MOCK_ORIGIN_ISO).getTime();
const HOUR_MS = 60 * 60 * 1000;

// graph.instagram.com serves /me, /{id}/media and /{id}/insights (api.ts),
// plus the long-lived exchange and refresh endpoints (oauth.ts).
const GRAPH_ORIGIN = "https://graph.instagram.com";
// api.instagram.com serves only the authorization-code exchange (oauth.ts).
const API_ORIGIN = "https://api.instagram.com";

const MEDIA_PAGE_SIZE = 8;

/** Opaque pagination token for the second (and final) media page. */
const MEDIA_PAGE_CURSOR = `${MOCK_ID_PREFIX}instagram-media-cursor-2`;

/**
 * The mock serves exactly the metric names the real client requests -- the
 * client's own list, imported rather than copied, so the two cannot drift.
 */
type ReelsMetricName = (typeof REELS_METRICS)[number];

/**
 * Per-index hourly growth rate, expressed in thousandths of `baseViews` per
 * elapsed hour. Increasing in `index` only so media drift apart rather than
 * in lockstep -- not tied to the wall-clock hour in any way, so it stays
 * monotonic no matter how `now` moves. Mirrors src/providers/mock/tiktok.ts.
 */
function hourlyGrowthRatePerMille(index: number): number {
  return 4 + index;
}

/**
 * Grows `baseViews` by a deterministic, monotonic function of the whole
 * hours elapsed since {@link MOCK_ORIGIN_ISO}. Integer arithmetic and
 * `Math.floor` throughout keep the result a whole number and guarantee the
 * growth term never decreases as `now` moves forward.
 */
export function mockInstagramViewCount(baseViews: number, index: number, now: Date): number {
  const elapsedMs = now.getTime() - ORIGIN_MS;
  const elapsedHours = elapsedMs > 0 ? Math.floor(elapsedMs / HOUR_MS) : 0;
  const rate = hourlyGrowthRatePerMille(index);
  const growth = Math.floor((baseViews * rate * elapsedHours) / 1000);
  return baseViews + growth;
}

type MediaSeed = {
  index: number;
  id: string;
  baseViews: number;
  mediaProductType: "REELS" | "FEED";
  caption: string;
  /** Days before the drift origin that this item was "published". */
  publishOffsetDays: number;
};

// Twelve seeds: ten Reels and two ordinary feed posts, so both
// classification branches appear. `baseViews` spans roughly two orders of
// magnitude so the mean sits well above the median once drift is applied,
// and `publishOffsetDays` spreads the items across several months.
const MEDIA_SEEDS: MediaSeed[] = [
  { index: 0, id: mediaId(0), baseViews: 340, mediaProductType: "FEED", caption: "Mock storefront photo", publishOffsetDays: 150 },
  { index: 1, id: mediaId(1), baseViews: 560, mediaProductType: "FEED", caption: "Mock team photo", publishOffsetDays: 120 },
  { index: 2, id: mediaId(2), baseViews: 890, mediaProductType: "REELS", caption: "Mock quick tip #1", publishOffsetDays: 100 },
  { index: 3, id: mediaId(3), baseViews: 1180, mediaProductType: "REELS", caption: "Mock behind the scenes", publishOffsetDays: 85 },
  { index: 4, id: mediaId(4), baseViews: 1540, mediaProductType: "REELS", caption: "Mock tutorial clip", publishOffsetDays: 70 },
  { index: 5, id: mediaId(5), baseViews: 1990, mediaProductType: "REELS", caption: "Mock trend reaction", publishOffsetDays: 58 },
  { index: 6, id: mediaId(6), baseViews: 2430, mediaProductType: "REELS", caption: "Mock daily reel", publishOffsetDays: 45 },
  { index: 7, id: mediaId(7), baseViews: 2980, mediaProductType: "REELS", caption: "Mock product demo", publishOffsetDays: 33 },
  { index: 8, id: mediaId(8), baseViews: 3550, mediaProductType: "REELS", caption: "Mock Q&A clip", publishOffsetDays: 21 },
  { index: 9, id: mediaId(9), baseViews: 4300, mediaProductType: "REELS", caption: "Mock challenge attempt", publishOffsetDays: 14 },
  { index: 10, id: mediaId(10), baseViews: 17800, mediaProductType: "REELS", caption: "Mock recap compilation", publishOffsetDays: 6 },
  { index: 11, id: mediaId(11), baseViews: 48200, mediaProductType: "REELS", caption: "Mock viral moment", publishOffsetDays: 2 },
];

function mediaId(index: number): string {
  return `${MOCK_ID_PREFIX}instagram-media-${index}`;
}

function toMediaPayload(seed: MediaSeed): Record<string, unknown> {
  const publishedAtMs = ORIGIN_MS - seed.publishOffsetDays * 24 * HOUR_MS;

  return {
    id: seed.id,
    media_product_type: seed.mediaProductType,
    media_type: seed.mediaProductType === "REELS" ? "VIDEO" : "IMAGE",
    caption: seed.caption,
    permalink: `https://www.instagram.com/p/${seed.id}/`,
    thumbnail_url: `https://mock.instagram.local/thumbnails/${seed.id}.jpg`,
    media_url: `https://mock.instagram.local/media/${seed.id}.mp4`,
    timestamp: new Date(publishedAtMs).toISOString(),
    like_count: Math.floor(seed.baseViews * 0.05),
    comments_count: Math.floor(seed.baseViews * 0.01),
  };
}

/**
 * Meta's error code for a metric that does not exist for the media being
 * queried. Deliberately not 190/460/463, so the client classifies it the way
 * it classifies a real one: a non-auth Graph failure, never a token problem.
 */
const UNSUPPORTED_METRIC_ERROR_CODE = 100;

/**
 * The Reels insight metrics exist only for a Reel. On the real endpoint an
 * unavailable metric comes back as an error envelope rather than as an omitted
 * key -- the same behaviour that makes `impressions` an error rather than a
 * number -- so a single non-Reel in an account fails the entire request.
 *
 * Serving the Reels metric set for a FEED seed anyway would make this mock
 * strictly more permissive than the API in precisely the place that matters,
 * and no test running against it could ever catch a blanket insights call.
 */
function unsupportedMetricError(seed: MediaSeed): Record<string, unknown> {
  return {
    error: {
      message:
        `(#${UNSUPPORTED_METRIC_ERROR_CODE}) The requested metrics are not available for ` +
        `media_product_type ${seed.mediaProductType}`,
      type: "OAuthException",
      code: UNSUPPORTED_METRIC_ERROR_CODE,
      error_subcode: 2_108_006,
      is_transient: false,
      fbtrace_id: `${MOCK_ID_PREFIX}instagram-fbtrace`,
    },
  };
}

function insightsFor(seed: MediaSeed, now: Date): Record<string, unknown> {
  if (seed.mediaProductType !== "REELS") return unsupportedMetricError(seed);

  const views = mockInstagramViewCount(seed.baseViews, seed.index, now);
  const likes = Math.floor(views * 0.09);
  const comments = Math.floor(views * 0.012);
  const shares = Math.floor(views * 0.018);
  const saved = Math.floor(views * 0.015);
  const reach = Math.floor(views * 0.85);
  const totalInteractions = likes + comments + shares + saved;
  // Deterministic per-seed watch time, in milliseconds -- see
  // INSTAGRAM_WATCH_TIME_UNIT_MS in src/providers/instagram/adapter.ts.
  const avgWatchTimeMs = 4200 + seed.index * 150;
  const totalWatchTimeMs = avgWatchTimeMs * views;
  const skipRate = 0.12;

  const metricValues: Record<ReelsMetricName, number> = {
    views,
    likes,
    comments,
    shares,
    saved,
    reach,
    total_interactions: totalInteractions,
    ig_reels_avg_watch_time: avgWatchTimeMs,
    ig_reels_video_view_total_time: totalWatchTimeMs,
    reels_skip_rate: skipRate,
  };

  return {
    data: REELS_METRICS.map((name) => ({
      name,
      period: "lifetime",
      values: [{ value: metricValues[name] }],
    })),
  };
}

function handleUser(): Record<string, unknown> {
  return {
    id: MOCK_INSTAGRAM_USER_ID,
    username: "mock_instagram_creator",
    name: MOCK_INSTAGRAM_DISPLAY_NAME,
    profile_picture_url: "https://mock.instagram.local/avatar.png",
    followers_count: 84_200,
    media_count: MEDIA_SEEDS.length,
  };
}

/**
 * Paginates in two pages so the real client's cursor branch (the `after` /
 * `paging.next` loop in InstagramApiClient.fetchMedia) is genuinely
 * exercised, unlike the TikTok mock's twelve items, which fit in one page.
 */
function handleMediaList(request: MockRequest): Record<string, unknown> {
  const after = request.searchParams.get("after");
  const offset = after === MEDIA_PAGE_CURSOR ? MEDIA_PAGE_SIZE : 0;
  const page = MEDIA_SEEDS.slice(offset, offset + MEDIA_PAGE_SIZE);
  const isLastPage = offset + page.length >= MEDIA_SEEDS.length;

  const paging: Record<string, unknown> = {
    cursors: { after: MEDIA_PAGE_CURSOR },
  };
  if (!isLastPage) {
    paging.next = `${GRAPH_ORIGIN}/${MOCK_INSTAGRAM_USER_ID}/media?after=${MEDIA_PAGE_CURSOR}`;
  }

  return {
    data: page.map((seed) => toMediaPayload(seed)),
    paging,
  };
}

function handleTokenExchange(): Record<string, unknown> {
  return {
    access_token: `${MOCK_ID_PREFIX}instagram-access-token-short`,
    user_id: MOCK_INSTAGRAM_USER_ID,
    permissions: "instagram_business_basic,instagram_business_manage_insights",
  };
}

function handleLongLivedExchange(): Record<string, unknown> {
  return {
    access_token: `${MOCK_ID_PREFIX}instagram-access-token-long`,
    token_type: "bearer",
    expires_in: 60 * 24 * 60 * 60,
  };
}

function handleRefresh(): Record<string, unknown> {
  return {
    access_token: `${MOCK_ID_PREFIX}instagram-access-token-refreshed`,
    token_type: "bearer",
    expires_in: 60 * 24 * 60 * 60,
  };
}

export function createInstagramMockDefinition(): ProviderMockDefinition {
  const routes: ProviderMockDefinition["routes"] = {
    [`${GRAPH_ORIGIN}/me`]: handleUser,
    [`${GRAPH_ORIGIN}/${MOCK_INSTAGRAM_USER_ID}/media`]: handleMediaList,
    [`${GRAPH_ORIGIN}/access_token`]: handleLongLivedExchange,
    [`${GRAPH_ORIGIN}/refresh_access_token`]: handleRefresh,
    [`${API_ORIGIN}/oauth/access_token`]: handleTokenExchange,
  };
  for (const seed of MEDIA_SEEDS) {
    routes[`${GRAPH_ORIGIN}/${seed.id}/insights`] = (_request, now) => insightsFor(seed, now);
  }
  return { routes };
}
