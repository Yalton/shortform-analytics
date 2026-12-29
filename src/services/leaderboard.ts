import { computeStayShare, deriveMetrics } from "../domain/metrics.js";
import type { ProviderCapabilities } from "../providers/types.js";
import type { AccountAnalyticsDateRange, AccountAnalyticsResponse } from "./account-analytics.js";
import type { CommentQuery, CommentSummary } from "./comments.js";
import type { ContentQuery } from "./content-query.js";
import type { OverviewResponse } from "./overview.js";

export type SafeAccountSummary = {
  id: string;
  provider: string;
  displayName: string;
  followerCount?: number | null;
  status: string;
  lastSuccessfulSync?: string | null;
  lastAttemptedSync?: string | null;
  errorCategory?: string | null;
  errorMessage?: string | null;
  backfillMode?: "all" | "since" | "metadata_only" | null;
  backfillSince?: string | null;
  latestSyncStatus?: string | null;
  latestSyncPagesProcessed?: number | null;
  latestSyncItemsProcessed?: number | null;
  /** True when mock mode fabricated this account (bead sfa-72o). */
  testData?: boolean;
  /** Whether this account's sign-in lets the sync read comments (bead sfa-ezc). */
  commentsCollected?: boolean;
  commentsNotCollectedReason?: string | null;
};

export type PlatformBreakdownItem = {
  id: string;
  accountId: string;
  provider: string;
  contentType: string;
  classificationStatus: string;
  permalink: string | null;
  thumbnailUrl: string | null;
  publishedAt: string | null;
  metrics: Record<string, number | null>;
  availability: Record<string, boolean>;
  derived: {
    engagementRate: number | null;
    engagementRateInputs: string[];
    engagementRateDenominator: string | null;
    viewsPerDay: number | null;
    likesPerThousandViews: number | null;
    percentileRank: number | null;
    growthSincePrevious: number | null;
  };
  status: string;
  lastSyncedAt: string | null;
};

export type SafeContentItem = {
  id: string;
  accountId: string;
  title: string | null;
  provider: string;
  contentType: string;
  classificationStatus: string;
  permalink: string | null;
  thumbnailUrl: string | null;
  publishedAt: string | null;
  metrics: Record<string, number | null>;
  availability: Record<string, boolean>;
  derived: {
    engagementRate: number | null;
    engagementRateInputs: string[];
    engagementRateDenominator: string | null;
    viewsPerDay: number | null;
    likesPerThousandViews: number | null;
    percentileRank: number | null;
    growthSincePrevious: number | null;
  };
  status: string;
  lastSyncedAt: string | null;
  platforms?: PlatformBreakdownItem[];
};

export type ContentPage = {
  items: SafeContentItem[];
  nextCursor: string | null;
};

export const CONTENT_DETAIL_SNAPSHOT_LIMIT = 120;

export type ContentDetailSnapshot = {
  capturedAt: string;
  providerMetricAt: string | null;
  metrics: Record<string, number | null>;
  availability: Record<string, boolean>;
  derived: {
    engagementRate: number | null;
    viewsPerDay: number | null;
    likesPerThousandViews: number | null;
  };
};

export type ContentDetail = {
  id: string;
  accountId: string;
  title: string | null;
  provider: string;
  contentType: string;
  classificationStatus: string;
  permalink: string | null;
  thumbnailUrl: string | null;
  durationSeconds: number | null;
  publishedAt: string | null;
  firstSeenAt: string;
  lastMetadataSyncAt: string | null;
  account: {
    id: string;
    provider: string;
    displayName: string;
    status: string;
    errorCategory: string | null;
    errorMessage: string | null;
    lastSuccessfulSync: string | null;
    lastAttemptedSync: string | null;
  };
  snapshots: ContentDetailSnapshot[];
  platforms?: PlatformBreakdownItem[];
  combined?: {
    metrics: Record<string, number | null>;
    availability: Record<string, boolean>;
    derived: SafeContentItem["derived"] & { stayShare: number | null };
  };
};

export type AnalyticsRouteDependencies = {
  listAccounts: () => Promise<SafeAccountSummary[]>;
  syncAccount: (accountId: string) => Promise<unknown>;
  listContent?: (query: ContentQuery) => Promise<ContentPage>;
  getContentDetail?: (
    contentId: string,
    options?: { platform?: string | null | undefined },
  ) => Promise<ContentDetail | null>;
  listComments?: (query: CommentQuery) => Promise<CommentSummary[]>;
  capabilities?: () => Promise<Record<string, ProviderCapabilities>>;
  overview?: ((options?: { platform?: string | null | undefined }) => Promise<OverviewResponse>) | undefined;
  getAccountAnalytics?: (
    accountId: string,
    range: AccountAnalyticsDateRange,
  ) => Promise<AccountAnalyticsResponse | null>;
};

