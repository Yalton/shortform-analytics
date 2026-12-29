/** Row-to-API mapping, sorting and percentile helpers for content and accounts. */
import { METRIC_KEYS } from "../domain/metric-catalog.js";
import { deriveMetrics } from "../domain/metrics.js";
import type { BackfillMode } from "../domain/setup.js";
import { commentCollection } from "../providers/comment-collection.js";
import { isMockProviderId } from "../providers/mock/tiktok.js";
import type { CommentSummary } from "../services/comments.js";
import type { NormalizedMetrics, ProviderContent } from "../providers/types.js";
import type { ContentCursor, ContentSortKey } from "../services/content-query.js";
import {
  percentileRankAcross,
  type ContentDetailSnapshot,
  type RankBasis,
  type SafeAccountSummary,
  type SafeContentItem,
} from "../services/leaderboard.js";
import { accounts, contentComments, contentItems, contentMetricSnapshots } from "./schema.js";

type IncomingContentClassification = Pick<
  ProviderContent,
  "contentType" | "classificationStatus" | "classificationSource"
>;
type ExistingContentClassification = {
  contentType: string;
  classificationStatus: string;
  classificationSource: string | null;
};

export function toContentSnapshotRow(input: {
  contentId: string;
  capturedAt: Date;
  publishedAt: Date | null;
  providerMetricAt: Date | null;
  metrics: NormalizedMetrics;
  nativeMetrics: Record<string, unknown>;
}) {
  const derived = deriveMetrics({
    views: input.metrics.views,
    likes: input.metrics.likes,
    comments: input.metrics.comments,
    shares: input.metrics.shares,
    publishedAt: input.publishedAt,
    now: input.capturedAt,
  });

  return {
    contentId: input.contentId,
    capturedAt: input.capturedAt,
    providerMetricAt: input.providerMetricAt,
    views: input.metrics.views,
    engagedViews: input.metrics.engagedViews,
    likes: input.metrics.likes,
    comments: input.metrics.comments,
    shares: input.metrics.shares,
    saves: input.metrics.saves,
    reach: input.metrics.reach,
    watchTimeMinutes: input.metrics.watchTimeMinutes,
    averageWatchTimeSeconds: input.metrics.averageWatchTimeSeconds,
    averageViewedPercentage: input.metrics.averageViewedPercentage,
    followersGained: input.metrics.followersGained,
    engagementRate: derived.engagementRate,
    viewsPerDay: derived.viewsPerDay,
    likesPerThousandViews: derived.likesPerThousandViews,
    nativeMetrics: input.nativeMetrics,
  };
}

export function preserveKnownClassification(
  incoming: IncomingContentClassification,
  existing: ExistingContentClassification | undefined,
): ExistingContentClassification {
  if (existing && incoming.classificationStatus === "unknown") return existing;
  return incoming;
}

export type SafeContentItemContentInput = Pick<
  typeof contentItems.$inferSelect,
  | "id"
  | "accountId"
  | "title"
  | "provider"
  | "contentType"
  | "classificationStatus"
  | "permalink"
  | "thumbnailUrl"
  | "publishedAt"
>;

export type SafeContentItemAccountInput = Pick<typeof accounts.$inferSelect, "status">;

export type SafeContentItemSnapshotInput = Pick<
  typeof contentMetricSnapshots.$inferSelect,
  | "capturedAt"
  | "views"
  | "engagedViews"
  | "likes"
  | "comments"
  | "shares"
  | "saves"
  | "reach"
  | "watchTimeMinutes"
  | "averageWatchTimeSeconds"
  | "averageViewedPercentage"
  | "followersGained"
>;

