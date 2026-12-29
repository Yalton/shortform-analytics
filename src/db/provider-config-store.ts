/** Drizzle store for UI-managed encrypted provider OAuth credentials. */
import { eq } from "drizzle-orm";

import { isProviderName } from "../providers/registry.js";
import type { ProviderName } from "../providers/types.js";
import type { Database } from "./client.js";
import { providerAppConfigs } from "./schema.js";

export type StoredProviderAppConfig = {
  provider: ProviderName;
  clientId: string;
  clientSecretCiphertext: string;
  apiKeyCiphertext: string | null;
  redirectUri: string | null;
  updatedAt: Date;
};

export type UpsertProviderAppConfigInput = {
  provider: ProviderName;
  clientId: string;
  clientSecretCiphertext: string;
  apiKeyCiphertext: string | null;
  redirectUri: string | null;
  updatedAt?: Date;
};

export type ProviderAppConfigStore = {
  get(provider: ProviderName): Promise<StoredProviderAppConfig | null>;
  list(): Promise<StoredProviderAppConfig[]>;
  upsert(input: UpsertProviderAppConfigInput): Promise<StoredProviderAppConfig>;
  delete(provider: ProviderName): Promise<boolean>;
};

function toStoredRow(row: typeof providerAppConfigs.$inferSelect): StoredProviderAppConfig | null {
  if (!isProviderName(row.provider)) return null;
  return {
    provider: row.provider,
    clientId: row.clientId,
    clientSecretCiphertext: row.clientSecretCiphertext,
    apiKeyCiphertext: row.apiKeyCiphertext,
    redirectUri: row.redirectUri,
    updatedAt: row.updatedAt,
  };
}

export class DrizzleProviderAppConfigStore implements ProviderAppConfigStore {
  constructor(private readonly db: Database) {}

  async get(provider: ProviderName): Promise<StoredProviderAppConfig | null> {
    const rows = await this.db
      .select()
      .from(providerAppConfigs)
      .where(eq(providerAppConfigs.provider, provider))
      .limit(1);
    return rows[0] ? toStoredRow(rows[0]) : null;
  }

  async list(): Promise<StoredProviderAppConfig[]> {
    const rows = await this.db.select().from(providerAppConfigs);
    return rows.flatMap((row) => {
      const parsed = toStoredRow(row);
      return parsed ? [parsed] : [];
    });
  }

  async upsert(input: UpsertProviderAppConfigInput): Promise<StoredProviderAppConfig> {
    const updatedAt = input.updatedAt ?? new Date();
    const rows = await this.db
      .insert(providerAppConfigs)
      .values({
        provider: input.provider,
        clientId: input.clientId,
        clientSecretCiphertext: input.clientSecretCiphertext,
        apiKeyCiphertext: input.apiKeyCiphertext,
        redirectUri: input.redirectUri,
        updatedAt,
      })
      .onConflictDoUpdate({
        target: [providerAppConfigs.provider],
        set: {
          clientId: input.clientId,
          clientSecretCiphertext: input.clientSecretCiphertext,
          apiKeyCiphertext: input.apiKeyCiphertext,
          redirectUri: input.redirectUri,
          updatedAt,
        },
      })
      .returning();
    const saved = rows[0] ? toStoredRow(rows[0]) : null;
    if (!saved) throw new Error(`Could not save provider configuration for ${input.provider}`);
    return saved;
  }

  async delete(provider: ProviderName): Promise<boolean> {
    const rows = await this.db
      .delete(providerAppConfigs)
      .where(eq(providerAppConfigs.provider, provider))
      .returning({ provider: providerAppConfigs.provider });
    return rows.length > 0;
  }
}
