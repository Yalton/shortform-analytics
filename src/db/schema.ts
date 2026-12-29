import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
};

export const localUsers = pgTable(
  "local_users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    username: text("username").notNull(),
    passwordHash: text("password_hash").notNull(),
    ...timestamps,
  },
  (table) => [uniqueIndex("local_users_username_idx").on(table.username)],
);

export const localSessions = pgTable(
  "local_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => localUsers.id, { onDelete: "cascade" }),
    tokenDigest: text("token_digest").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ...timestamps,
  },
  (table) => [uniqueIndex("local_sessions_token_digest_idx").on(table.tokenDigest)],
);

export const oauthStates = pgTable(
  "oauth_states",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    stateDigest: text("state_digest").notNull(),
    provider: text("provider").notNull(),
    codeVerifierCiphertext: text("code_verifier_ciphertext").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [uniqueIndex("oauth_states_state_digest_idx").on(table.stateDigest)],
);

export const providerAppConfigs = pgTable("provider_app_configs", {
  provider: text("provider").primaryKey(),
  clientId: text("client_id").notNull(),
  clientSecretCiphertext: text("client_secret_ciphertext").notNull(),
  apiKeyCiphertext: text("api_key_ciphertext"),
  redirectUri: text("redirect_uri"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const providerConnections = pgTable(
  "provider_connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    provider: text("provider").notNull(),
    providerUserId: text("provider_user_id").notNull(),
    accessTokenCiphertext: text("access_token_ciphertext").notNull(),
    refreshTokenCiphertext: text("refresh_token_ciphertext"),
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
    scopes: text("scopes").array().notNull().default(sql`'{}'::text[]`),
    providerApiVersion: text("provider_api_version"),
    status: text("status").notNull().default("healthy"),
    lastRefreshAt: timestamp("last_refresh_at", { withTimezone: true }),
    lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("provider_connections_identity_idx").on(
      table.provider,
      table.providerUserId,
    ),
  ],
);

export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => providerConnections.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    externalAccountId: text("external_account_id").notNull(),
    displayName: text("display_name").notNull(),
    handle: text("handle"),
    profileUrl: text("profile_url"),
    avatarUrl: text("avatar_url"),
    uploadsPlaylistId: text("uploads_playlist_id").notNull(),
    backfillMode: text("backfill_mode"),
    backfillSince: timestamp("backfill_since", { withTimezone: true }),
    accountType: text("account_type"),
    followerCount: bigint("follower_count", { mode: "number" }),
    lastSuccessfulSync: timestamp("last_successful_sync", { withTimezone: true }),
    lastAttemptedSync: timestamp("last_attempted_sync", { withTimezone: true }),
    status: text("status").notNull().default("pending"),
    errorCategory: text("error_category"),
    errorMessage: text("error_message"),
    authAlertSentAt: timestamp("auth_alert_sent_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("accounts_identity_idx").on(table.provider, table.externalAccountId),
    index("accounts_connection_idx").on(table.connectionId),
  ],
);

export const contentItems = pgTable(
  "content_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    externalContentId: text("external_content_id").notNull(),
    contentType: text("content_type").notNull(),
    classificationStatus: text("classification_status").notNull().default("unknown"),
    classificationSource: text("classification_source"),
    title: text("title"),
    permalink: text("permalink"),
    thumbnailUrl: text("thumbnail_url"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    durationSeconds: integer("duration_seconds"),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).defaultNow().notNull(),
    lastMetadataSyncAt: timestamp("last_metadata_sync_at", { withTimezone: true }),
    rawMetadata: jsonb("raw_metadata").$type<Record<string, unknown>>(),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("content_identity_idx").on(
      table.provider,
      table.accountId,
      table.externalContentId,
    ),
    index("content_account_idx").on(table.accountId),
  ],
);

export const contentComments = pgTable(
  "content_comments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    contentId: uuid("content_id")
      .notNull()
      .references(() => contentItems.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    externalCommentId: text("external_comment_id").notNull(),
    authorDisplayName: text("author_display_name"),
    commentText: text("comment_text"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    likeCount: bigint("like_count", { mode: "number" }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
    ...timestamps,
  },
  (table) => [
    // Dedupes by provider comment id on every sync (bead sfa-dpg).
    uniqueIndex("content_comments_identity_idx").on(
      table.contentId,
      table.externalCommentId,
    ),
    index("content_comments_published_idx").on(table.publishedAt),
  ],
);

export const contentMetricSnapshots = pgTable(
  "content_metric_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    contentId: uuid("content_id")
      .notNull()
      .references(() => contentItems.id, { onDelete: "cascade" }),
    capturedAt: timestamp("captured_at", { withTimezone: true }).defaultNow().notNull(),
    providerMetricAt: timestamp("provider_metric_at", { withTimezone: true }),
    views: bigint("views", { mode: "number" }),
    engagedViews: bigint("engaged_views", { mode: "number" }),
    likes: bigint("likes", { mode: "number" }),
    comments: bigint("comments", { mode: "number" }),
    shares: bigint("shares", { mode: "number" }),
    saves: bigint("saves", { mode: "number" }),
    reach: bigint("reach", { mode: "number" }),
    watchTimeMinutes: doublePrecision("watch_time_minutes"),
    averageWatchTimeSeconds: doublePrecision("average_watch_time_seconds"),
    averageViewedPercentage: doublePrecision("average_viewed_percentage"),
    followersGained: bigint("followers_gained", { mode: "number" }),
    engagementRate: doublePrecision("engagement_rate"),
    viewsPerDay: doublePrecision("views_per_day"),
    likesPerThousandViews: doublePrecision("likes_per_thousand_views"),
    nativeMetrics: jsonb("native_metrics").$type<Record<string, unknown>>(),
  },
  (table) => [
    index("content_snapshots_content_captured_idx").on(table.contentId, table.capturedAt),
    index("content_snapshots_content_captured_desc_idx").on(
      table.contentId,
      table.capturedAt.desc(),
      table.engagementRate,
    ),
  ],
);

export const accountMetricSnapshots = pgTable(
  "account_metric_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    capturedAt: timestamp("captured_at", { withTimezone: true }).defaultNow().notNull(),
    followers: bigint("followers", { mode: "number" }),
    channelWatchTimeMinutes: doublePrecision("channel_watch_time_minutes"),
    totalLikes: bigint("total_likes", { mode: "number" }),
    totalViews: bigint("total_views", { mode: "number" }),
    contentCount: integer("content_count"),
    nativeMetrics: jsonb("native_metrics").$type<Record<string, unknown>>(),
  },
  (table) => [index("account_snapshots_account_captured_idx").on(table.accountId, table.capturedAt)],
);

export const syncRuns = pgTable(
  "sync_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    status: text("status").notNull(),
    pagesProcessed: integer("pages_processed").notNull().default(0),
    itemsProcessed: integer("items_processed").notNull().default(0),
    rateLimitRemaining: integer("rate_limit_remaining"),
    rateLimitResetAt: timestamp("rate_limit_reset_at", { withTimezone: true }),
    errorCategory: text("error_category"),
    errorMessage: text("error_message"),
    correlationId: text("correlation_id").notNull(),
  },
  (table) => [index("sync_runs_account_started_idx").on(table.accountId, table.startedAt)],
);
