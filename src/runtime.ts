import type { AppConfig } from "./config.js";
import type { AppDependencies } from "./app.js";
import { createDatabase, type Database } from "./db/client.js";
import {
  DrizzleAnalyticsRepository,
  DrizzleAuthStore,
  DrizzleOAuthStateStore,
  DrizzleProviderAppConfigStore,
  DrizzleProviderConnectionStore,
} from "./db/repositories.js";
import { runMigrations } from "./db/migrate.js";
import { AuthService } from "./services/auth.js";
import { buildAccountAnalytics } from "./services/account-analytics.js";
import { AccountAnalyticsCache } from "./services/account-analytics-cache.js";
import { MAX_CONTENT_QUERY_LIMIT } from "./services/content-query.js";
import { buildOverview } from "./services/overview.js";
import {
  ProviderConfigService,
  toSetupProviderInfo,
} from "./services/provider-config.js";
import { createSyncService, failInterruptedSyncRuns } from "./services/sync.js";
import { alertOnAuthFailure, createNtfyNotifier } from "./services/alerts.js";
import { YouTubeApiClient } from "./providers/youtube/api.js";
import { YouTubeAdapter } from "./providers/youtube/adapter.js";
import { YouTubeOAuthService } from "./providers/youtube/oauth.js";
import { TikTokApiClient } from "./providers/tiktok/api.js";
import { TikTokAdapter } from "./providers/tiktok/adapter.js";
import { TikTokOAuthService } from "./providers/tiktok/oauth.js";
import { InstagramApiClient } from "./providers/instagram/api.js";
import { InstagramAdapter } from "./providers/instagram/adapter.js";
import { InstagramOAuthService } from "./providers/instagram/oauth.js";
import { createProviderRegistry, type ProviderEntry } from "./providers/registry.js";
import type { ProviderName } from "./providers/types.js";
import { createMockFetcher } from "./providers/mock/fetcher.js";
import { createTikTokMockDefinition, isMockProviderId } from "./providers/mock/tiktok.js";
import { createInstagramMockDefinition } from "./providers/mock/instagram.js";
import type { SetupProviderInfo } from "./services/setup.js";
import { toSetupAccountInfo } from "./services/setup.js";

/** True when all three real TikTok credentials are set. */
export function hasTikTokCredentials(config: AppConfig): boolean {
  return (
    config.tiktokClientKey !== "" &&
    config.tiktokClientSecret !== "" &&
    config.tiktokRedirectUri !== ""
  );
}

/**
 * TikTok registers on real credentials or on mock mode. Mock mode ignores the
 * credentials entirely, so no TikTok developer account is needed to run it.
 */
export function shouldRegisterTikTok(config: AppConfig): boolean {
  return hasTikTokCredentials(config) || config.tiktokMock;
}

/** True when all three real Instagram credentials are set. */
export function hasInstagramCredentials(config: AppConfig): boolean {
  return (
    config.instagramClientId !== "" &&
    config.instagramClientSecret !== "" &&
    config.instagramRedirectUri !== ""
  );
}

/**
 * Instagram registers on real credentials or on mock mode. Mock mode ignores
 * the credentials entirely, so no Meta developer application is needed to
 * run it.
 */
export function shouldRegisterInstagram(config: AppConfig): boolean {
  return hasInstagramCredentials(config) || config.instagramMock;
}

/** The stored-connection lookup {@link assertNoRealMockConnection} needs. */
export type ProviderUserIdReader = {
  listProviderUserIds(provider: ProviderName): Promise<string[]>;
};

async function assertNoRealMockConnection(
  connections: ProviderUserIdReader,
  options: { provider: ProviderName; displayName: string; mockEnvVar: string },
): Promise<void> {
  const providerUserIds = await connections.listProviderUserIds(options.provider);
  const hasRealConnection = providerUserIds.some(
    (providerUserId) => !isMockProviderId(providerUserId),
  );
  if (!hasRealConnection) return;

  throw new Error(
    `${options.mockEnvVar} is on, but this database already holds a real ${options.displayName} ` +
      "connection. Mock mode would overwrite that account's stored credentials with " +
      "fabricated ones, which cannot be undone, and would attach fabricated content to " +
      `the real account. Disconnect the ${options.displayName} account, or unset ${options.mockEnvVar}.`,
  );
}

