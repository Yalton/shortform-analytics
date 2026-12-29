import { ProviderError } from "../../domain/errors.js";
import { displayLabel, isMetricId, metricDefinition, type MetricId } from "../../domain/metric-catalog.js";
import { deriveMetrics } from "../../domain/metrics.js";
import type {
  ProviderAccount,
  ProviderAdapter,
  ProviderCapabilities,
  ProviderContent,
  ProviderContentComment,
  ProviderSyncPayload,
} from "../types.js";
import {
  type YouTubeChannelResource,
  type YouTubeVideoMetrics,
  type YouTubeVideoResource,
  YouTubeApiClient,
} from "./api.js";

const CLASSIFICATION_SOURCE = "youtube_analytics_creator_content_type";
/**
 * YouTube error reasons that are account-wide: every remaining Short would
 * fail the same way and keep spending quota. Other 403 reasons
 * (commentsDisabled, videoNotFound, forbidden) concern a single video.
 */
const ACCOUNT_WIDE_COMMENT_ERROR_REASONS = new Set([
  "quotaExceeded",
  "rateLimitExceeded",
  "dailyLimitExceeded",
  "userRateLimitExceeded",
  // The sign-in lacks the scope commentThreads.list needs (bead sfa-ezc).
  "insufficientPermissions",
  // The API key itself is refused: invalid, expired, not allowed to call the
  // YouTube Data API, or the API is off in its project.
  "keyInvalid",
  "keyExpired",
  "accessNotConfigured",
  "API_KEY_INVALID",
  "API_KEY_EXPIRED",
  "API_KEY_SERVICE_BLOCKED",
  "SERVICE_DISABLED",
]);

export class YouTubeAdapter implements ProviderAdapter {
  readonly provider = "youtube" as const;

  constructor(private readonly client: YouTubeApiClient) {}

  describeCapabilities(): ProviderCapabilities {
    const availability: Record<MetricId, boolean> = {
      views: true,
      likes: true,
      comments: true,
      shares: true,
      saves: false,
      reach: false,
      watchTimeMinutes: true,
      averageWatchTimeSeconds: true,
      averageViewedPercentage: true,
      followersGained: true,
      engagementRate: true,
      viewsPerDay: true,
      likesPerThousandViews: true,
      // "posts" is a platform-level aggregate surfaced through the
      // overview's counts, not a per-content field — but every sibling
      // key here means "does this provider supply this field," and a
      // post count is trivially available, so it is true like the rest.
      posts: true,
      engagedViews: true,
      stayShare: true,
    };

    const metrics: ProviderCapabilities["metrics"] = {};
    for (const [id, available] of Object.entries(availability)) {
      if (!isMetricId(id)) continue;
      const definition = metricDefinition(id);
      metrics[id] = {
        label: displayLabel(id, "YouTube"),
        available,
        semantics: definition.semantics,
      };
    }

    return {
      contentTypes: ["short", "youtube_video"],
      metrics,
      accountMetrics: {
        audience: {
          label: "Subscribers",
          available: true,
          semantics: "Current provider-reported subscriber count.",
        },
        channelWatchTime: {
          label: "Channel watch time",
          available: true,
          semantics: "YouTube Analytics estimated minutes watched for the channel.",
        },
      },
    };
  }