export function toSafeContentItem(
  content: SafeContentItemContentInput,
  account: SafeContentItemAccountInput,
  latest: SafeContentItemSnapshotInput | undefined,
  previous?: Pick<typeof contentMetricSnapshots.$inferSelect, "views"> | undefined,
): SafeContentItem {
  const metrics: Record<string, number | null> = {};
  const availability: Record<string, boolean> = {};
  for (const key of METRIC_KEYS) {
    const value = latest?.[key] ?? null;
    metrics[key] = value;
    availability[key] = value !== null;
  }

  const derived = deriveMetrics({
    views: metrics.views ?? null,
    likes: metrics.likes ?? null,
    comments: metrics.comments ?? null,
    shares: metrics.shares ?? null,
    publishedAt: content.publishedAt,
    now: latest?.capturedAt ?? new Date(),
  });

  // `noUncheckedIndexedAccess` widens Record<string, number | null> index
  // reads to include `undefined`; normalize back to the metrics contract's
  // two-state (present or null) shape before deriving from these values.
  const views = metrics.views ?? null;
  return {
    id: content.id,
    accountId: content.accountId,
    title: content.title,
    provider: content.provider,
    contentType: content.contentType,
    classificationStatus: content.classificationStatus,
    permalink: content.permalink,
    thumbnailUrl: content.thumbnailUrl,
    publishedAt: content.publishedAt?.toISOString() ?? null,
    metrics,
    availability,
    derived: {
      engagementRate: derived.engagementRate,
      engagementRateInputs: derived.engagementRateInputs,
      engagementRateDenominator: derived.engagementRateDenominator,
      viewsPerDay: derived.viewsPerDay,
      likesPerThousandViews: derived.likesPerThousandViews,
      percentileRank: null,
      growthSincePrevious:
        views !== null && previous?.views !== null && previous?.views !== undefined
          ? views - previous.views
          : null,
    },
    status: account.status,
    lastSyncedAt: latest?.capturedAt.toISOString() ?? null,
  };
}

export function toSafeContentSnapshot(
  snapshot: typeof contentMetricSnapshots.$inferSelect,
): ContentDetailSnapshot {
  const metrics: Record<string, number | null> = {};
  const availability: Record<string, boolean> = {};
  for (const key of METRIC_KEYS) {
    const value = snapshot[key] ?? null;
    metrics[key] = value;
    availability[key] = value !== null;
  }

  return {
    capturedAt: snapshot.capturedAt.toISOString(),
    providerMetricAt: snapshot.providerMetricAt?.toISOString() ?? null,
    metrics,
    availability,
    derived: {
      engagementRate: snapshot.engagementRate ?? null,
      viewsPerDay: snapshot.viewsPerDay ?? null,
      likesPerThousandViews: snapshot.likesPerThousandViews ?? null,
    },
  };
}

/**
 * The safe account view. Pass the connection's granted scopes to report
 * whether its comments can be collected (bead sfa-ezc); omit them where that
 * is not needed.
 */
export function toSafeAccountSummary(
  account: typeof accounts.$inferSelect,
  connectionScopes?: readonly string[],
  commentAccess: { youtubeApiKey?: boolean } = {},
): SafeAccountSummary {
  const comments = connectionScopes ? commentCollection(account.provider, connectionScopes, commentAccess) : null;
  return {
    id: account.id,
    provider: account.provider,
    displayName: account.displayName,
    followerCount: account.followerCount ?? null,
    status: account.status,
    lastSuccessfulSync: account.lastSuccessfulSync?.toISOString() ?? null,
    lastAttemptedSync: account.lastAttemptedSync?.toISOString() ?? null,
    errorCategory: account.errorCategory,
    errorMessage: account.errorMessage,
    backfillMode: account.backfillMode as BackfillMode | null,
    backfillSince: account.backfillSince?.toISOString() ?? null,
    testData: isMockProviderId(account.externalAccountId),
    ...(comments ? { commentsCollected: comments.collected, commentsNotCollectedReason: comments.reason } : {}),
  };
}