/** @see assertNoRealMockConnection */
export async function assertNoRealTikTokConnection(
  connections: ProviderUserIdReader,
): Promise<void> {
  return assertNoRealMockConnection(connections, {
    provider: "tiktok",
    displayName: "TikTok",
    mockEnvVar: "TIKTOK_MOCK",
  });
}

/** @see assertNoRealMockConnection */
export async function assertNoRealInstagramConnection(
  connections: ProviderUserIdReader,
): Promise<void> {
  return assertNoRealMockConnection(connections, {
    provider: "instagram",
    displayName: "Instagram",
    mockEnvVar: "INSTAGRAM_MOCK",
  });
}

/** The providers that ship a mock definition, and how each announces itself. */
export type MockableProvider = "tiktok" | "instagram";

export const MOCK_GUARDS: Record<
  MockableProvider,
  {
    assertNoRealConnection: (connections: ProviderUserIdReader) => Promise<void>;
    displayName: string;
    mockEnvVar: string;
  }
> = {
  tiktok: {
    assertNoRealConnection: assertNoRealTikTokConnection,
    displayName: "TikTok",
    mockEnvVar: "TIKTOK_MOCK",
  },
  instagram: {
    assertNoRealConnection: assertNoRealInstagramConnection,
    displayName: "Instagram",
    mockEnvVar: "INSTAGRAM_MOCK",
  },
};

export function buildSetupProviderInfo(
  config: AppConfig,
  registry: { list: () => ProviderEntry[] },
): SetupProviderInfo[] {
  return registry.list().map((entry) =>
    toSetupProviderInfo({
      config,
      provider: entry.name,
      stored: null,
      connectedAccounts: 0,
    }),
  );
}

function buildProviderEntries(input: {
  config: AppConfig;
  db: Database;
  providerConfigs: ProviderConfigService;
}): ProviderEntry[] {
  const { config, db, providerConfigs } = input;
  const stateStore = () => new DrizzleOAuthStateStore(db, config.tokenEncryptionKey);
  const connectionStore = () => new DrizzleProviderConnectionStore(db);

  const youtubeAdapter = new YouTubeAdapter(
    new YouTubeApiClient(globalThis.fetch.bind(globalThis), {
      resolveApiKey: () => providerConfigs.resolveYouTubeApiKey(),
    }),
  );
  const youtubeOAuth = new YouTubeOAuthService({
    resolveCredentials: () => providerConfigs.requireOAuthCredentials("youtube"),
    encryptionKey: config.tokenEncryptionKey,
    stateStore: stateStore(),
    connectionStore: connectionStore(),
    adapter: youtubeAdapter,
  });

  const tiktokFetcher = config.tiktokMock
    ? createMockFetcher(createTikTokMockDefinition())
    : undefined;
  const tiktokAdapter = new TikTokAdapter(new TikTokApiClient(tiktokFetcher));
  const tiktokOAuth = new TikTokOAuthService({
    resolveCredentials: async () => {
      const creds = await providerConfigs.requireOAuthCredentials("tiktok");
      return {
        clientKey: creds.clientId,
        clientSecret: creds.clientSecret,
        redirectUri: creds.redirectUri,
      };
    },
    encryptionKey: config.tokenEncryptionKey,
    stateStore: stateStore(),
    connectionStore: connectionStore(),
    adapter: tiktokAdapter,
    ...(tiktokFetcher ? { fetcher: tiktokFetcher } : {}),
    ...(config.tiktokMock
      ? {
          authorizeUrl: `${config.appBaseUrl}/api/providers/tiktok/connect/callback?code=mock-authorization-code`,
        }
      : {}),
  });

  const instagramFetcher = config.instagramMock
    ? createMockFetcher(createInstagramMockDefinition())
    : undefined;
  const instagramAdapter = new InstagramAdapter(new InstagramApiClient(instagramFetcher));
  const instagramOAuth = new InstagramOAuthService({
    resolveCredentials: () => providerConfigs.requireOAuthCredentials("instagram"),
    encryptionKey: config.tokenEncryptionKey,
    stateStore: stateStore(),
    connectionStore: connectionStore(),
    adapter: instagramAdapter,
    ...(instagramFetcher ? { fetcher: instagramFetcher } : {}),
    ...(config.instagramMock
      ? {
          authorizeUrl: `${config.appBaseUrl}/api/providers/instagram/connect/callback?code=mock-authorization-code`,
        }
      : {}),
  });

  return [
    { name: "youtube", displayName: "YouTube", adapter: youtubeAdapter, oauth: youtubeOAuth },
    { name: "tiktok", displayName: "TikTok", adapter: tiktokAdapter, oauth: tiktokOAuth },
    { name: "instagram", displayName: "Instagram", adapter: instagramAdapter, oauth: instagramOAuth },
  ];
}

