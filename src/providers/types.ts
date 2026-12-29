/**
 * The canonical provider list. `ProviderName` is derived from it, so adding a
 * provider here is the only edit needed — omitting one becomes impossible
 * rather than a silent `isProviderName` false.
 */
export const PROVIDER_NAMES = ["youtube", "tiktok", "instagram"] as const;

export type ProviderName = (typeof PROVIDER_NAMES)[number];

export type ClassificationStatus = "short" | "not_short" | "unknown";

export type NormalizedMetrics = {
  views: number | null;
  engagedViews: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  reach: number | null;
  watchTimeMinutes: number | null;
  averageWatchTimeSeconds: number | null;
  averageViewedPercentage: number | null;
  followersGained: number | null;
};

export type MetricCapability = {
  label: string;
  available: boolean;
  semantics: string;
};

export type ProviderCapabilities = {
  contentTypes: string[];
  metrics: Record<string, MetricCapability>;
  accountMetrics?: Record<string, MetricCapability>;
};

export type ProviderAccount = {
  provider: ProviderName;
  externalId: string;
  providerUserId: string;
  displayName: string;
  handle: string | null;
  profileUrl: string;
  avatarUrl: string | null;
  accountType: string;
  followerCount: number | null;
  uploadsPlaylistId: string;
  nativeMetadata: Record<string, unknown>;
};

export type ProviderContent = {
  externalId: string;
  contentType: string;
  classificationStatus: ClassificationStatus;
  classificationSource: string | null;
  title: string | null;
  permalink: string;
  thumbnailUrl: string | null;
  publishedAt: Date | null;
  durationSeconds: number | null;
  metrics: NormalizedMetrics;
  providerMetricAt: Date | null;
  nativeMetrics: Record<string, unknown>;
  nativeMetadata: Record<string, unknown>;
};

/**
 * A single comment ingested alongside a synced content item. `contentExternalId`
 * ties the comment back to the `ProviderContent.externalId` it belongs to, so
 * persistence can attach it to the right `content_items` row after the upsert.
 */
export type ProviderContentComment = {
  contentExternalId: string;
  externalCommentId: string;
  authorDisplayName: string | null;
  /** The comment text exactly as the provider returned it. */
  textDetail: string;
  publishedAt: Date | null;
  likeCount: number | null;
};

export type ProviderSyncPayload = {
  account: ProviderAccount;
  content: ProviderContent[];
  pagesProcessed: number;
  /**
   * Comment text ingested during this sync (bead sfa-dpg). Optional because
   * only the YouTube adapter ingests comments today — TikTok and Instagram
   * adapters cannot fetch comment text with their current credentials/scopes.
   * Absent or empty means no comments were fetched for this sync.
   */
  comments?: ProviderContentComment[];
  accountMetrics: {
    followers: number | null;
    channelWatchTimeMinutes?: number | null;
    totalLikes: number | null;
    totalViews: number | null;
    contentCount: number;
    nativeMetrics: Record<string, unknown>;
  };
  /**
   * True when this sync's Analytics-sourced enrichment (shares, watch time,
   * average viewed percentage, followers gained) failed to fetch and every
   * Analytics-sourced field was left null for this sync. Data API counters
   * still imported. Only the YouTube adapter sets this today.
   */
  analyticsDegraded: boolean;
};

export type RefreshedAccessToken = {
  accessToken: string;
  refreshToken?: string | null;
  tokenExpiresAt: Date | null;
};

/**
 * What a provider is given to refresh a connection. Not every OAuth provider
 * issues a refresh token — Instagram refreshes by presenting its long-lived
 * access token — so the provider decides what it needs rather than the sync
 * service assuming a refresh token exists.
 */
export type ProviderCredentials = {
  accessToken: string;
  refreshToken: string | null;
};

export interface ProviderAdapter {
  readonly provider: ProviderName;
  describeCapabilities(): ProviderCapabilities;
  listAccounts(accessToken: string): Promise<ProviderAccount[]>;
  syncAccount(
    accessToken: string,
    account: ProviderAccount,
  ): Promise<ProviderSyncPayload>;
}
