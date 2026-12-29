import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { migrate } from "drizzle-orm/node-postgres/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";

import { loadConfig } from "../config.js";
import { createDatabase } from "./client.js";
import * as schema from "./schema.js";

import type { Database } from "./client.js";

const MIGRATION_LOCK_NAME = "shortform-analytics:migrations";

export async function runMigrations(
  db: Database,
  migrationsFolder = "./drizzle",
  pool?: Pool,
): Promise<void> {
  const migrationPool = pool ?? (db as Database & { $client?: Pool }).$client;
  if (!migrationPool) throw new Error("A PostgreSQL pool is required to run migrations");

  const client = await migrationPool.connect();
  let lockAcquired = false;
  try {
    await client.query("select pg_advisory_lock(hashtext($1))", [MIGRATION_LOCK_NAME]);
    lockAcquired = true;
    const lockedDb = drizzle({ client, schema });
    await migrate(lockedDb, { migrationsFolder });
  } finally {
    try {
      if (lockAcquired) {
        await client.query("select pg_advisory_unlock(hashtext($1))", [MIGRATION_LOCK_NAME]);
      }
    } finally {
      client.release();
    }
  }
}

async function main(): Promise<void> {
  const { db, pool } = createDatabase(loadConfig().databaseUrl);
  try {
    await runMigrations(db, "./drizzle", pool);
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