function countAccountsByProvider(accounts: Array<{ provider: string }>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const account of accounts) {
    counts.set(account.provider, (counts.get(account.provider) ?? 0) + 1);
  }
  return counts;
}

export async function createRuntime(config: AppConfig): Promise<{
  appDependencies: AppDependencies;
  syncAllAccounts: () => Promise<void>;
  failInterruptedSyncRuns: () => Promise<number>;
  close: () => Promise<void>;
}> {
  const { db, pool } = createDatabase(config.databaseUrl);
  await runMigrations(db, "./drizzle", pool);

  const providerConfigStore = new DrizzleProviderAppConfigStore(db);
  const providerConfigs = new ProviderConfigService(providerConfigStore, config);
  const repository = new DrizzleAnalyticsRepository(db, pool, {
    youtubeApiKey: async () => (await providerConfigs.resolveYouTubeApiKey()) !== "",
  });
  const auth = new AuthService(new DrizzleAuthStore(db), {
    bootstrapSecret: config.bootstrapSecret,
  });

  const guardMockProvider = async (provider: MockableProvider): Promise<void> => {
    const guard = MOCK_GUARDS[provider];
    try {
      await guard.assertNoRealConnection(new DrizzleProviderConnectionStore(db));
    } catch (error) {
      await pool.end();
      if (error instanceof Error) console.error(error.message);
      throw error;
    }

    console.warn(
      `[mock] ${guard.mockEnvVar} is on: ${guard.displayName} data is fabricated. ` +
        "Rows are tagged with the 'mock-' prefix.",
    );
  };

  if (config.tiktokMock) await guardMockProvider("tiktok");
  if (config.instagramMock) await guardMockProvider("instagram");

  const registry = createProviderRegistry(buildProviderEntries({ config, db, providerConfigs }));
  const notifier =
    config.ntfyUrl !== "" && config.ntfyTopic !== ""
      ? createNtfyNotifier({ url: config.ntfyUrl, topic: config.ntfyTopic, token: config.ntfyToken })
      : null;
  if (!notifier) {
    console.warn("ntfy alerts are off: set NTFY_URL and NTFY_TOPIC to be told when an account loses its authorization");
  }
  const accountAnalyticsCache = new AccountAnalyticsCache();
  const sync = createSyncService({
    ...(notifier
      ? {
          onAuthenticationFailure: (accountId: string) =>
            alertOnAuthFailure({ accountId, store: repository, notifier, appBaseUrl: config.appBaseUrl }),
        }
      : {}),
    onAccountSynced: (accountId) => accountAnalyticsCache.invalidateAccount(accountId),
    repository,
    adapters: registry.adapters(),
    encryptionKey: config.tokenEncryptionKey,
    refreshAccessToken: async (provider, credentials) => {
      const entry = registry.get(provider);
      if (!entry) throw new Error(`No OAuth service is configured for ${provider}`);
      return entry.oauth.refreshAccessToken(credentials);
    },
  });

  return {
    appDependencies: {
      health: { databaseReady: () => repository.isDatabaseReady() },
      auth: {
        service: auth,
        cookieSecure: config.cookieSecure,
        readApiToken: config.readApiToken,
        readApiTokenNext: config.readApiTokenNext,
        onReadTokenAuth: (event) => console.info(JSON.stringify({ event: "read_api_token_auth", ...event })),
      },
      providers: { registry },
      analytics: {
        listAccounts: () => repository.listAccounts(),
        getAccountAnalytics: (accountId, range) =>
          accountAnalyticsCache.getOrLoad(
            accountId,
            { from: range.fromDate, to: range.toDate },
            async () => {
              const data = await repository.getAccountAnalyticsData(accountId, range);
              if (!data) return null;
              const entry = registry.get(data.account.provider);
              const capabilities = entry?.adapter.describeCapabilities() ?? { contentTypes: [], metrics: {} };
              return buildAccountAnalytics({
                data,
                capabilities,
                range: { from: range.fromDate, to: range.toDate },
              });
            },
          ),
        listContent: (query) => repository.listContent(query),
        getContentDetail: (contentId, options) => repository.getContentDetail(contentId, options),
        listComments: (query) => repository.listComments(query),
        syncAccount: (accountId) => sync.syncAccount(accountId),
        capabilities: async () =>
          Object.fromEntries(
            registry.list().map((entry) => [entry.name, entry.adapter.describeCapabilities()]),
          ),
        overview: async (options) => {
          const platform = options?.platform ?? null;
          const accounts = await repository.listAccounts();
          const degraded = await repository.latestSyncStateByAccount();
          const page = await repository.listContent({
            platform,
            accountId: null,
            contentType: "all",
            from: null,
            to: null,
            search: null,
            sort: "percentileRank",
            dir: "desc",
            limit: MAX_CONTENT_QUERY_LIMIT,
            cursor: null,
          });
          const currentCapturedAt = page.items.reduce<string | null>((latest, item) => {
            if (!item.lastSyncedAt) return latest;
            if (!latest || item.lastSyncedAt > latest) return item.lastSyncedAt;
            return latest;
          }, null);
          return buildOverview({
            items: page.items,
            accounts: accounts.map((account) => ({
              id: account.id,
              provider: account.provider,
              displayName: account.displayName,
              followerCount: account.followerCount ?? null,
              status: account.status,
              lastSuccessfulSync: account.lastSuccessfulSync ?? null,
              analyticsDegraded: degraded.get(account.id) ?? false,
            })),
            history: await repository.listAccountRateHistory(),
            audienceHistory: await repository.listAccountAudienceHistory(),
            currentCapturedAt,
            now: new Date(),
            platform,
          });
        },
      },
      setup: {
        getContext: async () => {
          const accounts = await repository.listAccounts();
          const counts = countAccountsByProvider(accounts);
          return {
            encryptionKeyValid: true,
            providers: await providerConfigs.listSetupProviders(counts),
            accounts: accounts.map(toSetupAccountInfo),
          };
        },
        saveProvider: async (provider, input) => {
          const accounts = await repository.listAccounts();
          const count = countAccountsByProvider(accounts).get(provider) ?? 0;
          return providerConfigs.saveProviderConfig(provider, input, count);
        },
        deleteProvider: async (provider) => {
          const accounts = await repository.listAccounts();
          const count = countAccountsByProvider(accounts).get(provider) ?? 0;
          return providerConfigs.deleteProviderConfig(provider, count);
        },
        initialSync: sync.initialSync,
      },
    },
    syncAllAccounts: sync.syncAllAccounts,
    failInterruptedSyncRuns: () => failInterruptedSyncRuns(repository),
    close: async () => {
      await pool.end();
    },
  };
}
