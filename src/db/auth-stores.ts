/** Drizzle stores for the local login and OAuth state. */
import { eq, sql } from "drizzle-orm";
import { isProviderName } from "../providers/registry.js";
import type { OAuthStateRecord, OAuthStateStore } from "../security/oauth-state.js";
import { decryptSecret, encryptSecret } from "../security/crypto.js";
import { digestSessionToken } from "../security/sessions.js";
import type { AuthStore, AuthUser, StoredSession } from "../services/auth.js";
import type { Database } from "./client.js";
import { localSessions, localUsers, oauthStates } from "./schema.js";

export class DrizzleAuthStore implements AuthStore {
  constructor(private readonly db: Database) {}

  async countUsers(): Promise<number> {
    const rows = await this.db
      .select({ count: sql<string>`count(*)` })
      .from(localUsers);
    return Number(rows[0]?.count ?? 0);
  }

  async createInitialUser(input: { username: string; passwordHash: string }): Promise<AuthUser | null> {
    return this.db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('shortform-analytics:initial-admin'))`,
      );
      const existing = await tx.select({ id: localUsers.id }).from(localUsers).limit(1);
      if (existing[0]) return null;
      const rows = await tx.insert(localUsers).values(input).returning({
        id: localUsers.id,
        username: localUsers.username,
        passwordHash: localUsers.passwordHash,
      });
      const user = rows[0];
      if (!user) throw new Error("Could not create local administrator");
      return user;
    });
  }

  async createUser(input: { username: string; passwordHash: string }): Promise<AuthUser> {
    const rows = await this.db.insert(localUsers).values(input).returning({
      id: localUsers.id,
      username: localUsers.username,
      passwordHash: localUsers.passwordHash,
    });
    const user = rows[0];
    if (!user) throw new Error("Could not create local administrator");
    return user;
  }

  async findUserByUsername(username: string): Promise<AuthUser | null> {
    const rows = await this.db
      .select({
        id: localUsers.id,
        username: localUsers.username,
        passwordHash: localUsers.passwordHash,
      })
      .from(localUsers)
      .where(eq(localUsers.username, username))
      .limit(1);
    return rows[0] ?? null;
  }

  async createSession(session: StoredSession): Promise<void> {
    await this.db.insert(localSessions).values({
      userId: session.userId,
      tokenDigest: session.digest,
      expiresAt: session.expiresAt,
    });
  }

  async findSessionByDigest(digest: string): Promise<StoredSession | null> {
    const rows = await this.db
      .select({
        userId: localSessions.userId,
        digest: localSessions.tokenDigest,
        expiresAt: localSessions.expiresAt,
      })
      .from(localSessions)
      .where(eq(localSessions.tokenDigest, digest))
      .limit(1);
    return rows[0] ?? null;
  }

  async deleteSession(digest: string): Promise<void> {
    await this.db.delete(localSessions).where(eq(localSessions.tokenDigest, digest));
  }
}

export class DrizzleOAuthStateStore implements OAuthStateStore {
  constructor(private readonly db: Database, private readonly encryptionKey: Buffer) {}

  async save(record: OAuthStateRecord): Promise<void> {
    await this.db.insert(oauthStates).values({
      stateDigest: digestSessionToken(record.state),
      provider: record.provider,
      codeVerifierCiphertext: encryptSecret(record.codeVerifier, this.encryptionKey),
      expiresAt: record.expiresAt,
    });
  }

  async take(state: string): Promise<OAuthStateRecord | undefined> {
    const rows = await this.db
      .delete(oauthStates)
      .where(eq(oauthStates.stateDigest, digestSessionToken(state)))
      .returning();
    const record = rows[0];
    if (!record || !isProviderName(record.provider)) return undefined;
    return {
      state,
      codeVerifier: decryptSecret(record.codeVerifierCiphertext, this.encryptionKey),
      provider: record.provider,
      expiresAt: record.expiresAt,
    };
  }
}
