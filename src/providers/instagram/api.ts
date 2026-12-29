import { ProviderError, classifyProviderStatus, type ProviderErrorCategory } from "../../domain/errors.js";

const GRAPH_BASE = "https://graph.instagram.com";
const DEFAULT_MAX_ATTEMPTS = 3;

const USER_FIELDS = [
  "id",
  "username",
  "name",
  "profile_picture_url",
  "followers_count",
  "media_count",
] as const;

const MEDIA_FIELDS = [
  "id",
  "media_product_type",
  "media_type",
  "caption",
  "permalink",
  "thumbnail_url",
  "media_url",
  "timestamp",
  "like_count",
  "comments_count",
] as const;

/**
 * Reels insight metrics. `plays` and `impressions` are deprecated for media
 * created after 2024-07-02 and return an error rather than a number, so they
 * are never requested. Instagram exposes no duration, so no metric here can
 * produce an average viewed percentage.
 *
 * These metrics exist for a Reel only. The Graph API answers an unavailable
 * metric with an error envelope rather than by omitting the key, so callers
 * must not send this list for anything but a Reel -- see InstagramAdapter.
 *
 * Exported so the mock definition serves exactly this set and the tests assert
 * against it: one list, in one place, with no copy to drift from it.
 */
export const REELS_METRICS = [
  "views",
  "likes",
  "comments",
  "shares",
  "saved",
  "reach",
  "total_interactions",
  "ig_reels_avg_watch_time",
  "ig_reels_video_view_total_time",
  "reels_skip_rate",
] as const;

export type InstagramFetcher = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export type InstagramUser = {
  id: string;
  username?: string;
  name?: string;
  profile_picture_url?: string;
  followers_count?: number;
  media_count?: number;
};

export type InstagramMedia = {
  id: string;
  media_product_type?: string;
  media_type?: string;
  caption?: string;
  permalink?: string;
  thumbnail_url?: string;
  media_url?: string;
  timestamp?: string;
  like_count?: number;
  comments_count?: number;
};

export type InstagramMediaPage = { items: InstagramMedia[]; pagesProcessed: number };

export type InstagramInsights = Record<string, number>;

type InstagramErrorEnvelope = {
  message?: string;
  type?: string;
  code?: number;
  error_subcode?: number;
  is_transient?: boolean;
  fbtrace_id?: string;
};

type InstagramPaging = {
  cursors?: { after?: string; before?: string };
  next?: string;
  previous?: string;
};

type InstagramListResponse<T> = { data?: T[]; paging?: InstagramPaging; error?: InstagramErrorEnvelope };

type InstagramInsightsResponse = {
  data?: Array<{ name?: string; values?: Array<{ value?: number }> }>;
  error?: InstagramErrorEnvelope;
};

type InstagramUserResponse = InstagramUser & { error?: InstagramErrorEnvelope };

function isAuthEnvelopeError(error: InstagramErrorEnvelope): boolean {
  return error.code === 190 || error.error_subcode === 460 || error.error_subcode === 463;
}

/**
 * The access token travels as a query parameter on every Graph request
 * (Instagram's own convention), so error messages must never echo the
 * request URL or any part of it -- only the numeric code and subcode.
 *
 * Any non-auth Graph error falls back to "temporary" (never a permanent-
 * sounding category): an unrecognized or app-level error code should not be
 * treated as permanently broken, mirroring TikTok's classifyTikTokErrorCode
 * fallback in src/providers/tiktok/api.ts. Meta's own transience signal
 * (`is_transient`), when present, is folded into the message for
 * diagnostics -- it agrees with, and never overrides, that fallback.
 */
function toProviderError(error: InstagramErrorEnvelope): ProviderError {
  const category: ProviderErrorCategory = isAuthEnvelopeError(error) ? "authentication" : "temporary";
  const transience = error.is_transient === true ? ", transient" : "";
  return new ProviderError(
    category,
    `Instagram API error (code ${error.code ?? "unknown"}, subcode ${error.error_subcode ?? "none"}${transience})`,
  );
}

