import { and, asc, desc, eq, gte, lt, sql } from "drizzle-orm";

import type {
  AccountAnalyticsData,
  AccountAnalyticsDateRange,
  AccountAnalyticsTimelinePoint,
} from "../services/account-analytics.js";
import type { Database } from "./client.js";
import { toSafeAccountSummary, toSafeContentItem } from "./content-mapping.js";
import {
  accounts,
  accountMetricSnapshots,
  contentItems,
  contentMetricSnapshots,
  syncRuns,
} from "./schema.js";

function toIsoTimestamp(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toOptionalNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Fetches account analytics data without scanning or deserializing full-table
 * JSONB history (`raw_metadata` / `native_metrics`) into Node:
 * - Queries 2..5 run concurrently once account existence is verified.
 * - Latest item metrics use `INNER JOIN LATERAL (... ORDER BY captured_at DESC LIMIT 1)`
 *   backed by `content_snapshots_content_captured_desc_idx` (one index seek per video).
 * - The engagement timeline is aggregated inside PostgreSQL (`GROUP BY captured_at` +
 *   `percentile_cont(0.5)`), covered by the same index without heap/TOAST reads.
 */
export async function queryAccountAnalyticsData(
  db: Database,
  accountId: string,
  range: AccountAnalyticsDateRange,
): Promise<AccountAnalyticsData | null> {
  const accountRows = await db
    .select()
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  const account = accountRows[0];
  if (!account) return null;

  const accountCapturedAtFilters = [
    eq(accountMetricSnapshots.accountId, accountId),
    ...(range.from ? [gte(accountMetricSnapshots.capturedAt, range.from)] : []),
    ...(range.toExclusive ? [lt(accountMetricSnapshots.capturedAt, range.toExclusive)] : []),
  ];
  const contentCapturedAtFilters = [
    ...(range.from ? [gte(contentMetricSnapshots.capturedAt, range.from)] : []),
    ...(range.toExclusive ? [lt(contentMetricSnapshots.capturedAt, range.toExclusive)] : []),
  ];

  const latestSnapshotSubquery = db
    .select({
      capturedAt: contentMetricSnapshots.capturedAt,
      views: contentMetricSnapshots.views,
      engagedViews: contentMetricSnapshots.engagedViews,
      likes: contentMetricSnapshots.likes,
      comments: contentMetricSnapshots.comments,
      shares: contentMetricSnapshots.shares,
      saves: contentMetricSnapshots.saves,
      reach: contentMetricSnapshots.reach,
      watchTimeMinutes: contentMetricSnapshots.watchTimeMinutes,
      averageWatchTimeSeconds: contentMetricSnapshots.averageWatchTimeSeconds,
      averageViewedPercentage: contentMetricSnapshots.averageViewedPercentage,
      followersGained: contentMetricSnapshots.followersGained,
    })
    .from(contentMetricSnapshots)
    .where(and(
      eq(contentMetricSnapshots.contentId, contentItems.id),
      ...contentCapturedAtFilters,
    ))
    .orderBy(desc(contentMetricSnapshots.capturedAt))
    .limit(1)
    .as("latest_snapshot");

  const [latestSyncRows, audienceRows, latestContentRows, timelineRows] = await Promise.all([
    db
      .select({ errorCategory: syncRuns.errorCategory })
      .from(syncRuns)
      .where(eq(syncRuns.accountId, accountId))
      .orderBy(desc(syncRuns.startedAt))
      .limit(1),
    db
      .select({
        capturedAt: accountMetricSnapshots.capturedAt,
        followers: accountMetricSnapshots.followers,
        channelWatchTimeMinutes: accountMetricSnapshots.channelWatchTimeMinutes,
      })
      .from(accountMetricSnapshots)
      .where(and(...accountCapturedAtFilters))
      .orderBy(desc(accountMetricSnapshots.capturedAt)),
    db
      .select({
        content: {
          id: contentItems.id,
          accountId: contentItems.accountId,
          provider: contentItems.provider,
          contentType: contentItems.contentType,
          classificationStatus: contentItems.classificationStatus,
          title: contentItems.title,
          permalink: contentItems.permalink,
          thumbnailUrl: contentItems.thumbnailUrl,
          publishedAt: contentItems.publishedAt,
        },
        snapshot: {
          capturedAt: latestSnapshotSubquery.capturedAt,
          views: latestSnapshotSubquery.views,
          engagedViews: latestSnapshotSubquery.engagedViews,
          likes: latestSnapshotSubquery.likes,
          comments: latestSnapshotSubquery.comments,
          shares: latestSnapshotSubquery.shares,
          saves: latestSnapshotSubquery.saves,
          reach: latestSnapshotSubquery.reach,
          watchTimeMinutes: latestSnapshotSubquery.watchTimeMinutes,
          averageWatchTimeSeconds: latestSnapshotSubquery.averageWatchTimeSeconds,
          averageViewedPercentage: latestSnapshotSubquery.averageViewedPercentage,
          followersGained: latestSnapshotSubquery.followersGained,
        },
      })
      .from(contentItems)
      .innerJoinLateral(latestSnapshotSubquery, sql`true`)
      .where(eq(contentItems.accountId, accountId)),
    db
      .select({
        capturedAt: contentMetricSnapshots.capturedAt,
        value: sql<number | null>`percentile_cont(0.5) within group (order by ${contentMetricSnapshots.engagementRate})`,
        sampleSize: sql<number>`count(${contentMetricSnapshots.engagementRate})::int`,
      })
      .from(contentMetricSnapshots)
      .innerJoin(contentItems, eq(contentItems.id, contentMetricSnapshots.contentId))
      .where(and(
        eq(contentItems.accountId, accountId),
        ...contentCapturedAtFilters,
      ))
      .groupBy(contentMetricSnapshots.capturedAt)
      .orderBy(asc(contentMetricSnapshots.capturedAt)),
  ]);

  const engagementTimelinePoints: AccountAnalyticsTimelinePoint[] = timelineRows.map((row) => ({
    capturedAt: toIsoTimestamp(row.capturedAt),
    value: toOptionalNumber(row.value),
    sampleSize: Number(row.sampleSize ?? 0),
  }));

  return {
    account: toSafeAccountSummary(account),
    analyticsDegraded: latestSyncRows[0]?.errorCategory === "analytics_degraded",
    audienceHistory: audienceRows.map((row) => ({
      capturedAt: toIsoTimestamp(row.capturedAt),
      value: row.followers ?? null,
    })),
    channelWatchTimeHistory: audienceRows.map((row) => ({
      capturedAt: toIsoTimestamp(row.capturedAt),
      value: row.channelWatchTimeMinutes ?? null,
    })),
    items: latestContentRows.map((row) =>
      toSafeContentItem(row.content, account, {
        ...row.snapshot,
        capturedAt: row.snapshot.capturedAt instanceof Date
          ? row.snapshot.capturedAt
          : new Date(row.snapshot.capturedAt),
      }),
    ),
    history: [],
    engagementTimelinePoints,
  };
}
