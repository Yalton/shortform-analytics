import { displayLabel, isMetricId, metricDefinition, type MetricId } from "../../domain/metric-catalog.js";
import { deriveMetrics } from "../../domain/metrics.js";
import type {
  ProviderAccount,
  ProviderAdapter,
  ProviderCapabilities,
  ProviderContent,
  ProviderSyncPayload,
} from "../types.js";
import { type TikTokUser, type TikTokVideo, TikTokApiClient } from "./api.js";

const SHORT_FORM_MAX_SECONDS = 180;
const CLASSIFICATION_SOURCE = "tiktok_duration_heuristic";

export class TikTokAdapter implements ProviderAdapter {
  readonly provider = "tiktok" as const;

  constructor(private readonly client: TikTokApiClient) {}

  describeCapabilities(): ProviderCapabilities {
    const availability: Record<MetricId, boolean> = {
      views: true,
      likes: true,
      comments: true,
      shares: true,
      saves: false,
      reach: false,
      watchTimeMinutes: false,
      averageWatchTimeSeconds: false,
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
        label: displayLabel(id, "TikTok"),
        available,
        semantics: definition.semantics,
      };
    }

    return {
      contentTypes: ["short", "tiktok_video"],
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
    const user = await this.client.fetchUserInfo(accessToken);
    if (!user) return [];
    const account = normalizeUser(user);
    return account ? [account] : [];
  }

  /**
   * No comment ingestion here (bead sfa-dpg): the TikTok Display API does not
   * expose comment text under this connector's scopes (user.info.basic,
   * user.info.stats, video.list), and comment retrieval requires the separate,
   * approval-gated Research API. Adding it would mean new credentials/scopes,
   * which the bead approval does not cover. TikTok comments therefore never
   * appear in `list_comments`.
   */
  async syncAccount(
    accessToken: string,
    account: ProviderAccount,
  ): Promise<ProviderSyncPayload> {
    const videos = await this.client.fetchVideos(accessToken);
    const content = videos.items.flatMap((video) => {
      const normalized = normalizeVideo(video);
      return normalized ? [normalized] : [];
    });

    return {
      account,
      content,
      pagesProcessed: videos.pagesProcessed,
      accountMetrics: {
        followers: account.followerCount,
        channelWatchTimeMinutes: null,
        totalLikes: null,
        totalViews: null,
        contentCount: content.length,
        nativeMetrics: {},
      },
      analyticsDegraded: false,
    };
  }
}

function normalizeUser(user: TikTokUser): ProviderAccount | null {
  if (!user.open_id) return null;
  return {
    provider: "tiktok",
    externalId: user.open_id,
    providerUserId: user.open_id,
    displayName: user.display_name ?? user.open_id,
    handle: null,
    profileUrl: `https://www.tiktok.com/@${user.open_id}`,
    avatarUrl: user.avatar_url ?? null,
    // TikTok has no equivalent of a YouTube-style account category. This
    // field is a YouTube-shaped holdover on a now-generic type.
    accountType: "tiktok_account",
    followerCount: parseCount(user.follower_count),
    // TikTok has no uploads-playlist concept. The column is NOT NULL, so an
    // empty string stands in — another YouTube-shaped field on this type.
    uploadsPlaylistId: "",
    nativeMetadata: user as Record<string, unknown>,
  };
}

function normalizeVideo(video: TikTokVideo): ProviderContent | null {
  if (!video.id) return null;

  const durationSeconds = parseCount(video.duration);
  const classificationStatus =
    durationSeconds === null
      ? "unknown"
      : durationSeconds <= SHORT_FORM_MAX_SECONDS
        ? "short"
        : "not_short";
  const classificationSource = durationSeconds === null ? null : CLASSIFICATION_SOURCE;

  const publishedAt =
    video.create_time !== undefined ? new Date(video.create_time * 1000) : null;
  const validPublishedAt =
    publishedAt && !Number.isNaN(publishedAt.getTime()) ? publishedAt : null;

  const metrics = {
    views: parseCount(video.view_count),
    engagedViews: null,
    likes: parseCount(video.like_count),
    comments: parseCount(video.comment_count),
    shares: parseCount(video.share_count),
    saves: null,
    reach: null,
    watchTimeMinutes: null,
    averageWatchTimeSeconds: null,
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

  return {
    externalId: video.id,
    contentType: classificationStatus === "short" ? "short" : "tiktok_video",
    classificationStatus,
    classificationSource,
    title: video.title || video.video_description || null,
    permalink: video.share_url ?? "",
    thumbnailUrl: video.cover_image_url ?? null,
    publishedAt: validPublishedAt,
    durationSeconds,
    metrics,
    providerMetricAt: null,
    nativeMetrics: {
      engagementRate: derived.engagementRate,
      viewsPerDay: derived.viewsPerDay,
    } as Record<string, unknown>,
    nativeMetadata: video as Record<string, unknown>,
  };
}

function parseCount(value: number | undefined): number | null {
  if (value === undefined) return null;
  return Number.isFinite(value) && value >= 0 ? value : null;
}