  /**
   * Ingests comment text for every Short in this sync's content (bead sfa-dpg).
   * Comments are optional enrichment: a video with comments disabled, or any
   * per-video provider error while fetching them, only means that video
   * contributes no comments — the metric import still succeeds. Only a quota
   * or rate-limit failure (by YouTube error reason or HTTP 429) or an expired
   * token (HTTP 401) is account-wide and stops comment fetching for the rest
   * of the sync; a 403 such as commentsDisabled skips just that video. Only videos proven to be Shorts are fetched,
   * keeping commentThreads.list quota usage proportional to the Short count
   * rather than every upload. Comments are deduped by id within one sync;
   * storage dedupes across syncs.
   */
  private async fetchShortComments(
    accessToken: string,
    content: ProviderContent[],
  ): Promise<ProviderContentComment[]> {
    // Older test doubles and deployments can provide uploads before the
    // comment endpoint is wired in.
    if (!this.client.fetchVideoComments) return [];
    const comments: ProviderContentComment[] = [];
    const seen = new Set<string>();
    for (const item of content) {
      if (item.classificationStatus !== "short") continue;
      let fetched;
      try {
        fetched = await this.client.fetchVideoComments(accessToken, item.externalId);
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
        // Quota, rate-limit and token failures are account-wide, so stop
        // comment fetching for the rest of this sync. The metric import is
        // unaffected.
        if (isAccountWideCommentError(error)) break;
        // A per-video failure (comments disabled, video gone, temporary
        // outage) only means that video contributes no comments.
        continue;
      }
      for (const comment of fetched) {
        if (seen.has(comment.id)) continue;
        seen.add(comment.id);
        const publishedAt = comment.publishedAt ? new Date(comment.publishedAt) : null;
        comments.push({
          contentExternalId: item.externalId,
          externalCommentId: comment.id,
          authorDisplayName: comment.authorDisplayName,
          textDetail: comment.textDisplay,
          publishedAt:
            publishedAt && !Number.isNaN(publishedAt.getTime()) ? publishedAt : null,
          likeCount: typeof comment.likeCount === "number" && comment.likeCount >= 0 ? comment.likeCount : null,
        });
      }
    }
    return comments;
  }

  async listAccounts(accessToken: string): Promise<ProviderAccount[]> {
    const channels = await this.client.fetchChannels(accessToken);
    return channels.flatMap((channel) => {
      const account = normalizeChannel(channel);
      return account ? [account] : [];
    });
  }

  async syncAccount(
    accessToken: string,
    account: ProviderAccount,
  ): Promise<ProviderSyncPayload> {
    const [uploads, currentChannel] = await Promise.all([
      this.client.fetchUploads(accessToken, account.uploadsPlaylistId),
      this.client.fetchChannel(accessToken, account.externalId),
    ]);
    if (!currentChannel) {
      throw new ProviderError("malformed_response", "YouTube channel was not returned");
    }
    const currentAccount = {
      ...account,
      followerCount: parseCount(currentChannel.statistics?.subscriberCount),
    };
    const videoIds = uploads.items.flatMap((video) => (video.id ? [video.id] : []));
    let classifications = new Map<string, string>();
    try {
      classifications = await this.client.fetchCreatorContentTypes(
        accessToken,
        account.externalId,
        videoIds,
      );
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      // Classification is optional enrichment. Data API metrics still import;
      // the repository preserves any previously confirmed classification.
    }
    let analyticsMetrics = new Map<string, YouTubeVideoMetrics>();
    let channelWatchTimeMinutes: number | null = null;
    let analyticsDegraded = false;
    try {
      analyticsMetrics = await this.client.fetchVideoMetrics(accessToken, account.externalId, videoIds);
      // Older test doubles and deployments can provide video analytics before
      // the channel aggregate endpoint is available.
      if (this.client.fetchChannelMetrics) {
        channelWatchTimeMinutes = (
          await this.client.fetchChannelMetrics(accessToken, account.externalId)
        ).watchTimeMinutes;
      }
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      // Analytics metrics are optional enrichment. Data API counters still
      // import; the Analytics-sourced fields stay null for this sync. The
      // capability map is a static description of what YouTube can supply
      // and does NOT reflect this degradation — it still reports these
      // metrics as available. The sync run records analyticsDegraded so the
      // failure is visible instead of silent.
      analyticsDegraded = true;
    }
    const content = uploads.items.flatMap((video) => {
      const normalized = normalizeVideo(video, classifications, analyticsMetrics);
      return normalized ? [normalized] : [];
    });

    const comments = await this.fetchShortComments(accessToken, content);

    return {
      account: currentAccount,
      content,
      comments,
      pagesProcessed: uploads.pagesProcessed,
      accountMetrics: {
        followers: currentAccount.followerCount,
        channelWatchTimeMinutes,
        totalLikes: null,
        totalViews: null,
        contentCount: content.length,
        nativeMetrics: {},
      },
      analyticsDegraded,
    };
  }
}

