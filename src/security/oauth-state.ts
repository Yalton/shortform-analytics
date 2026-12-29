import type { ProviderName } from "../providers/types.js";

/**
 * OAuth state records are keyed by the same provider union the rest of the
 * application uses. This was a second, separate union until a TikTok connector
 * needed it widened.
 */
export type OAuthProvider = ProviderName;

export type OAuthStateRecord = {
  state: string;
  /**
   * PKCE code verifier. An empty string means the provider's flow does not use
   * PKCE — TikTok's web flow documents `code_verifier` as mobile and desktop
   * only. The column storing this is NOT NULL, so an empty value is encrypted
   * and stored rather than omitted.
   */
  codeVerifier: string;
  provider: OAuthProvider;
  expiresAt: Date;
};

export interface OAuthStateStore {
  save(record: OAuthStateRecord): Promise<void>;
  take(state: string): Promise<OAuthStateRecord | undefined>;
}

export class InMemoryOAuthStateStore implements OAuthStateStore {
  private readonly records = new Map<string, OAuthStateRecord>();

  async save(record: OAuthStateRecord): Promise<void> {
    this.records.set(record.state, record);
  }

  async take(state: string): Promise<OAuthStateRecord | undefined> {
    const record = this.records.get(state);
    this.records.delete(state);
    return record;
  }
}

export async function consumeOAuthState(
  store: OAuthStateStore,
  state: string,
  now = new Date(),
): Promise<{ codeVerifier: string; provider: OAuthProvider }> {
  const record = await store.take(state);
  if (!record || record.expiresAt.getTime() <= now.getTime()) {
    throw new Error("OAuth state is invalid or expired");
  }

  return { codeVerifier: record.codeVerifier, provider: record.provider };
}