export type RankBasis = { id: string; value: number | null };

export type CrossPlatformRankEntry = {
  id: string;
  title: string | null;
  provider: string;
  views: number | null;
};

const SUMMABLE_METRIC_KEYS = [
  "views",
  "engagedViews",
  "likes",
  "comments",
  "shares",
  "saves",
  "reach",
  "watchTimeMinutes",
  "followersGained",
] as const;

const WEIGHTED_RATE_METRIC_KEYS = [
  "averageWatchTimeSeconds",
  "averageViewedPercentage",
] as const;

function sumNullable(values: Array<number | null | undefined>): number | null {
  let total = 0;
  let seen = false;
  for (const value of values) {
    if (value !== null && value !== undefined) {
      total += value;
      seen = true;
    }
  }
  return seen ? total : null;
}

function viewWeightedMetric(items: SafeContentItem[], key: string): number | null {
  const present = items.filter((item) => item.metrics[key] !== null && item.metrics[key] !== undefined);
  if (present.length === 0) return null;
  if (present.length === 1) return present[0]!.metrics[key] ?? null;

  let weightedSum = 0;
  let totalViews = 0;
  for (const item of present) {
    const views = item.metrics.views;
    if (views === null || views === undefined || views <= 0) return null;
    weightedSum += (item.metrics[key] as number) * views;
    totalViews += views;
  }
  return totalViews > 0 ? weightedSum / totalViews : null;
}

function compareByProviderAndId(left: { provider: string; id: string }, right: { provider: string; id: string }): number {
  const providerCmp = left.provider.localeCompare(right.provider);
  if (providerCmp !== 0) return providerCmp;
  return left.id.localeCompare(right.id);
}

function toPlatformBreakdownItem(item: SafeContentItem): PlatformBreakdownItem {
  return {
    id: item.id,
    accountId: item.accountId,
    provider: item.provider,
    contentType: item.contentType,
    classificationStatus: item.classificationStatus,
    permalink: item.permalink,
    thumbnailUrl: item.thumbnailUrl,
    publishedAt: item.publishedAt,
    metrics: { ...item.metrics },
    availability: { ...item.availability },
    derived: { ...item.derived },
    status: item.status,
    lastSyncedAt: item.lastSyncedAt,
  };
}

export function combinePlatformGroup(group: SafeContentItem[]): SafeContentItem {
  const ordered = [...group].sort(compareByProviderAndId);
  const primary = ordered[0]!;

  const metrics: Record<string, number | null> = {};
  const availability: Record<string, boolean> = {};
  for (const key of SUMMABLE_METRIC_KEYS) {
    const value = sumNullable(ordered.map((item) => item.metrics[key]));
    metrics[key] = value;
    availability[key] = value !== null;
  }
  for (const key of WEIGHTED_RATE_METRIC_KEYS) {
    const value = viewWeightedMetric(ordered, key);
    metrics[key] = value;
    availability[key] = value !== null;
  }

  const publishedDates = ordered
    .map((item) => item.publishedAt)
    .filter((value): value is string => value !== null)
    .sort((left, right) => new Date(left).getTime() - new Date(right).getTime());
  const publishedAt = publishedDates[0] ?? null;

  const syncedDates = ordered
    .map((item) => item.lastSyncedAt)
    .filter((value): value is string => value !== null)
    .sort((left, right) => new Date(left).getTime() - new Date(right).getTime());
  const lastSyncedAt = syncedDates[syncedDates.length - 1] ?? null;

  const derived = deriveMetrics({
    views: metrics.views ?? null,
    likes: metrics.likes ?? null,
    comments: metrics.comments ?? null,
    shares: metrics.shares ?? null,
    publishedAt: publishedAt ? new Date(publishedAt) : null,
    now: lastSyncedAt ? new Date(lastSyncedAt) : new Date(),
  });

  const growthSincePrevious = sumNullable(ordered.map((item) => item.derived.growthSincePrevious));
  const thumbnailUrl = ordered.find((item) => item.thumbnailUrl !== null)?.thumbnailUrl ?? null;
  const status = ordered.some((item) => item.status === "stale") ? "stale" : primary.status;

  return {
    id: primary.id,
    accountId: primary.accountId,
    title: primary.title,
    provider: primary.provider,
    contentType: primary.contentType,
    classificationStatus: primary.classificationStatus,
    permalink: primary.permalink,
    thumbnailUrl,
    publishedAt,
    metrics,
    availability,
    derived: {
      engagementRate: derived.engagementRate,
      engagementRateInputs: derived.engagementRateInputs,
      engagementRateDenominator: derived.engagementRateDenominator,
      viewsPerDay: derived.viewsPerDay,
      likesPerThousandViews: derived.likesPerThousandViews,
      percentileRank: null,
      growthSincePrevious,
    },
    status,
    lastSyncedAt,
    platforms: ordered.map(toPlatformBreakdownItem),
  };
}

