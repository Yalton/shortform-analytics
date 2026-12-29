import type { MockRequest, ProviderMockDefinition } from "./types.js";

/** The single account this definition ever serves. */
export const MOCK_TIKTOK_OPEN_ID = "mock-tiktok-account";

/** The account display name, so the dashboard itself says the data is fabricated. */
export const MOCK_TIKTOK_DISPLAY_NAME = "TikTok (mock data)";

/** Every fabricated id carries this prefix so mock rows are identifiable. */
export const MOCK_ID_PREFIX = "mock-";

/**
 * Whether a provider id (connection user id or account external id) was
 * fabricated by mock mode. This is the only place that interprets the
 * `MOCK_ID_PREFIX` tag as meaning "fabricated".
 */
export function isMockProviderId(id: string): boolean {
  return id.startsWith(MOCK_ID_PREFIX);
}

/** Drift clock zero: elapsed hours for the growth function are measured from here. */
export const MOCK_ORIGIN_ISO = "2026-08-01T00:00:00.000Z";

const ORIGIN_MS = new Date(MOCK_ORIGIN_ISO).getTime();
const HOUR_MS = 60 * 60 * 1000;

const API_ORIGIN = "https://open.tiktokapis.com";
const MAX_VIDEO_PAGE_SIZE = 20;

const OK_ERROR = { code: "ok", message: "", log_id: "mock" } as const;

const SCOPES = ["user.info.basic", "user.info.stats", "video.list"] as const;

/**
 * Per-index hourly growth rate, expressed in thousandths of `baseViews` per
 * elapsed hour. Increasing in `index` only so videos drift apart rather than
 * in lockstep — not tied to the wall-clock hour in any way, so it stays
 * monotonic no matter how `now` moves.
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
export function mockViewCount(baseViews: number, index: number, now: Date): number {
  const elapsedMs = now.getTime() - ORIGIN_MS;
  const elapsedHours = elapsedMs > 0 ? Math.floor(elapsedMs / HOUR_MS) : 0;
  const rate = hourlyGrowthRatePerMille(index);
  const growth = Math.floor((baseViews * rate * elapsedHours) / 1000);
  return baseViews + growth;
}

type VideoSeed = {
  index: number;
  baseViews: number;
  durationSeconds: number;
  title: string;
  /** Days before the drift origin that this video was "published". */
  publishOffsetDays: number;
};

// Twelve seeds. Ten durations at or under the 180-second short-form
// boundary and two above it. `baseViews` spans roughly two orders of
// magnitude (a few hundreds, most low thousands, two in the tens of
// thousands) so the mean sits well above the median once drift is applied.
const VIDEO_SEEDS: VideoSeed[] = [
  { index: 0, baseViews: 380, durationSeconds: 15, title: "Mock quick tip #1", publishOffsetDays: 30 },
  { index: 1, baseViews: 420, durationSeconds: 28, title: "Mock quick tip #2", publishOffsetDays: 28 },
  { index: 2, baseViews: 610, durationSeconds: 45, title: "Mock behind the scenes", publishOffsetDays: 26 },
  { index: 3, baseViews: 1150, durationSeconds: 58, title: "Mock tutorial clip", publishOffsetDays: 24 },
  { index: 4, baseViews: 1480, durationSeconds: 72, title: "Mock trend reaction", publishOffsetDays: 21 },
  { index: 5, baseViews: 1820, durationSeconds: 90, title: "Mock daily vlog", publishOffsetDays: 19 },
  { index: 6, baseViews: 2100, durationSeconds: 112, title: "Mock product demo", publishOffsetDays: 16 },
  { index: 7, baseViews: 2450, durationSeconds: 140, title: "Mock Q&A clip", publishOffsetDays: 13 },
  { index: 8, baseViews: 2900, durationSeconds: 165, title: "Mock challenge attempt", publishOffsetDays: 10 },
  { index: 9, baseViews: 3300, durationSeconds: 180, title: "Mock recap compilation", publishOffsetDays: 7 },
  { index: 10, baseViews: 14500, durationSeconds: 210, title: "Mock long-form breakdown", publishOffsetDays: 4 },
  { index: 11, baseViews: 41000, durationSeconds: 300, title: "Mock viral moment", publishOffsetDays: 1 },
];