function isAccountWideCommentError(error: ProviderError): boolean {
  if (error.statusCode === 401 || error.category === "authentication") return true;
  if (error.category === "rate_limit") return true;
  return error.reason !== undefined && ACCOUNT_WIDE_COMMENT_ERROR_REASONS.has(error.reason);
}

function normalizeChannel(channel: YouTubeChannelResource): ProviderAccount | null {
  if (!channel.id || !channel.contentDetails?.relatedPlaylists?.uploads) return null;
  return {
    provider: "youtube",
    externalId: channel.id,
    providerUserId: channel.id,
    displayName: channel.snippet?.title ?? channel.id,
    handle: channel.snippet?.customUrl ?? null,
    profileUrl: `https://www.youtube.com/channel/${channel.id}`,
    avatarUrl: selectThumbnail(channel.snippet?.thumbnails),
    accountType: "youtube_channel",
    followerCount: parseCount(channel.statistics?.subscriberCount),
    uploadsPlaylistId: channel.contentDetails.relatedPlaylists.uploads,
    nativeMetadata: channel as Record<string, unknown>,
  };
}

function normalizeVideo(
  video: YouTubeVideoResource,
  classifications: Map<string, string>,
  analyticsMetrics: Map<string, YouTubeVideoMetrics>,
): ProviderContent | null {
  if (!video.id) return null;
  const analytics = analyticsMetrics.get(video.id);
  const creatorContentType = classifications.get(video.id)?.toUpperCase();
  const classificationStatus =
    creatorContentType === "SHORTS"
      ? "short"
      : creatorContentType
        ? "not_short"
        : "unknown";
  const publishedAt = video.snippet?.publishedAt
    ? new Date(video.snippet.publishedAt)
    : null;
  const validPublishedAt = publishedAt && !Number.isNaN(publishedAt.getTime()) ? publishedAt : null;
  const metrics = {
    views: parseCount(video.statistics?.viewCount),
    engagedViews: analytics?.engagedViews ?? null,
    likes: parseCount(video.statistics?.likeCount),
    comments: parseCount(video.statistics?.commentCount),
    shares: analytics?.shares ?? null,
    saves: null,
    reach: null,
    watchTimeMinutes: analytics?.watchTimeMinutes ?? null,
    averageWatchTimeSeconds: analytics?.averageWatchTimeSeconds ?? null,
    averageViewedPercentage: analytics?.averageViewedPercentage ?? null,
    followersGained: analytics?.followersGained ?? null,
  };
  const derived = deriveMetrics({
    views: metrics.views,
    likes: metrics.likes,
    comments: metrics.comments,
    shares: metrics.shares,
    publishedAt: validPublishedAt,
  });

  return {
    externalId: video.id,
    contentType: classificationStatus === "short" ? "short" : "youtube_video",
    classificationStatus,
    classificationSource: creatorContentType ? CLASSIFICATION_SOURCE : null,
    title: video.snippet?.title ?? null,
    permalink: `https://www.youtube.com/watch?v=${video.id}`,
    thumbnailUrl: selectThumbnail(video.snippet?.thumbnails),
    publishedAt: validPublishedAt,
    durationSeconds: parseDuration(video.contentDetails?.duration),
    metrics,
    providerMetricAt: null,
    nativeMetrics: {
      ...video.statistics,
      engagementRate: derived.engagementRate,
      viewsPerDay: derived.viewsPerDay,
    } as Record<string, unknown>,
    nativeMetadata: video as Record<string, unknown>,
  };
}

function parseCount(value: string | number | undefined): number | null {
  if (value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function selectThumbnail(
  thumbnails: Record<string, { url?: string }> | undefined,
): string | null {
  for (const key of ["maxres", "standard", "high", "medium", "default"]) {
    const url = thumbnails?.[key]?.url;
    if (url) return url;
  }
  return null;
}

function parseDuration(value: string | undefined): number | null {
  if (!value) return null;
  const match = value.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!match) return null;
  return (
    Number(match[1] ?? 0) * 3600 +
    Number(match[2] ?? 0) * 60 +
    Number(match[3] ?? 0)
  );
}