/**
 * Merges posts that share the exact same non-empty title across two or more
 * distinct platforms into a single entry with combined totals and a
 * per-platform breakdown. Posts with null/empty titles or on only one platform
 * are returned untouched.
 */
export function mergeCrossPlatformItems(items: SafeContentItem[]): SafeContentItem[] {
  const byExactTitle = new Map<string, SafeContentItem[]>();
  const standalone: SafeContentItem[] = [];

  for (const item of items) {
    if (item.title === null || item.title === "") {
      standalone.push(item);
      continue;
    }
    const bucket = byExactTitle.get(item.title);
    if (bucket) {
      bucket.push(item);
    } else {
      byExactTitle.set(item.title, [item]);
    }
  }

  const result: SafeContentItem[] = [...standalone];
  for (const group of byExactTitle.values()) {
    const distinctProviders = new Set(group.map((entry) => entry.provider));
    if (distinctProviders.size < 2) {
      result.push(...group);
    } else {
      result.push(combinePlatformGroup(group));
    }
  }
  return result;
}

/**
 * Expands merged items back into their per-platform SafeContentItem entries,
 * leaving single-platform items untouched.
 */
export function expandPlatformItems(items: SafeContentItem[]): SafeContentItem[] {
  const expanded: SafeContentItem[] = [];
  for (const item of items) {
    if (!item.platforms || item.platforms.length === 0) {
      expanded.push(item);
      continue;
    }
    for (const platformItem of item.platforms) {
      expanded.push({
        ...platformItem,
        title: item.title,
      });
    }
  }
  return expanded;
}

/**
 * Computes the global rank basis under the exact same cross-platform exact-title
 * merge rule used by `mergeCrossPlatformItems`.
 */
export function mergeRankBasis(entries: CrossPlatformRankEntry[]): RankBasis[] {
  const byExactTitle = new Map<string, CrossPlatformRankEntry[]>();
  const basis: RankBasis[] = [];

  for (const entry of entries) {
    if (entry.title === null || entry.title === "") {
      basis.push({ id: entry.id, value: entry.views });
      continue;
    }
    const bucket = byExactTitle.get(entry.title);
    if (bucket) {
      bucket.push(entry);
    } else {
      byExactTitle.set(entry.title, [entry]);
    }
  }

  for (const group of byExactTitle.values()) {
    const distinctProviders = new Set(group.map((entry) => entry.provider));
    if (distinctProviders.size < 2) {
      for (const entry of group) basis.push({ id: entry.id, value: entry.views });
      continue;
    }
    const ordered = [...group].sort(compareByProviderAndId);
    basis.push({
      id: ordered[0]!.id,
      value: sumNullable(ordered.map((entry) => entry.views)),
    });
  }
  return basis;
}

export function buildCombinedDetailSummary(
  group: SafeContentItem[],
): NonNullable<ContentDetail["combined"]> {
  const merged = combinePlatformGroup(group);
  return {
    metrics: merged.metrics,
    availability: merged.availability,
    derived: {
      ...merged.derived,
      stayShare: computeStayShare(merged.metrics.engagedViews ?? null, merged.metrics.views ?? null),
    },
  };
}

export function percentileRankAcross(basis: RankBasis[]): Map<string, number> {
  const sorted = basis
    .filter((entry) => entry.value !== null)
    .sort((left, right) => (left.value as number) - (right.value as number));
  const ranks = new Map<string, number>();
  const span = sorted.length - 1;
  for (const entry of sorted) {
    if (span === 0) {
      ranks.set(entry.id, 100);
      continue;
    }
    const below = sorted.filter((other) => (other.value as number) < (entry.value as number)).length;
    ranks.set(entry.id, (below / span) * 100);
  }
  return ranks;
}
