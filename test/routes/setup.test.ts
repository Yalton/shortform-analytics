import { describe, expect, it } from "vitest";

import { buildApp } from "../../src/app.js";
import type { AppConfig } from "../../src/config.js";
import type {
  ProviderAppConfigStore,
  StoredProviderAppConfig,
  UpsertProviderAppConfigInput,
} from "../../src/db/provider-config-store.js";
import type { ProviderName } from "../../src/providers/types.js";
import { AuthService, type AuthStore } from "../../src/services/auth.js";
import { ProviderConfigService } from "../../src/services/provider-config.js";
import type { SetupContext, SetupInitialSyncResult } from "../../src/services/setup.js";
import { InitialSyncInProgressError } from "../../src/services/sync.js";

type User = { id: string; username: string; passwordHash: string };
type Session = { userId: string; digest: string; expiresAt: Date };

const bootstrapSecret = "bootstrap-secret-for-tests-32-characters";

class MemoryAuthStore implements AuthStore {
  private user: User | null = null;
  private session: Session | null = null;

  async countUsers(): Promise<number> {
    return this.user ? 1 : 0;
  }

  async createInitialUser(input: Omit<User, "id">): Promise<User | null> {
    if (this.user) return null;
    return this.createUser(input);
  }

  async createUser(input: Omit<User, "id">): Promise<User> {
    this.user = { id: "user-1", ...input };
    return this.user;
  }

  async findUserByUsername(username: string): Promise<User | null> {
    return this.user?.username === username ? this.user : null;
  }

  async createSession(session: Session): Promise<void> {
    this.session = session;
  }

  async findSessionByDigest(digest: string): Promise<Session | null> {
    return this.session?.digest === digest ? this.session : null;
  }

  async deleteSession(): Promise<void> {
    this.session = null;
  }
}

const setupContext: SetupContext = {
  encryptionKeyValid: true,
  providers: [
    {
      provider: "youtube",
      name: "youtube",
      displayName: "YouTube",
      enabled: true,
      configured: true,
      source: "env",
      mock: false,
      clientId: "env-youtube-client",
      hasClientSecret: true,
      hasApiKey: false,
      callbackUri: "http://localhost:5010/api/youtube/connect/callback",
      redirectUri: "http://localhost:5010/api/youtube/connect/callback",
      connectPath: "/api/providers/youtube/connect/start",
      connectedAccounts: 0,
    },
    {
      provider: "tiktok",
      name: "tiktok",
      displayName: "TikTok",
      enabled: true,
      configured: true,
      source: "mock",
      mock: true,
      clientId: "",
      hasClientSecret: false,
      hasApiKey: false,
      callbackUri: "http://localhost:5010/api/providers/tiktok/connect/callback",
      redirectUri: "http://localhost:5010/api/providers/tiktok/connect/callback",
      connectPath: "/api/providers/tiktok/connect/start",
      connectedAccounts: 0,
    },
    {
      provider: "instagram",
      name: "instagram",
      displayName: "Instagram",
      enabled: true,
      configured: true,
      source: "mock",
      mock: true,
      clientId: "",
      hasClientSecret: false,
      hasApiKey: false,
      callbackUri: "http://localhost:5010/api/providers/instagram/connect/callback",
      redirectUri: "http://localhost:5010/api/providers/instagram/connect/callback",
      connectPath: "/api/providers/instagram/connect/start",
      connectedAccounts: 0,
    },
  ],
  accounts: [],
};

class MemoryProviderConfigStore implements ProviderAppConfigStore {
  private readonly rows = new Map<ProviderName, StoredProviderAppConfig>();
  async get(provider: ProviderName) { return this.rows.get(provider) ?? null; }
  async list() { return [...this.rows.values()]; }
  async upsert(input: UpsertProviderAppConfigInput) {
    const saved: StoredProviderAppConfig = { ...input, updatedAt: input.updatedAt ?? new Date() };
    this.rows.set(input.provider, saved);
    return saved;
  }
  async delete(provider: ProviderName) { return this.rows.delete(provider); }
}