export class InstagramApiClient {
  private readonly fetcher: InstagramFetcher;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly maxAttempts: number;

  constructor(
    fetcher: InstagramFetcher = globalThis.fetch.bind(globalThis),
    options: {
      sleep?: (milliseconds: number) => Promise<void>;
      maxAttempts?: number;
    } = {},
  ) {
    this.fetcher = fetcher;
    this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  }

  async fetchUser(accessToken: string): Promise<InstagramUser | null> {
    const response = await this.requestJson<InstagramUserResponse>("/me", {
      access_token: accessToken,
      fields: USER_FIELDS.join(","),
    });
    if (response.id === undefined) return null;
    return response;
  }

  async fetchMedia(accessToken: string, userId: string): Promise<InstagramMediaPage> {
    const items: InstagramMedia[] = [];
    let after: string | undefined;
    let pagesProcessed = 0;

    for (;;) {
      const response = await this.requestJson<InstagramListResponse<InstagramMedia>>(
        `/${userId}/media`,
        {
          access_token: accessToken,
          fields: MEDIA_FIELDS.join(","),
          ...(after === undefined ? {} : { after }),
        },
      );
      pagesProcessed += 1;
      items.push(...(response.data ?? []));

      if (!response.paging?.next) break;
      const nextCursor = response.paging.cursors?.after;
      if (nextCursor === undefined || nextCursor === after) break;
      after = nextCursor;
    }

    return { items, pagesProcessed };
  }

  async fetchInsights(accessToken: string, mediaId: string): Promise<InstagramInsights> {
    const response = await this.requestJson<InstagramInsightsResponse>(`/${mediaId}/insights`, {
      access_token: accessToken,
      metric: REELS_METRICS.join(","),
    });

    const insights: InstagramInsights = {};
    for (const entry of response.data ?? []) {
      const name = entry.name;
      const value = entry.values?.[0]?.value;
      if (name === undefined || value === undefined) continue;
      insights[name] = value;
    }
    return insights;
  }

  private async requestJson<T extends { error?: InstagramErrorEnvelope }>(
    path: string,
    params: Record<string, string>,
  ): Promise<T> {
    const url = new URL(`${GRAPH_BASE}${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);

    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      let response: Response;
      try {
        response = await this.fetcher(url, {
          method: "GET",
          headers: { Accept: "application/json" },
        });
      } catch {
        if (attempt < this.maxAttempts) {
          await this.sleep(250 * 2 ** (attempt - 1));
          continue;
        }
        throw new ProviderError("temporary", "Instagram request failed");
      }

      let parsed: T | undefined;
      try {
        parsed = (await response.json()) as T;
      } catch {
        parsed = undefined;
      }

      const envelopeError =
        parsed !== undefined && parsed !== null && typeof parsed === "object" ? parsed.error : undefined;

      // An auth failure is authoritative and final regardless of HTTP status
      // or attempts remaining: retrying an expired/invalid token cannot
      // succeed, so this check must run before status-based retry logic
      // ever sees the response.
      if (envelopeError && isAuthEnvelopeError(envelopeError)) {
        throw toProviderError(envelopeError);
      }

      if (!response.ok) {
        const category = classifyProviderStatus(response.status);
        if ((category === "rate_limit" || category === "temporary") && attempt < this.maxAttempts) {
          await this.sleep(250 * 2 ** (attempt - 1));
          continue;
        }
        throw new ProviderError(category, "Instagram request was not successful", response.status);
      }

      // The response is 2xx but the envelope still carries a non-auth
      // error. There is no HTTP status signal to classify or retry from
      // here, so this is a final, non-retried failure classified from the
      // envelope alone.
      if (envelopeError) {
        throw toProviderError(envelopeError);
      }

      if (parsed === undefined || typeof parsed !== "object" || parsed === null) {
        throw new ProviderError("malformed_response", "Instagram returned a malformed response body");
      }

      return parsed;
    }

    throw new ProviderError("temporary", "Instagram request failed");
  }
}