/** One stored comment as the read API and `list_comments` return it. */
export function toCommentSummary(row: {
  comment: typeof contentComments.$inferSelect;
  content: typeof contentItems.$inferSelect;
  account: typeof accounts.$inferSelect;
}): CommentSummary {
  return {
    id: row.comment.id,
    account_id: row.account.id,
    video_id: row.content.externalContentId,
    video_title: row.content.title,
    channel: row.account.displayName,
    text: row.comment.commentText,
    author: row.comment.authorDisplayName,
    published_at: row.comment.publishedAt?.toISOString() ?? null,
    like_count: row.comment.likeCount,
    url: row.content.permalink,
  };
}

export function sortValueOf(item: SafeContentItem, sort: ContentSortKey): number | string | null {
  if (sort === "publishedAt") return item.publishedAt;
  if (sort === "views") return item.metrics.views ?? null;
  // averageViewedPercentage lives in `metrics` (it is a raw provider metric),
  // not in `derived`, so it needs its own branch before the generic lookup.
  if (sort === "averageViewedPercentage") return item.metrics.averageViewedPercentage ?? null;
  return item.derived[sort] ?? null;
}

export type SortKey = { sortValue: number | string | null; id: string };

// The single source of truth for "does key A come before key B" under a given
// direction. `sortContentItems` and the cursor keyset lookup both call this so
// their two notions of order can never drift apart. A null sort value always
// sorts last regardless of direction, and ties break on id ascending
// regardless of direction, so an unavailable metric or a tied value never
// masquerades as the best/worst result and pagination stays stable.
export function compareSortKeys(a: SortKey, b: SortKey, dir: "asc" | "desc"): number {
  const direction = dir === "asc" ? 1 : -1;
  if (a.sortValue === null && b.sortValue === null) {
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }
  if (a.sortValue === null) return 1;
  if (b.sortValue === null) return -1;
  if (a.sortValue === b.sortValue) {
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }
  return a.sortValue < b.sortValue ? -direction : direction;
}

export function sortContentItems(
  items: SafeContentItem[],
  sort: ContentSortKey,
  dir: "asc" | "desc",
): SafeContentItem[] {
  return [...items].sort((left, right) =>
    compareSortKeys(
      { sortValue: sortValueOf(left, sort), id: left.id },
      { sortValue: sortValueOf(right, sort), id: right.id },
      dir,
    ),
  );
}

// Resumes pagination by keyset comparison against the cursor's own
// (sortValue, id) position, using the exact same ordering `sortContentItems`
// produced. This must NOT look the cursor's id up in `sortedItems` and index
// past it: if the item behind that id was reclassified out of the filtered
// set (or otherwise vanished) between requests, an id lookup fails and would
// silently restart pagination at the beginning, serving duplicates with no
// signal anything went wrong. Keyset comparison instead finds the first item
// that sorts strictly after the cursor's position, which is correct whether
// or not that exact item is still present. When nothing sorts after the
// cursor, the caller has reached the end of the set (returns
// `sortedItems.length`), not the start.
export function indexAfterCursor(
  sortedItems: SafeContentItem[],
  cursor: ContentCursor,
  sort: ContentSortKey,
  dir: "asc" | "desc",
): number {
  const index = sortedItems.findIndex(
    (item) => compareSortKeys({ sortValue: sortValueOf(item, sort), id: item.id }, cursor, dir) > 0,
  );
  return index < 0 ? sortedItems.length : index;
}

// Assigns each item's percentileRank from `rankBasis` — the global full
// short-form ranking basis (see `listGlobalRankBasis`) — rather than from the
// (possibly filtered) `items` list itself. A rank must not shift just because
// a platform/account/date/search filter narrowed which items are visible.
export function annotatePercentileRanks(items: SafeContentItem[], rankBasis: RankBasis[]): void {
  const ranks = percentileRankAcross(rankBasis);
  for (const item of items) {
    item.derived.percentileRank = ranks.get(item.id) ?? null;
  }
}
