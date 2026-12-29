import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Pool } from "pg";

import { runMigrations } from "../../src/db/migrate.js";
import { createDatabase } from "../../src/db/client.js";

describe("database migrations", () => {
  it("adds nullable backfill policy columns and migrates existing accounts to all", () => {
    const migrationName = readdirSync(join(process.cwd(), "drizzle"))
      .find((name) => /^0003_.*\.sql$/.test(name));
    expect(migrationName).toBeDefined();
    const migration = readFileSync(join(process.cwd(), "drizzle", migrationName!), "utf8");

    expect(migration).toContain('ALTER TABLE "accounts" ADD COLUMN "backfill_mode" text;');
    expect(migration).toContain(
      'ALTER TABLE "accounts" ADD COLUMN "backfill_since" timestamp with time zone;',
    );
    expect(migration).toContain('UPDATE "accounts"');
    expect(migration).toContain('SET "backfill_mode" = \'all\'');
    expect(migration).toContain('WHERE "backfill_mode" IS NULL');
    expect(migration).not.toMatch(/backfill_mode.*DEFAULT/i);
    expect(migration).not.toMatch(/backfill_since.*NOT NULL/i);
  });

  it("adds nullable rate-history columns without a backfill or contract", () => {
    const migration = readFileSync(
      join(process.cwd(), "drizzle/0002_curvy_warhawk.sql"),
      "utf8",
    );

    expect(migration).toContain(
      'ALTER TABLE "content_metric_snapshots" ADD COLUMN "views_per_day" double precision;',
    );
    expect(migration).toContain(
      'ALTER TABLE "content_metric_snapshots" ADD COLUMN "likes_per_thousand_views" double precision;',
    );
    expect(migration).not.toMatch(/UPDATE\s+"content_metric_snapshots"/i);
    expect(migration).not.toMatch(/SET\s+NOT NULL/i);
  });

  it("backfills upload playlists before enforcing the new account requirement", () => {
    const migration = readFileSync(
      join(process.cwd(), "drizzle/0001_fair_darkhawk.sql"),
      "utf8",
    );
    const addColumn = migration.indexOf('ADD COLUMN IF NOT EXISTS "uploads_playlist_id" text;');
    const backfill = migration.indexOf('UPDATE "accounts"');
    const enforceNotNull = migration.indexOf('ALTER COLUMN "uploads_playlist_id" SET NOT NULL');

    expect(addColumn).toBeGreaterThanOrEqual(0);
    expect(backfill).toBeGreaterThan(addColumn);
    expect(enforceNotNull).toBeGreaterThan(backfill);
  });

  it("creates the comments table deduped by provider comment id", () => {
    const migrationName = readdirSync(join(process.cwd(), "drizzle"))
      .find((name) => /^0006_.*\.sql$/.test(name));
    expect(migrationName).toBeDefined();
    const migration = readFileSync(join(process.cwd(), "drizzle", migrationName!), "utf8");

    expect(migration).toContain('CREATE TABLE "content_comments"');
    expect(migration).toContain('"external_comment_id" text NOT NULL');
    expect(migration).toContain(
      'CREATE UNIQUE INDEX "content_comments_identity_idx" ON "content_comments" USING btree ("content_id","external_comment_id")',
    );
    // 0004/0005 were authored by hand and must not be re-applied here.
    expect(migration).not.toContain("auth_alert_sent_at");
    expect(migration).not.toContain("channel_watch_time_minutes");
  });

  it("creates provider_app_configs for encrypted UI-managed OAuth credentials", () => {
    const migrationName = readdirSync(join(process.cwd(), "drizzle"))
      .find((name) => /^0007_.*\.sql$/.test(name));
    expect(migrationName).toBeDefined();
    const migration = readFileSync(join(process.cwd(), "drizzle", migrationName!), "utf8");

    expect(migration).toContain('CREATE TABLE "provider_app_configs"');
    expect(migration).toContain('"provider" text PRIMARY KEY NOT NULL');
    expect(migration).toContain('"client_id" text NOT NULL');
    expect(migration).toContain('"client_secret_ciphertext" text NOT NULL');
    expect(migration).toContain('"api_key_ciphertext" text');
    expect(migration).toContain('"redirect_uri" text');
    expect(migration).toContain('"updated_at" timestamp with time zone DEFAULT now() NOT NULL');
  });

  it("adds a descending covering index on content_metric_snapshots for fast account analytics queries", () => {
    const migrationName = readdirSync(join(process.cwd(), "drizzle"))
      .find((name) => /^0008_.*\.sql$/.test(name));
    expect(migrationName).toBeDefined();
    const migration = readFileSync(join(process.cwd(), "drizzle", migrationName!), "utf8");

    expect(migration).toContain(
      'CREATE INDEX "content_snapshots_content_captured_desc_idx" ON "content_metric_snapshots" USING btree ("content_id","captured_at" DESC NULLS LAST,"engagement_rate")',
    );
  });

  const testDatabaseUrl = process.env.TEST_DATABASE_URL;
  const databaseDescribe = testDatabaseUrl ? describe : describe.skip;

  databaseDescribe("database migration integration", () => {
    it("backfills populated legacy accounts and enforces the new requirement", async () => {
      if (!testDatabaseUrl) return;
      const pool = new Pool({ connectionString: testDatabaseUrl });
      const client = await pool.connect();
      const schemaName = `migration_${randomUUID().replaceAll("-", "")}`;
      const migration = readFileSync(
        join(process.cwd(), "drizzle/0001_fair_darkhawk.sql"),
        "utf8",
      );
      try {
        await client.query(`CREATE SCHEMA "${schemaName}"`);
        await client.query(`SET search_path TO "${schemaName}"`);
        await client.query(`
          CREATE TABLE "accounts" (
            "id" uuid PRIMARY KEY,
            "provider" text NOT NULL,
            "external_account_id" text NOT NULL
          )
        `);
        await client.query(`
          INSERT INTO "accounts" ("id", "provider", "external_account_id")
          VALUES
            ('00000000-0000-0000-0000-000000000001', 'youtube', 'UClegacychannel'),
            ('00000000-0000-0000-0000-000000000002', 'future-provider', 'external-2')
        `);
        for (const statement of migration.split("--> statement-breakpoint")) {
          await client.query(statement);
        }

        const rows = await client.query<{ provider: string; uploads_playlist_id: string }>(`
          SELECT "provider", "uploads_playlist_id"
          FROM "accounts"
          ORDER BY "provider"
        `);
        expect(rows.rows).toEqual([
          { provider: "future-provider", uploads_playlist_id: "legacy-00000000-0000-0000-0000-000000000002" },
          { provider: "youtube", uploads_playlist_id: "UUlegacychannel" },
        ]);
        const column = await client.query<{ is_nullable: string }>(`
          SELECT "is_nullable"
          FROM information_schema.columns
          WHERE table_schema = $1 AND table_name = 'accounts' AND column_name = 'uploads_playlist_id'
        `, [schemaName]);
        expect(column.rows[0]?.is_nullable).toBe("NO");
      } finally {
        await client.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
        client.release();
        await pool.end();
      }
    });
  });

  it("holds a PostgreSQL advisory lock for the complete migration run", async () => {
    const queries: string[] = [];
    const client = {
      async query(input: string | { text: string }) {
        queries.push(typeof input === "string" ? input : input.text);
        return { rows: [] };
      },
      release() {},
    };
    const pool = {
      connect: async () => client,
    } as never;
    const { db, pool: realPool } = createDatabase("postgres://unused");

    await runMigrations(db, "./drizzle", pool);

    expect(queries[0]).toContain("pg_advisory_lock");
    expect(queries.at(-1)).toContain("pg_advisory_unlock");
    expect(queries.findIndex((query) => query.includes("pg_advisory_lock"))).toBeLessThan(
      queries.findIndex((query) => query.includes("CREATE SCHEMA")),
    );
    expect(queries.findIndex((query) => query.includes("pg_advisory_unlock"))).toBeGreaterThan(
      queries.findIndex((query) => query === "COMMIT"),
    );
    await realPool.end();
  });
});
