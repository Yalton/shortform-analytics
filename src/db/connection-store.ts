/** Drizzle store that saves provider connections and their accounts. */
import { eq, sql } from "drizzle-orm";
import type { ProviderAccount, ProviderName } from "../providers/types.js";
import { providerApiVersion } from "../providers/api-versions.js";
import type { YouTubeConnectionStore } from "../providers/youtube/oauth.js";
import type { Database } from "./client.js";
import { accounts, providerConnections } from "./schema.js";

export type ProviderConnectionInput = Omit<
  Parameters<YouTubeConnectionStore["saveConnection"]>[0],
  "provider"
> & { provider: ProviderName };

/**
 * Persists a connection for any provider.
 */
export class DrizzleProviderConnectionStore implements YouTubeConnectionStore {
  constructor(private readonly db: Database) {}

  /**
   * Every stored `provider_user_id` for one provider, in no particular order.
   * The caller decides what those identifiers mean; this store deliberately
   * knows nothing about how any of them are tagged. There is at most one
   * connection per connected account, so the unbounded read is bounded in
   * practice.
   */
  async listProviderUserIds(provider: ProviderName): Promise<string[]> {
    const rows = await this.db
      .select({ providerUserId: providerConnections.providerUserId })
      .from(providerConnections)
      .where(eq(providerConnections.provider, provider));
    return rows.map((row) => row.providerUserId);
  }

  async saveConnection(input: ProviderConnectionInput): Promise<{
    connectionId: string;
    accountId: string;
  }> {
    return this.db.transaction(async (tx) => {
      const connectionRows = await tx
        .insert(providerConnections)
        .values({
          provider: input.provider,
          providerUserId: input.providerUserId,
          accessTokenCiphertext: input.accessTokenCiphertext,
          refreshTokenCiphertext: input.refreshTokenCiphertext,
          tokenExpiresAt: input.tokenExpiresAt,
          scopes: input.scopes,
          providerApiVersion: providerApiVersion(input.provider),
          status: "healthy",
        })
        .onConflictDoUpdate({
          target: [providerConnections.provider, providerConnections.providerUserId],
          set: {
            accessTokenCiphertext: input.accessTokenCiphertext,
            refreshTokenCiphertext:
              input.refreshTokenCiphertext ?? sql`${providerConnections.refreshTokenCiphertext}`,
            tokenExpiresAt: input.tokenExpiresAt,
            scopes: input.scopes,
            status: "healthy",
            lastErrorAt: null,
          },
        })
        .returning({ id: providerConnections.id });
      const connection = connectionRows[0];
      if (!connection) throw new Error(`Could not save ${input.provider} connection`);

      const accountRows = await tx
        .insert(accounts)
        .values(accountValues(input.account, connection.id))
        .onConflictDoUpdate({
          target: [accounts.provider, accounts.externalAccountId],
          set: accountValues(input.account, connection.id),
        })
        .returning({ id: accounts.id });
      const account = accountRows[0];
      if (!account) throw new Error(`Could not save ${input.provider} account`);
      return { connectionId: connection.id, accountId: account.id };
    });
  }
}

/**
 * Alias for callers that still import the pre-generalization name.
 * `src/runtime.ts` and `test/db/repositories.test.ts` both do; neither is in
 * this task's file list, so this alias keeps them compiling unchanged
 * instead of editing files outside the brief's scope.
 */
export { DrizzleProviderConnectionStore as DrizzleYouTubeConnectionStore };

function accountValues(account: ProviderAccount, connectionId: string) {
  return {
    connectionId,
    provider: account.provider,
    externalAccountId: account.externalId,
    displayName: account.displayName,
    handle: account.handle,
    profileUrl: account.profileUrl,
    avatarUrl: account.avatarUrl,
    uploadsPlaylistId: account.uploadsPlaylistId,
    accountType: account.accountType,
    followerCount: account.followerCount,
    status: "healthy",
    errorCategory: null,
    errorMessage: null,
  } as const;
}
