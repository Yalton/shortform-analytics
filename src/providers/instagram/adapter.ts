import { displayLabel, isMetricId, metricDefinition, type MetricId } from "../../domain/metric-catalog.js";
import { deriveMetrics } from "../../domain/metrics.js";
import type {
  ClassificationStatus,
  NormalizedMetrics,
  ProviderAccount,
  ProviderAdapter,
  ProviderCapabilities,
  ProviderContent,
  ProviderSyncPayload,
} from "../types.js";
import {
  type InstagramInsights,
  type InstagramMedia,
  type InstagramUser,
  InstagramApiClient,
} from "./api.js";

/**
 * Meta does not document the units of `ig_reels_avg_watch_time` or
 * `ig_reels_video_view_total_time`. The reference page says only "The average
 * amount of time spent playing the reel". Third-party sources consistently
 * report milliseconds, and that is the assumption encoded here.
 *
 * UNVERIFIED. Correct this one constant if a live connection proves otherwise;
 * every watch-time conversion in this adapter routes through it.
 */
export const INSTAGRAM_WATCH_TIME_UNIT_MS = 1000;

/**
 * The unit caveat, repeated where the dashboard can show it. The capability
 * `semantics` string is the only channel that reaches a reader of the UI; a
 * comment on {@link INSTAGRAM_WATCH_TIME_UNIT_MS} reaches only a reader of
 * this file, and the person best placed to notice the assumption is wrong is
 * the one looking at the number.
 *
 * Appended in this adapter, never in src/domain/metric-catalog.ts: those
 * definitions are shared by all three providers and this caveat is
 * Instagram's alone.
 */
const WATCH_TIME_UNIT_CAVEAT =
  " Meta does not document the unit of Instagram's watch-time figures; milliseconds is " +
  "assumed here, so this value is unverified until a live connection confirms it.";

/** The metrics derived from the undocumented watch-time unit. */
const WATCH_TIME_METRIC_IDS: ReadonlySet<MetricId> = new Set<MetricId>([
  "watchTimeMinutes",
  "averageWatchTimeSeconds",
]);

/** Instagram states a Reel outright, so classification is not an inference. */
export const INSTAGRAM_CLASSIFICATION_SOURCE = "instagram_media_product_type";

const REELS_PRODUCT_TYPE = "REELS";

/**
 * The bucket for anything not classified short: a photo, a story, a carousel,
 * an ad. Deliberately neutral about format, the way `youtube_video` and
 * `tiktok_video` are -- calling a photo post a reel would be a false statement
 * in persisted data, the same class of error as reporting a metric the
 * provider never supplied.
 */
const INSTAGRAM_CONTENT_TYPE = "instagram_media";

/** Provider-only insight names surfaced verbatim on nativeMetrics when present. */
const NATIVE_ONLY_INSIGHT_KEYS = [
  "total_interactions",
  "reels_skip_rate",
  "reposts",
  "crossposted_views",
  "facebook_views",
] as const;

export class InstagramAdapter implements ProviderAdapter {
  readonly provider = "instagram" as const;

  constructor(private readonly client: InstagramApiClient) {}

  describeCapabilities(): ProviderCapabilities {
    const availability: Record<MetricId, boolean> = {
      views: true,
      likes: true,
      comments: true,
      shares: true,
      saves: true,
      reach: true,
      watchTimeMinutes: true,
      averageWatchTimeSeconds: true,
      averageViewedPercentage: false,
      followersGained: false,
      engagementRate: true,
      viewsPerDay: true,
      likesPerThousandViews: true,
      posts: true,
      engagedViews: false,
      stayShare: false,
    };

    const metrics: ProviderCapabilities["metrics"] = {};
    for (const [id, available] of Object.entries(availability)) {
      if (!isMetricId(id)) continue;
      const definition = metricDefinition(id);
      metrics[id] = {
        label: displayLabel(id, "Instagram"),
        available,
        semantics: WATCH_TIME_METRIC_IDS.has(id)
          ? `${definition.semantics}${WATCH_TIME_UNIT_CAVEAT}`
          : definition.semantics,
      };
    }

    return {
      contentTypes: ["short", INSTAGRAM_CONTENT_TYPE],
      metrics,
      accountMetrics: {
        audience: {
          label: "Followers",
          available: true,
          semantics: "Current provider-reported follower count.",
        },
      },
    };
  }

  async listAccounts(accessToken: string): Promise<ProviderAccount[]> {
    const user = await this.client.fetchUser(accessToken);
    if (!user) return [];
    const account = normalizeUser(user);
    return account ? [account] : [];
  }

