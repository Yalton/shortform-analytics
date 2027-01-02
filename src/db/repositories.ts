import {
  and,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import type { SafeError } from "../domain/errors.js";
import type { AuthAlertStore, PendingAuthAlert } from "../services/alerts.js";
import type { BackfillMode, BackfillSelection } from "../domain/setup.js";
import type { ProviderAccount, ProviderContentComment, ProviderSyncPayload } from "../providers/types.js";
import { isProviderName } from "../providers/registry.js";
import type { ContentQuery } from "../services/content-query.js";
import { encodeCursor } from "../services/content-query.js";
import type { CommentQuery, CommentSummary } from "../services/comments.js";
import {
  buildCombinedDetailSummary,
  combinePlatformGroup,
  CONTENT_DETAIL_SNAPSHOT_LIMIT,
  mergeCrossPlatformItems,
  mergeRankBasis,
  type ContentPage,
  type ContentDetail,
  type RankBasis,
  type SafeAccountSummary,
} from "../services/leaderboard.js";
import { median, RATE_KEYS } from "../services/overview.js";
import type { OverviewAudienceHistoryPoint, OverviewHistoryPoint, OverviewRateKey } from "../services/overview.js";
import type { SyncAccountContext, SyncRepository } from "../services/sync.js";
import type { AccountAnalyticsData, AccountAnalyticsDateRange } from "../services/account-analytics.js";
import { queryAccountAnalyticsData } from "./account-analytics-query.js";
import type { Database } from "./client.js";
import * as schema from "./schema.js";
import {
  accounts,
  accountMetricSnapshots,
  contentComments,
  contentItems,
  contentMetricSnapshots,
  providerConnections,
  syncRuns,
} from "./schema.js";
import {
  annotatePercentileRanks,
  indexAfterCursor,
  preserveKnownClassification,
  sortContentItems,
  toContentSnapshotRow,
  toCommentSummary,
  toSafeAccountSummary,
  toSafeContentItem,
  toSafeContentSnapshot,
  sortValueOf,
} from "./content-mapping.js";

export {
  annotatePercentileRanks,
  compareSortKeys,
  indexAfterCursor,
  preserveKnownClassification,
  sortContentItems,
  sortValueOf,
  toContentSnapshotRow,
  toSafeContentItem,
  toSafeContentSnapshot,
  type SortKey,
} from "./content-mapping.js";
export { DrizzleAuthStore, DrizzleOAuthStateStore } from "./auth-stores.js";
export {
  DrizzleProviderConnectionStore,
  DrizzleYouTubeConnectionStore,
  type ProviderConnectionInput,
} from "./connection-store.js";
export { DrizzleProviderAppConfigStore, type ProviderAppConfigStore, type StoredProviderAppConfig } from "./provider-config-store.js";

export class DrizzleAnalyticsRepository implements SyncRepository, AuthAlertStore {
  constructor(
    private readonly db: Database,
    private readonly pool?: Pool,
    /** youtubeApiKey: a YouTube Data API key reads public comments (bead sfa-ezc). */
    private readonly commentAccess: { youtubeApiKey?: boolean | (() => Promise<boolean>) } = {},
  ) {}

  async withInitialSyncLease<T>(
    operation: (repository: SyncRepository) => Promise<T>,
  ): Promise<{ acquired: true; value: T } | { acquired: false }> {
    if (!this.pool) throw new Error("A PostgreSQL pool is required for initial sync coordination");

    const client = await this.pool.connect();
    let acquired = false;
    try {
      const result = await client.query<{ acquired: boolean }>(
        "select pg_try_advisory_lock(hashtext($1), hashtext($2)) as acquired",
        ["shortform-analytics", "initial-sync"],
      );
      acquired = Boolean(result.rows[0]?.acquired);
      if (!acquired) return { acquired: false };

      const leaseDatabase = drizzle({ client, schema });
      const leaseRepository = new DrizzleAnalyticsRepository(leaseDatabase, this.pool);
      return { acquired: true, value: await operation(leaseRepository) };
    } finally {
      if (acquired) {
        await client
          .query(
            "select pg_advisory_unlock(hashtext($1), hashtext($2))",
            ["shortform-analytics", "initial-sync"],
          )
          .catch(() => {
            // Releasing the client also releases the session lock if the
            // connection has failed before the explicit unlock.
          });
      }
      client.release();
    }
  }

  async listAccountIds(): Promise<string[]> {
    const rows = await this.db
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(isNotNull(accounts.backfillMode), isNotNull(accounts.lastSuccessfulSync)));
    return rows.map((row) => row.id);
  }

  async initializePendingAccounts(selection: BackfillSelection): Promise<string[]> {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .update(accounts)
        .set({
          backfillMode: selection.mode,
          backfillSince: selection.mode === "since" ? selection.since : null,
          status: "initializing",
          errorCategory: null,
          errorMessage: null,
        })
        .where(or(isNull(accounts.backfillMode), isNull(accounts.lastSuccessfulSync)))
        .returning({ id: accounts.id });
      return rows.map((row) => row.id);
    });
  }

  async getAccountContext(accountId: string): Promise<SyncAccountContext | null> {
    const rows = await this.db
      .select({ account: accounts, connection: providerConnections })
      .from(accounts)
      .innerJoin(providerConnections, eq(accounts.connectionId, providerConnections.id))
      .where(eq(accounts.id, accountId))
      .limit(1);
    const row = rows[0];
    if (!row || !isProviderName(row.account.provider)) return null;
    const account: ProviderAccount = {
      provider: row.account.provider,
      externalId: row.account.externalAccountId,
      providerUserId: row.connection.providerUserId,
      displayName: row.account.displayName,
      handle: row.account.handle,
      profileUrl: row.account.profileUrl ?? `https://www.youtube.com/channel/${row.account.externalAccountId}`,
      avatarUrl: row.account.avatarUrl,
      accountType: row.account.accountType ?? "youtube_channel",
      followerCount: row.account.followerCount,
      uploadsPlaylistId: row.account.uploadsPlaylistId,
      nativeMetadata: {},
    };
    return {
      accountId: row.account.id,
      connectionId: row.connection.id,
      provider: row.account.provider,
      account,
      accessTokenCiphertext: row.connection.accessTokenCiphertext,
      refreshTokenCiphertext: row.connection.refreshTokenCiphertext,
      tokenExpiresAt: row.connection.tokenExpiresAt,
      backfillMode: row.account.backfillMode as BackfillMode | null,
      backfillSince: row.account.backfillSince,
    };
  }

  async createSyncRun(input: { accountId: string; provider: string; correlationId: string }): Promise<string> {
    const rows = await this.db
      .insert(syncRuns)
      .values({
        accountId: input.accountId,
        provider: input.provider,
        status: "running",
        correlationId: input.correlationId,
      })
      .returning({ id: syncRuns.id });
    const row = rows[0];
    if (!row) throw new Error("Could not create sync run");
    await this.db
      .update(accounts)
      .set({ lastAttemptedSync: new Date() })
      .where(eq(accounts.id, input.accountId));
    return row.id;
  }

  async listAccountIdsWithRunningSyncRuns(startedBefore: Date): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ accountId: syncRuns.accountId })
      .from(syncRuns)
      .where(and(eq(syncRuns.status, "running"), lt(syncRuns.startedAt, startedBefore)));
    return rows.map((row) => row.accountId);
  }

  async failRunningSyncRuns(accountId: string, startedBefore: Date, finishedAt: Date): Promise<number> {
    const rows = await this.db
      .update(syncRuns)
      .set({
        status: "failed",
        finishedAt,
        errorCategory: "interrupted",
        errorMessage: "The sync process stopped before this run finished.",
      })
      .where(
        and(
          eq(syncRuns.accountId, accountId),
          eq(syncRuns.status, "running"),
          lt(syncRuns.startedAt, startedBefore),
        ),
      )
      .returning({ id: syncRuns.id });
    return rows.length;
  }

  async withAccountLease<T>(
    accountId: string,
    operation: (repository: DrizzleAnalyticsRepository) => Promise<T>,
  ): Promise<{ acquired: true; value: T } | { acquired: false }> {
    return this.db.transaction(async (tx) => {
      const lock = await tx.execute(
        sql`select pg_try_advisory_xact_lock(hashtext(${accountId})) as acquired`,
      );
      const acquired = Boolean((lock.rows[0] as { acquired?: boolean } | undefined)?.acquired);
      if (!acquired) return { acquired: false as const };
      const transactionRepository = new DrizzleAnalyticsRepository(tx as unknown as Database);
      return {
        acquired: true as const,
        value: await operation(transactionRepository),
      };
    });
  }

  async persistSuccessfulSync(
    accountId: string,
    _syncRunId: string,
    payload: ProviderSyncPayload,
    capturedAt: Date,
    selection: BackfillSelection,
  ): Promise<{ itemsProcessed: number }> {
    const contentToPersist =
      selection.mode === "since"
        ? payload.content.filter(
            (item) => item.publishedAt !== null && item.publishedAt >= selection.since!,
          )
        : payload.content;

    await this.db
      .update(accounts)
      .set({
        displayName: payload.account.displayName,
        handle: payload.account.handle,
        profileUrl: payload.account.profileUrl,
        avatarUrl: payload.account.avatarUrl,
        uploadsPlaylistId: payload.account.uploadsPlaylistId,
        followerCount: payload.account.followerCount,
        status: "healthy",
        errorCategory: null,
        errorMessage: null,
        authAlertSentAt: null,
        lastSuccessfulSync: capturedAt,
        backfillMode: selection.mode === "metadata_only" ? "all" : selection.mode,
        backfillSince: selection.mode === "since" ? selection.since : null,
      })
      .where(eq(accounts.id, accountId));

    if (selection.mode !== "metadata_only") {
      await this.db.insert(accountMetricSnapshots).values({
        accountId,
        capturedAt,
        followers: payload.accountMetrics.followers,
        channelWatchTimeMinutes: payload.accountMetrics.channelWatchTimeMinutes ?? null,
        totalLikes: payload.accountMetrics.totalLikes,
        totalViews: payload.accountMetrics.totalViews,
        contentCount:
          selection.mode === "since" ? contentToPersist.length : payload.accountMetrics.contentCount,
        nativeMetrics: payload.accountMetrics.nativeMetrics,
      });
    }

    const contentIdsByExternalId = new Map<string, string>();
    for (const item of contentToPersist) {
      const existingRows = await this.db
        .select({
          contentType: contentItems.contentType,
          classificationStatus: contentItems.classificationStatus,
          classificationSource: contentItems.classificationSource,
        })
        .from(contentItems)
        .where(
          and(
            eq(contentItems.provider, payload.account.provider),
            eq(contentItems.accountId, accountId),
            eq(contentItems.externalContentId, item.externalId),
          ),
        )
        .limit(1);
      const classification = preserveKnownClassification(item, existingRows[0]);
      const rows = await this.db
        .insert(contentItems)
        .values({
          accountId,
          provider: payload.account.provider,
          externalContentId: item.externalId,
          contentType: classification.contentType,
          classificationStatus: classification.classificationStatus,
          classificationSource: classification.classificationSource,
          title: item.title,
          permalink: item.permalink,
          thumbnailUrl: item.thumbnailUrl,
          publishedAt: item.publishedAt,
          durationSeconds: item.durationSeconds,
          lastMetadataSyncAt: capturedAt,
          rawMetadata: item.nativeMetadata,
        })
        .onConflictDoUpdate({
          target: [contentItems.provider, contentItems.accountId, contentItems.externalContentId],
          set: {
            contentType: classification.contentType,
            classificationStatus: classification.classificationStatus,
            classificationSource: classification.classificationSource,
            title: item.title,
            permalink: item.permalink,
            thumbnailUrl: item.thumbnailUrl,
            publishedAt: item.publishedAt,
            durationSeconds: item.durationSeconds,
            lastMetadataSyncAt: capturedAt,
            rawMetadata: item.nativeMetadata,
          },
        })
        .returning({ id: contentItems.id });
      const content = rows[0];
      if (!content) throw new Error("Could not save content item");
      contentIdsByExternalId.set(item.externalId, content.id);
      if (selection.mode !== "metadata_only") {
        await this.db.insert(contentMetricSnapshots).values(
          toContentSnapshotRow({
            contentId: content.id,
            capturedAt,
            publishedAt: item.publishedAt,
            providerMetricAt: item.providerMetricAt,
            metrics: item.metrics,
            nativeMetrics: item.nativeMetrics,
          }),
        );
      }
    }
    await this.persistComments(accountId, payload, contentIdsByExternalId);
    return { itemsProcessed: contentToPersist.length };
  }

  /**
   * Stores the comments ingested during a sync (bead sfa-dpg), deduped by the
   * provider comment id via the content_comments unique index: a comment seen
   * again on the next sync updates its text, author, like count and last-seen
   * time instead of inserting a duplicate. Comments for content this run did
   * not re-persist (e.g. filtered out by a "since" backfill) are attached to
   * the already-stored content row when it exists.
   */
  private async persistComments(
    accountId: string,
    payload: ProviderSyncPayload,
    contentIdsByExternalId: Map<string, string>,
  ): Promise<void> {
    const comments = payload.comments ?? [];
    if (comments.length === 0) return;

    const missingExternalIds = [
      ...new Set(comments.map((comment) => comment.contentExternalId)),
    ].filter((externalId) => !contentIdsByExternalId.has(externalId));
    if (missingExternalIds.length > 0) {
      const existing = await this.db
        .select({ id: contentItems.id, externalContentId: contentItems.externalContentId })
        .from(contentItems)
        .where(
          and(
            eq(contentItems.provider, payload.account.provider),
            eq(contentItems.accountId, accountId),
            inArray(contentItems.externalContentId, missingExternalIds),
          ),
        );
      for (const row of existing) {
        contentIdsByExternalId.set(row.externalContentId, row.id);
      }
    }

    for (const comment of comments) {
      const contentId = contentIdsByExternalId.get(comment.contentExternalId);
      if (!contentId) continue;
      await this.db
        .insert(contentComments)
        .values({
          contentId,
          provider: payload.account.provider,
          externalCommentId: comment.externalCommentId,
          authorDisplayName: comment.authorDisplayName,
          commentText: comment.textDetail,
          publishedAt: comment.publishedAt,
          likeCount: comment.likeCount,
          lastSeenAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [contentComments.contentId, contentComments.externalCommentId],
          set: {
            authorDisplayName: comment.authorDisplayName,
            commentText: comment.textDetail,
            publishedAt: comment.publishedAt,
            likeCount: comment.likeCount,
            lastSeenAt: new Date(),
          },
        });
    }
  }

  /**
   * Newest-first comments across all accounts (bead sfa-dpg), or one
   * account's when `query.accountId` is set (bead sfa-72o). A positive
   * `query.sinceDays` limits rows to that publication window and drops
   * comments without a published time, which the window cannot place.
   * `sinceDays <= 0` means an unbounded all-time query: no published-at
   * filter at all, so every stored comment is eligible regardless of when
   * (or whether) it was published.
   */
  async listComments(query: CommentQuery, now: Date = new Date()): Promise<CommentSummary[]> {
    const since =
      query.sinceDays > 0 ? new Date(now.getTime() - query.sinceDays * 24 * 60 * 60 * 1000) : null;
    const rows = await this.db
      .select({ comment: contentComments, content: contentItems, account: accounts })
      .from(contentComments)
      .innerJoin(contentItems, eq(contentItems.id, contentComments.contentId))
      .innerJoin(accounts, eq(accounts.id, contentItems.accountId))
      .where(and(
        since ? gte(contentComments.publishedAt, since) : undefined,
        query.accountId ? eq(contentItems.accountId, query.accountId) : undefined,
      ))
      .orderBy(desc(contentComments.publishedAt))
      .limit(query.limit);

    return rows.map(toCommentSummary);
  }

  async updateConnectionTokens(input: {
    connectionId: string;
    expectedAccessTokenCiphertext: string;
    accessTokenCiphertext: string;
    refreshTokenCiphertext: string | null;
    tokenExpiresAt: Date | null;
    refreshedAt: Date;
  }): Promise<boolean> {
    const rows = await this.db
      .update(providerConnections)
      .set({
        accessTokenCiphertext: input.accessTokenCiphertext,
        refreshTokenCiphertext: input.refreshTokenCiphertext,
        tokenExpiresAt: input.tokenExpiresAt,
        lastRefreshAt: input.refreshedAt,
        status: "healthy",
        lastErrorAt: null,
      })
      .where(
        and(
          eq(providerConnections.id, input.connectionId),
          eq(providerConnections.accessTokenCiphertext, input.expectedAccessTokenCiphertext),
        ),
      )
      .returning({ id: providerConnections.id });
    return rows.length > 0;
  }

  async finishSyncRun(
    syncRunId: string,
    result: {
      status: "completed" | "already_running" | "failed";
      finishedAt: Date;
      pagesProcessed?: number;
      itemsProcessed?: number;
      error?: SafeError;
      degraded?: { message: string };
    },
  ): Promise<void> {
    await this.db
      .update(syncRuns)
      .set({
        status: result.status,
        finishedAt: result.finishedAt,
        ...(result.pagesProcessed === undefined ? {} : { pagesProcessed: result.pagesProcessed }),
        ...(result.itemsProcessed === undefined ? {} : { itemsProcessed: result.itemsProcessed }),
        errorCategory: result.error?.category ?? (result.degraded ? "analytics_degraded" : null),
        errorMessage: result.error?.message ?? result.degraded?.message ?? null,
      })
      .where(eq(syncRuns.id, syncRunId));
  }

  async pendingAuthAlert(accountId: string): Promise<PendingAuthAlert | null> {
    const rows = await this.db
      .select({
        accountId: accounts.id,
        provider: accounts.provider,
        displayName: accounts.displayName,
        lastSuccessfulSync: accounts.lastSuccessfulSync,
      })
      .from(accounts)
      .where(
        and(
          eq(accounts.id, accountId),
          eq(accounts.status, "stale"),
          eq(accounts.errorCategory, "authentication"),
          isNull(accounts.authAlertSentAt),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async markAuthAlertSent(accountId: string, sentAt: Date): Promise<void> {
    await this.db
      .update(accounts)
      .set({ authAlertSentAt: sentAt })
      .where(eq(accounts.id, accountId));
  }

  async markAccountStale(accountId: string, error: SafeError): Promise<void> {
    await this.db
      .update(accounts)
      .set({
        status: "stale",
        errorCategory: error.category,
        errorMessage: error.message,
        lastAttemptedSync: new Date(),
      })
      .where(eq(accounts.id, accountId));
  }

  async markAccountStaleAndFinishSyncRun(
    accountId: string,
    syncRunId: string,
    error: SafeError,
    finishedAt: Date,
    connectionId: string,
    expectedAccessTokenCiphertext: string,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .update(accounts)
        .set({
          status: "stale",
          errorCategory: error.category,
          errorMessage: error.message,
          lastAttemptedSync: finishedAt,
        })
        .where(
          and(
            eq(accounts.id, accountId),
            eq(accounts.connectionId, connectionId),
            sql`exists (
              select 1 from ${providerConnections}
              where ${providerConnections.id} = ${accounts.connectionId}
                and ${providerConnections.accessTokenCiphertext} = ${expectedAccessTokenCiphertext}
            )`,
          ),
        );
      await tx
        .update(syncRuns)
        .set({
          status: "failed",
          finishedAt,
          errorCategory: error.category,
          errorMessage: error.message,
        })
        .where(eq(syncRuns.id, syncRunId));
    });
  }

  async listAccounts(): Promise<SafeAccountSummary[]> {
    const rows = await this.db.select().from(accounts).orderBy(accounts.displayName);
    const latestRows = await this.db
      .select({
        accountId: syncRuns.accountId,
        status: syncRuns.status,
        pagesProcessed: syncRuns.pagesProcessed,
        itemsProcessed: syncRuns.itemsProcessed,
      })
      .from(syncRuns)
      .where(ne(syncRuns.status, "already_running"))
      .orderBy(syncRuns.accountId, desc(syncRuns.startedAt));
    const latestByAccount = new Map<string, (typeof latestRows)[number]>();
    for (const latest of latestRows) {
      if (!latestByAccount.has(latest.accountId)) latestByAccount.set(latest.accountId, latest);
    }
    const connectionRows = await this.db
      .select({ id: providerConnections.id, scopes: providerConnections.scopes })
      .from(providerConnections);
    const scopesByConnection = new Map(connectionRows.map((connection) => [connection.id, connection.scopes]));
    const youtubeApiKey = typeof this.commentAccess.youtubeApiKey === "function" ? await this.commentAccess.youtubeApiKey() : Boolean(this.commentAccess.youtubeApiKey);
    return rows.map((row) => ({
      ...toSafeAccountSummary(row, scopesByConnection.get(row.connectionId) ?? [], { youtubeApiKey }),
      latestSyncStatus: latestByAccount.get(row.id)?.status ?? null,
      latestSyncPagesProcessed: latestByAccount.get(row.id)?.pagesProcessed ?? null,
      latestSyncItemsProcessed: latestByAccount.get(row.id)?.itemsProcessed ?? null,
    }));
  }

  async listContent(query: ContentQuery): Promise<ContentPage> {
    const filters: SQL[] = [];
    if (query.platform) filters.push(eq(contentItems.provider, query.platform));
    if (query.accountId) filters.push(eq(contentItems.accountId, query.accountId));
    if (query.contentType === "short") {
      filters.push(eq(contentItems.classificationStatus, "short"));
    } else if (query.contentType === "long") {
      filters.push(eq(contentItems.classificationStatus, "not_short"));
    } else if (query.contentType === "unknown") {
      filters.push(eq(contentItems.classificationStatus, "unknown"));
    }
    if (query.from) filters.push(gte(contentItems.publishedAt, query.from));
    if (query.to) filters.push(lte(contentItems.publishedAt, query.to));
    if (query.search) filters.push(ilike(contentItems.title, `%${query.search}%`));

    const rows = await this.db
      .select({ content: contentItems, account: accounts })
      .from(contentItems)
      .innerJoin(accounts, eq(contentItems.accountId, accounts.id))
      .where(filters.length > 0 ? and(...filters) : undefined);

    if (rows.length === 0) return { items: [], nextCursor: null };

    const ids = rows.map((row) => row.content.id);
    const snapshotRows = await this.db
      .select()
      .from(contentMetricSnapshots)
      .where(inArray(contentMetricSnapshots.contentId, ids))
      .orderBy(contentMetricSnapshots.contentId, desc(contentMetricSnapshots.capturedAt));

    const byContent = new Map<string, typeof snapshotRows>();
    for (const snapshot of snapshotRows) {
      const bucket = byContent.get(snapshot.contentId);
      if (bucket) {
        if (bucket.length < 2) bucket.push(snapshot);
      } else {
        byContent.set(snapshot.contentId, [snapshot]);
      }
    }

    const rawItems = rows.map((row) => {
      const snapshots = byContent.get(row.content.id) ?? [];
      return toSafeContentItem(row.content, row.account, snapshots[0], snapshots[1]);
    });

    const merged = query.platform === null;
    const items = merged ? mergeCrossPlatformItems(rawItems) : rawItems;
    const rankBasis = await this.listGlobalRankBasis(merged);
    annotatePercentileRanks(items, rankBasis);

    const sorted = sortContentItems(items, query.sort, query.dir);
    const start = query.cursor
      ? indexAfterCursor(sorted, query.cursor, query.sort, query.dir)
      : 0;
    const page = sorted.slice(start, start + query.limit);
    const last = page[page.length - 1];
    const hasMore = start + query.limit < sorted.length;

    return {
      items: page,
      nextCursor:
        hasMore && last
          ? encodeCursor({ sortValue: sortValueOf(last, query.sort), id: last.id })
          : null,
    };
  }

  async getContentDetail(
    contentId: string,
    options?: { platform?: string | null | undefined },
  ): Promise<ContentDetail | null> {
    const rows = await this.db
      .select({ content: contentItems, account: accounts })
      .from(contentItems)
      .innerJoin(accounts, eq(contentItems.accountId, accounts.id))
      .where(eq(contentItems.id, contentId))
      .limit(1);
    const baseRow = rows[0];
    if (!baseRow) return null;

    let targetRow = baseRow;
    let siblingRows: typeof rows = [baseRow];
    if (baseRow.content.title !== null && baseRow.content.title !== "") {
      const queriedSiblings = await this.db
        .select({ content: contentItems, account: accounts })
        .from(contentItems)
        .innerJoin(accounts, eq(contentItems.accountId, accounts.id))
        .where(eq(contentItems.title, baseRow.content.title))
        .limit(100);
      if (Array.isArray(queriedSiblings) && queriedSiblings.length > 0) {
        siblingRows = queriedSiblings;
      }
    }

    const platformFilter = options?.platform ?? null;
    if (platformFilter) {
      const matched =
        baseRow.content.provider === platformFilter
          ? baseRow
          : siblingRows.find((candidate) => candidate.content.provider === platformFilter);
      if (!matched) return null;
      targetRow = matched;
    }

    const snapshots = await this.db
      .select()
      .from(contentMetricSnapshots)
      .where(eq(contentMetricSnapshots.contentId, targetRow.content.id))
      .orderBy(desc(contentMetricSnapshots.capturedAt))
      .limit(CONTENT_DETAIL_SNAPSHOT_LIMIT);

    const distinctProviders = new Set(siblingRows.map((entry) => entry.content.provider));
    let crossPlatform: Pick<ContentDetail, "platforms" | "combined"> = {};
    if (!platformFilter && distinctProviders.size >= 2) {
      const siblingIds = siblingRows.map((entry) => entry.content.id);
      const siblingSnapshots = await this.db
        .select()
        .from(contentMetricSnapshots)
        .where(inArray(contentMetricSnapshots.contentId, siblingIds))
        .orderBy(contentMetricSnapshots.contentId, desc(contentMetricSnapshots.capturedAt));
      const bySibling = new Map<string, typeof siblingSnapshots>();
      for (const snap of siblingSnapshots) {
        const bucket = bySibling.get(snap.contentId);
        if (bucket) {
          if (bucket.length < 2) bucket.push(snap);
        } else {
          bySibling.set(snap.contentId, [snap]);
        }
      }
      const groupItems = siblingRows.map((entry) => {
        const snaps = bySibling.get(entry.content.id) ?? [];
        return toSafeContentItem(entry.content, entry.account, snaps[0], snaps[1]);
      });
      const mergedItem = combinePlatformGroup(groupItems);
      crossPlatform = {
        ...(mergedItem.platforms ? { platforms: mergedItem.platforms } : {}),
        combined: buildCombinedDetailSummary(groupItems),
      };
    }

    return {
      id: targetRow.content.id,
      accountId: targetRow.content.accountId,
      title: targetRow.content.title,
      provider: targetRow.content.provider,
      contentType: targetRow.content.contentType,
      classificationStatus: targetRow.content.classificationStatus,
      permalink: targetRow.content.permalink,
      thumbnailUrl: targetRow.content.thumbnailUrl,
      durationSeconds: targetRow.content.durationSeconds,
      publishedAt: targetRow.content.publishedAt?.toISOString() ?? null,
      firstSeenAt: targetRow.content.firstSeenAt.toISOString(),
      lastMetadataSyncAt: targetRow.content.lastMetadataSyncAt?.toISOString() ?? null,
      account: {
        id: targetRow.account.id,
        provider: targetRow.account.provider,
        displayName: targetRow.account.displayName,
        status: targetRow.account.status,
        errorCategory: targetRow.account.errorCategory,
        errorMessage: targetRow.account.errorMessage,
        lastSuccessfulSync: targetRow.account.lastSuccessfulSync?.toISOString() ?? null,
        lastAttemptedSync: targetRow.account.lastAttemptedSync?.toISOString() ?? null,
      },
      snapshots: snapshots.map(toSafeContentSnapshot),
      ...crossPlatform,
    };
  }

  async getAccountAnalyticsData(
    accountId: string,
    range: AccountAnalyticsDateRange,
  ): Promise<AccountAnalyticsData | null> {
    return queryAccountAnalyticsData(this.db, accountId, range);
  }

  async latestSyncStateByAccount(): Promise<Map<string, boolean>> {
    const rows = await this.db
      .select({
        accountId: syncRuns.accountId,
        errorCategory: syncRuns.errorCategory,
        startedAt: syncRuns.startedAt,
      })
      .from(syncRuns)
      .orderBy(syncRuns.accountId, desc(syncRuns.startedAt));

    const degraded = new Map<string, boolean>();
    for (const row of rows) {
      if (degraded.has(row.accountId)) continue;
      degraded.set(row.accountId, row.errorCategory === "analytics_degraded");
    }
    return degraded;
  }

  /**
   * Returns the global ranking basis for every connected account's short-form
   * content: one row per short-form item with the metric (views, from its
   * latest non-null snapshot) that percentileRank is based on. Unlike `listContent`,
   * this is never filtered by platform, account, content type, date range, or
   * search — percentileRank must reflect an item's standing within the full
   * cross-platform short-form history, independent of whatever query narrowed
   * the visible items.
   */
  async listGlobalRankBasis(merged = true): Promise<RankBasis[]> {
    const rows = await this.db
      .select({
        id: contentItems.id,
        title: contentItems.title,
        provider: contentItems.provider,
      })
      .from(contentItems)
      .where(eq(contentItems.classificationStatus, "short"));

    if (rows.length === 0) return [];

    const ids = rows.map((row) => row.id);
    const snapshotRows = await this.db
      .select({ contentId: contentMetricSnapshots.contentId, views: contentMetricSnapshots.views })
      .from(contentMetricSnapshots)
      .where(inArray(contentMetricSnapshots.contentId, ids))
      .orderBy(contentMetricSnapshots.contentId, desc(contentMetricSnapshots.capturedAt));

    const latestViewsByContent = new Map<string, number | null>();
    for (const snapshot of snapshotRows) {
      if (latestViewsByContent.has(snapshot.contentId)) continue;
      if (snapshot.views === null || snapshot.views === undefined) continue;
      latestViewsByContent.set(snapshot.contentId, snapshot.views);
    }

    if (!merged) {
      return rows.map((row) => ({ id: row.id, value: latestViewsByContent.get(row.id) ?? null }));
    }
    return mergeRankBasis(
      rows.map((row) => ({
        id: row.id,
        title: row.title,
        provider: row.provider,
        views: latestViewsByContent.get(row.id) ?? null,
      })),
    );
  }

  async listAccountRateHistory(): Promise<OverviewHistoryPoint[]> {
    const rows = await this.db
      .select({
        provider: accounts.provider,
        capturedAt: contentMetricSnapshots.capturedAt,
        engagementRate: contentMetricSnapshots.engagementRate,
        averageViewedPercentage: contentMetricSnapshots.averageViewedPercentage,
        viewsPerDay: contentMetricSnapshots.viewsPerDay,
        likesPerThousandViews: contentMetricSnapshots.likesPerThousandViews,
      })
      .from(contentMetricSnapshots)
      .innerJoin(contentItems, eq(contentItems.id, contentMetricSnapshots.contentId))
      .innerJoin(accounts, eq(accounts.id, contentItems.accountId))
      .where(eq(contentItems.classificationStatus, "short"))
      .orderBy(desc(contentMetricSnapshots.capturedAt));

    const byBatch = new Map<
      string,
      {
        provider: string;
        capturedAt: string;
        values: Record<OverviewRateKey, Array<number | null>>;
      }
    >();
    for (const row of rows) {
      const capturedAt = row.capturedAt.toISOString();
      const key = `${row.provider}|${capturedAt}`;
      let batch = byBatch.get(key);
      if (!batch) {
        batch = {
          provider: row.provider,
          capturedAt,
          values: Object.fromEntries(
            RATE_KEYS.map((rate) => [rate, [] as Array<number | null>]),
          ) as Record<OverviewRateKey, Array<number | null>>,
        };
        byBatch.set(key, batch);
      }
      for (const rate of RATE_KEYS) batch.values[rate].push(row[rate] ?? null);
    }

    const history: OverviewHistoryPoint[] = [];
    for (const batch of byBatch.values()) {
      for (const rate of RATE_KEYS) {
        history.push({
          provider: batch.provider,
          capturedAt: batch.capturedAt,
          rate,
          value: median(batch.values[rate]),
        });
      }
    }
    return history;
  }

  async listAccountAudienceHistory(): Promise<OverviewAudienceHistoryPoint[]> {
    const rows = await this.db
      .select({
        accountId: accountMetricSnapshots.accountId,
        capturedAt: accountMetricSnapshots.capturedAt,
        followers: accountMetricSnapshots.followers,
      })
      .from(accountMetricSnapshots)
      .innerJoin(accounts, eq(accounts.id, accountMetricSnapshots.accountId))
      .orderBy(desc(accountMetricSnapshots.capturedAt));

    return rows.map((row) => ({
      accountId: row.accountId,
      capturedAt: row.capturedAt.toISOString(),
      value: row.followers ?? null,
    }));
  }

  async isDatabaseReady(): Promise<boolean> {
    try {
      await this.db.execute(sql`select 1`);
      return true;
    } catch {
      return false;
    }
  }

}