function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    appBaseUrl: "http://localhost:5010",
    port: 5010,
    databaseUrl: "postgres://localhost/test",
    tokenEncryptionKey: Buffer.alloc(32, 9),
    bootstrapSecret,
    readApiToken: "",
    readApiTokenNext: "",
    cookieSecure: false,
    syncIntervalMs: 6 * 60 * 60 * 1000,
    googleClientId: "env-youtube-client",
    googleClientSecret: "env-youtube-secret",
    googleRedirectUri: "http://localhost:5010/api/youtube/connect/callback",
    youtubeApiKey: "",
    tiktokClientKey: "",
    tiktokClientSecret: "",
    tiktokRedirectUri: "",
    tiktokMock: false,
    instagramClientId: "",
    instagramClientSecret: "",
    instagramRedirectUri: "",
    instagramMock: false,
    ntfyUrl: "",
    ntfyTopic: "",
    ntfyToken: "",
    ...overrides,
  };
}

function createApp(options: {
  initialSyncError?: Error;
  initialSyncResult?: SetupInitialSyncResult[];
} = {}) {
  const auth = new AuthService(new MemoryAuthStore(), { bootstrapSecret });
  let receivedSelection: { mode: string; since: Date | null } | undefined;
  const app = buildApp({
    health: { databaseReady: async () => true },
    auth: { service: auth, cookieSecure: false },
    setup: {
      getContext: async () => setupContext,
      initialSync: async (selection) => {
        receivedSelection = selection;
        if (options.initialSyncError) throw options.initialSyncError;
        return options.initialSyncResult ?? [
          {
            accountId: "account-1",
            provider: "youtube",
            displayName: "Channel",
            status: "completed",
            syncRunId: "run-1",
            pagesProcessed: 2,
            itemsProcessed: 10,
            errorMessage: null,
          },
        ];
      },
    },
  });
  return { app, getReceivedSelection: () => receivedSelection };
}

async function signIn(app: ReturnType<typeof createApp>["app"]): Promise<string> {
  await app.inject({
    method: "POST",
    url: "/api/setup",
    payload: { username: "admin", password: "long-enough-password", bootstrapSecret },
  });
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "admin", password: "long-enough-password" },
  });
  return login.headers["set-cookie"] as string;
}