function videoId(index: number): string {
  return `${MOCK_ID_PREFIX}tiktok-video-${index}`;
}

function toVideoPayload(seed: VideoSeed, now: Date): Record<string, unknown> {
  const views = mockViewCount(seed.baseViews, seed.index, now);
  const likes = Math.floor(views * 0.08);
  const comments = Math.floor(views * 0.01);
  const shares = Math.floor(views * 0.02);
  const createTimeSeconds = Math.floor(
    (ORIGIN_MS - seed.publishOffsetDays * 24 * HOUR_MS) / 1000,
  );
  const id = videoId(seed.index);

  return {
    id,
    create_time: createTimeSeconds,
    duration: seed.durationSeconds,
    view_count: views,
    like_count: likes,
    comment_count: comments,
    share_count: shares,
    share_url: `https://www.tiktok.com/@${MOCK_TIKTOK_OPEN_ID}/video/${id}`,
    cover_image_url: `https://mock.tiktok.local/covers/${id}.jpg`,
    title: seed.title,
    video_description: seed.title,
  };
}

function parseJsonBody(body: string): Record<string, unknown> {
  if (!body) return {};
  try {
    const parsed: unknown = JSON.parse(body);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function handleUserInfo(): Record<string, unknown> {
  return {
    data: {
      user: {
        open_id: MOCK_TIKTOK_OPEN_ID,
        union_id: `${MOCK_ID_PREFIX}union-account`,
        display_name: MOCK_TIKTOK_DISPLAY_NAME,
        avatar_url: "https://mock.tiktok.local/avatar.png",
        follower_count: 128_400,
        video_count: VIDEO_SEEDS.length,
      },
    },
    error: OK_ERROR,
  };
}

function handleVideoList(request: MockRequest, now: Date): Record<string, unknown> {
  const body = parseJsonBody(request.body);
  const requestedMaxCount = typeof body.max_count === "number" ? body.max_count : MAX_VIDEO_PAGE_SIZE;
  const maxCount = Math.max(0, Math.min(requestedMaxCount, MAX_VIDEO_PAGE_SIZE));
  const cursor = typeof body.cursor === "number" ? body.cursor : 0;

  const page = VIDEO_SEEDS.slice(cursor, cursor + maxCount);
  const nextCursor = cursor + page.length;
  // An empty page must always terminate. `max_count: 0` would otherwise
  // return nothing while leaving `has_more` true and the cursor unmoved,
  // and the real client's fetch loop would never exit.
  const hasMore = page.length > 0 && nextCursor < VIDEO_SEEDS.length;

  return {
    data: {
      videos: page.map((seed) => toVideoPayload(seed, now)),
      cursor: nextCursor,
      has_more: hasMore,
    },
    error: OK_ERROR,
  };
}

function handleTokenExchange(request: MockRequest): Record<string, unknown> {
  const form = new URLSearchParams(request.body);
  const grantType = form.get("grant_type");
  const isRefresh = grantType === "refresh_token";

  return {
    access_token: isRefresh
      ? `${MOCK_ID_PREFIX}access-token-refreshed`
      : `${MOCK_ID_PREFIX}access-token`,
    refresh_token: isRefresh
      ? `${MOCK_ID_PREFIX}refresh-token-rotated`
      : `${MOCK_ID_PREFIX}refresh-token`,
    expires_in: 86_400,
    open_id: MOCK_TIKTOK_OPEN_ID,
    scope: SCOPES.join(","),
    token_type: "Bearer",
  };
}

export function createTikTokMockDefinition(): ProviderMockDefinition {
  return {
    routes: {
      [`${API_ORIGIN}/v2/user/info/`]: handleUserInfo,
      [`${API_ORIGIN}/v2/video/list/`]: handleVideoList,
      [`${API_ORIGIN}/v2/oauth/token/`]: handleTokenExchange,
    },
  };
}
