import type { BackfillMode, BackfillSelection } from "../domain/setup.js";
import type { ProviderName } from "../providers/types.js";
import type { SafeAccountSummary } from "./leaderboard.js";

export type ProviderConfigSource = "ui" | "env" | "mock" | "none";

export type SetupProviderInfo = {
  provider: ProviderName;
  name: ProviderName;
  displayName: string;
  enabled: boolean;
  configured: boolean;
  source: ProviderConfigSource;
  mock: boolean;
  clientId: string;
  hasClientSecret: boolean;
  hasApiKey: boolean;
  callbackUri: string;
  redirectUri: string;
  connectPath: string;
  connectedAccounts: number;
};

export type SaveProviderConfigInput = {
  clientId: string;
  clientSecret?: string | undefined;
  apiKey?: string | undefined;
  redirectUri?: string | undefined;
  clearApiKey?: boolean | undefined;
};

export type SetupAccountInfo = {
  id: string;
  provider: string;
  displayName: string;
  backfillMode: BackfillMode | null;
  backfillSince: string | null;
  lastSuccessfulSync: string | null;
  status: "queued" | "syncing" | "completed" | "failed";
  latestSyncPagesProcessed: number | null;
  latestSyncItemsProcessed: number | null;
  errorMessage: string | null;
};

export type SetupContext = {
  encryptionKeyValid: boolean;
  providers: SetupProviderInfo[];
  accounts: SetupAccountInfo[];
};

export type SetupInitialSyncResult = {
  accountId: string;
  provider: string;
  displayName: string;
  status: "completed" | "already_running" | "failed";
  syncRunId: string | null;
  pagesProcessed: number | null;
  itemsProcessed: number | null;
  errorMessage: string | null;
};

export type SetupRouteDependencies = {
  auth: import("./auth.js").AuthService;
  getContext: () => Promise<SetupContext>;
  initialSync: (selection: BackfillSelection) => Promise<SetupInitialSyncResult[]>;
  saveProvider?: (
    provider: ProviderName,
    input: SaveProviderConfigInput,
  ) => Promise<SetupProviderInfo>;
  deleteProvider?: (provider: ProviderName) => Promise<SetupProviderInfo>;
};

export function toSetupAccountInfo(account: SafeAccountSummary): SetupAccountInfo {
  const hasSuccessfulSync = account.lastSuccessfulSync !== null && account.lastSuccessfulSync !== undefined;
  const status =
    account.latestSyncStatus === "running"
      ? "syncing"
      : account.latestSyncStatus === "failed" && !hasSuccessfulSync
        ? "failed"
        : hasSuccessfulSync
          ? "completed"
          : "queued";

  return {
    id: account.id,
    provider: account.provider,
    displayName: account.displayName,
    backfillMode: account.backfillMode ?? null,
    backfillSince: account.backfillSince ?? null,
    lastSuccessfulSync: account.lastSuccessfulSync ?? null,
    status,
    latestSyncPagesProcessed: account.latestSyncPagesProcessed ?? null,
    latestSyncItemsProcessed: account.latestSyncItemsProcessed ?? null,
    errorMessage: account.errorMessage ?? null,
  };
}