describe("setup routes", () => {
  it("requires authentication for setup context and initial sync", async () => {
    const { app } = createApp();

    const context = await app.inject({ method: "GET", url: "/api/setup/context" });
    const initialSync = await app.inject({
      method: "POST",
      url: "/api/setup/initial-sync",
      payload: { mode: "all" },
    });

    expect(context.statusCode).toBe(401);
    expect(initialSync.statusCode).toBe(401);
    await app.close();
  });

  it("returns safe setup context without credential or key fields", async () => {
    const { app } = createApp();
    const cookie = await signIn(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/setup/context",
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(setupContext);
    expect(JSON.stringify(response.json())).not.toMatch(
      /accessToken|refreshToken|(?<!has)clientSecret|oauthState|encryptionKey(?!Valid)/i,
    );
    await app.close();
  });

  it("rejects invalid initial-sync modes and dates", async () => {
    const { app } = createApp();
    const cookie = await signIn(app);

    const invalidMode = await app.inject({
      method: "POST",
      url: "/api/setup/initial-sync",
      headers: { cookie },
      payload: { mode: "everything" },
    });
    const invalidDate = await app.inject({
      method: "POST",
      url: "/api/setup/initial-sync",
      headers: { cookie },
      payload: { mode: "since", since: "2026-02-30" },
    });

    expect(invalidMode.statusCode).toBe(400);
    expect(invalidMode.json()).toEqual({ error: "invalid_backfill_selection" });
    expect(invalidDate.statusCode).toBe(400);
    expect(invalidDate.json()).toEqual({ error: "invalid_backfill_selection" });
    await app.close();
  });

  it("passes valid initial-sync selections to the service and returns items", async () => {
    const { app, getReceivedSelection } = createApp();
    const cookie = await signIn(app);

    const response = await app.inject({
      method: "POST",
      url: "/api/setup/initial-sync",
      headers: { cookie },
      payload: { mode: "since", since: "2026-01-15" },
    });

    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({
      items: [
        expect.objectContaining({ accountId: "account-1", status: "completed" }),
      ],
    });
    expect(getReceivedSelection()).toEqual({
      mode: "since",
      since: new Date("2026-01-15T00:00:00.000Z"),
    });
    await app.close();
  });

  it("returns a conflict when initial sync has no pending accounts", async () => {
    const { app } = createApp({ initialSyncResult: [] });
    const cookie = await signIn(app);

    const response = await app.inject({
      method: "POST",
      url: "/api/setup/initial-sync",
      headers: { cookie },
      payload: { mode: "all" },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "no_pending_accounts" });
    await app.close();
  });

  it("returns a distinct conflict when another initial sync owns the coordinator", async () => {
    const { app } = createApp({ initialSyncError: new InitialSyncInProgressError() });
    const cookie = await signIn(app);

    const response = await app.inject({
      method: "POST",
      url: "/api/setup/initial-sync",
      headers: { cookie },
      payload: { mode: "all" },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "initial_sync_in_progress" });
    await app.close();
  });

  it("supports authenticated provider credential CRUD and redacts secrets in status and context", async () => {
    const auth = new AuthService(new MemoryAuthStore(), { bootstrapSecret });
    const providerConfigs = new ProviderConfigService(new MemoryProviderConfigStore(), testConfig());
    const app = buildApp({
      health: { databaseReady: async () => true },
      auth: { service: auth, cookieSecure: false },
      setup: {
        getContext: async () => ({
          encryptionKeyValid: true,
          providers: await providerConfigs.listSetupProviders(),
          accounts: [],
        }),
        saveProvider: (provider, input) => providerConfigs.saveProviderConfig(provider, input),
        deleteProvider: (provider) => providerConfigs.deleteProviderConfig(provider),
        initialSync: async () => [],
      },
    });

    const anonStatus = await app.inject({ method: "GET", url: "/api/setup/status" });
    expect(anonStatus.statusCode).toBe(200);
    expect(anonStatus.json()).toEqual({ configured: false });

    const anonPut = await app.inject({
      method: "PUT",
      url: "/api/setup/providers/tiktok",
      payload: { clientId: "tt-key", clientSecret: "tt-secret" },
    });
    expect(anonPut.statusCode).toBe(401);

    const cookie = await signIn(app);

    const invalidProvider = await app.inject({
      method: "PUT",
      url: "/api/setup/providers/vine",
      headers: { cookie },
      payload: { clientId: "x", clientSecret: "y" },
    });
    expect(invalidProvider.statusCode).toBe(404);

    const missingSecret = await app.inject({
      method: "PUT",
      url: "/api/setup/providers/tiktok",
      headers: { cookie },
      payload: { clientId: "tt-key" },
    });
    expect(missingSecret.statusCode).toBe(400);
    expect(missingSecret.json()).toMatchObject({ error: "client_secret_required" });

    const saved = await app.inject({
      method: "PUT",
      url: "/api/setup/providers/tiktok",
      headers: { cookie },
      payload: { clientId: "tt-key", clientSecret: "tt-super-secret-value" },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({
      provider: {
        provider: "tiktok",
        configured: true,
        source: "ui",
        clientId: "tt-key",
        hasClientSecret: true,
      },
    });
    expect(saved.body).not.toContain("tt-super-secret-value");

    const authedStatus = await app.inject({
      method: "GET",
      url: "/api/setup/status",
      headers: { cookie },
    });
    expect(authedStatus.statusCode).toBe(200);
    const statusJson = authedStatus.json() as { configured: boolean; providers: Array<{ provider: string; source: string }> };
    expect(statusJson.configured).toBe(true);
    expect(statusJson.providers.map((p) => p.provider)).toEqual(["youtube", "tiktok", "instagram"]);
    expect(statusJson.providers.map((p) => p.source)).toEqual(["env", "ui", "none"]);
    expect(authedStatus.body).not.toContain("tt-super-secret-value");
    expect(authedStatus.body).not.toContain("env-youtube-secret");

    const updatedClientIdOnly = await app.inject({
      method: "PUT",
      url: "/api/setup/providers/tiktok",
      headers: { cookie },
      payload: { clientId: "tt-key-2" },
    });
    expect(updatedClientIdOnly.statusCode).toBe(200);
    expect(updatedClientIdOnly.json().provider).toMatchObject({
      clientId: "tt-key-2",
      hasClientSecret: true,
      source: "ui",
    });

    const deleted = await app.inject({
      method: "DELETE",
      url: "/api/setup/providers/tiktok",
      headers: { cookie },
    });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json().provider).toMatchObject({
      provider: "tiktok",
      configured: false,
      source: "none",
      clientId: "",
      hasClientSecret: false,
    });
    await app.close();
  });
});