  /**
   * No comment ingestion here (bead sfa-dpg): Graph API comment reads on media
   * require a comment-management permission this connector's token does not
   * carry — the OAuth flow only requests instagram_business_basic and
   * instagram_business_manage_insights. Granting that permission would mean
   * new scopes and Meta app review, which the bead approval does not cover.
   * Instagram comments therefore never appear in `list_comments`.
   */
  async syncAccount(
    accessToken: string,
    account: ProviderAccount,
  ): Promise<ProviderSyncPayload> {
    const media = await this.client.fetchMedia(accessToken, account.providerUserId);

    // Sequential, one media at a time. The insights endpoint takes a single
    // media id, so there is nothing to batch the way YouTube batches fifty
    // video ids per call; issuing every request at once instead would put a
    // few hundred simultaneous calls (each retrying up to three times) against
    // Meta's platform rate limit, which is how an account earns a 429. This
    // mirrors the sequential shape of the other two connectors.
    const validContent: ProviderContent[] = [];
    for (const item of media.items) {
      // Only a Reel has ig_reels_* insights. Meta answers an unavailable
      // metric on this endpoint with an error envelope rather than by omitting
      // the key, so asking for the Reels metric set on a photo post fails the
      // whole sync -- permanently, on every attempt, for one photo in the
      // account. Every metric this request would supply is inapplicable to a
      // non-Reel anyway, so not asking loses nothing: those metrics stay null.
      const insights = isReel(item) ? await this.client.fetchInsights(accessToken, item.id) : {};
      const normalized = normalizeMedia(item, insights);
      if (normalized) validContent.push(normalized);
    }

    return {
      account,
      content: validContent,
      pagesProcessed: media.pagesProcessed,
      accountMetrics: {
        followers: account.followerCount,
        channelWatchTimeMinutes: null,
        totalLikes: null,
        totalViews: null,
        contentCount: validContent.length,
        nativeMetrics: {},
      },
      analyticsDegraded: false,
    };
  }
}

function normalizeUser(user: InstagramUser): ProviderAccount | null {
  if (!user.id) return null;
  return {
    provider: "instagram",
    externalId: user.id,
    providerUserId: user.id,
    displayName: user.name ?? user.username ?? user.id,
    handle: user.username ?? null,
    profileUrl: user.username
      ? `https://www.instagram.com/${user.username}`
      : "https://www.instagram.com/",
    avatarUrl: user.profile_picture_url ?? null,
    // Instagram has no equivalent of a YouTube-style account category. This
    // field is a YouTube-shaped holdover on a now-generic type.
    accountType: "instagram_business_account",
    followerCount: parseCount(user.followers_count),
    // Instagram has no uploads-playlist concept. The column is NOT NULL, so
    // an empty string stands in — another YouTube-shaped field on this type.
    uploadsPlaylistId: "",
    nativeMetadata: user as Record<string, unknown>,
  };
}

/** Instagram states the product type outright; only REELS carries Reels insights. */
function isReel(media: InstagramMedia): boolean {
  return media.media_product_type === REELS_PRODUCT_TYPE;
}

function classify(media: InstagramMedia): {
  classificationStatus: ClassificationStatus;
  classificationSource: string | null;
} {
  const productType = media.media_product_type;
  if (productType === undefined) {
    return { classificationStatus: "unknown", classificationSource: null };
  }
  return {
    classificationStatus: isReel(media) ? "short" : "not_short",
    classificationSource: INSTAGRAM_CLASSIFICATION_SOURCE,
  };
}

// Read a value only when the key is present, so an absent metric stays null
// rather than becoming 0.
function readMetric(insights: InstagramInsights, key: string): number | null {
  const value = insights[key];
  return value === undefined ? null : value;
}

function toMinutes(totalMs: number | null): number | null {
  return totalMs === null ? null : totalMs / INSTAGRAM_WATCH_TIME_UNIT_MS / 60;
}

function toSeconds(averageMs: number | null): number | null {
  return averageMs === null ? null : averageMs / INSTAGRAM_WATCH_TIME_UNIT_MS;
}

function normalizeMedia(
  media: InstagramMedia,
  insights: InstagramInsights,
): ProviderContent | null {
  if (!media.id) return null;

  const { classificationStatus, classificationSource } = classify(media);

  const publishedAt = media.timestamp ? new Date(media.timestamp) : null;
  const validPublishedAt =
    publishedAt && !Number.isNaN(publishedAt.getTime()) ? publishedAt : null;

  const metrics: NormalizedMetrics = {
    views: readMetric(insights, "views"),
    engagedViews: null,
    likes: readMetric(insights, "likes"),
    comments: readMetric(insights, "comments"),
    shares: readMetric(insights, "shares"),
    saves: readMetric(insights, "saved"),
    reach: readMetric(insights, "reach"),
    watchTimeMinutes: toMinutes(readMetric(insights, "ig_reels_video_view_total_time")),
    averageWatchTimeSeconds: toSeconds(readMetric(insights, "ig_reels_avg_watch_time")),
    // Instagram exposes no duration on the media object or the user node,
    // so there is no denominator. Null, never zero.
    averageViewedPercentage: null,
    followersGained: null,
  };

  const derived = deriveMetrics({
    views: metrics.views,
    likes: metrics.likes,
    comments: metrics.comments,
    shares: metrics.shares,
    publishedAt: validPublishedAt,
  });

  const nativeMetrics: Record<string, unknown> = {
    engagementRate: derived.engagementRate,
    viewsPerDay: derived.viewsPerDay,
  };
  for (const key of NATIVE_ONLY_INSIGHT_KEYS) {
    const value = insights[key];
    if (value !== undefined) nativeMetrics[key] = value;
  }

  return {
    externalId: media.id,
    contentType: classificationStatus === "short" ? "short" : INSTAGRAM_CONTENT_TYPE,
    classificationStatus,
    classificationSource,
    title: media.caption ?? null,
    permalink: media.permalink ?? "",
    thumbnailUrl: media.thumbnail_url ?? media.media_url ?? null,
    publishedAt: validPublishedAt,
    // Instagram exposes no duration field anywhere, so there is no value to
    // record here — null, not derived or estimated.
    durationSeconds: null,
    metrics,
    providerMetricAt: null,
    nativeMetrics,
    nativeMetadata: media as Record<string, unknown>,
  };
}

function parseCount(value: number | undefined): number | null {
  if (value === undefined) return null;
  return Number.isFinite(value) && value >= 0 ? value : null;
}
