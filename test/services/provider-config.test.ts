import { describe, expect, it, vi } from "vitest";

import type { AppConfig } from "../../src/config.js";
import type {
  ProviderAppConfigStore,
  StoredProviderAppConfig,
  UpsertProviderAppConfigInput,
} from "../../src/db/provider-config-store.js";
import { InstagramOAuthService } from "../../src/providers/instagram/oauth.js";
import { TikTokOAuthService } from "../../src/providers/tiktok/oauth.js";
import type { ProviderAccount, ProviderName } from "../../src/providers/types.js";
import { YouTubeApiClient } from "../../src/providers/youtube/api.js";
import { YouTubeOAuthService } from "../../src/providers/youtube/oauth.js";
import { decryptSecret } from "../../src/security/crypto.js";
import { InMemoryOAuthStateStore } from "../../src/security/oauth-state.js";
import {
  defaultCallbackUri,
  ProviderConfigService,
  ProviderConfigValidationError,
  ProviderNotConfiguredError,
} from "../../src/services/provider-config.js";

class MemoryProviderAppConfigStore implements ProviderAppConfigStore {
  readonly rows = new Map<ProviderName, StoredProviderAppConfig>();

  async get(provider: ProviderName): Promise<StoredProviderAppConfig | null> {
    return this.rows.get(provider) ?? null;
  }

  async list(): Promise<StoredProviderAppConfig[]> {
    return [...this.rows.values()];
  }

  async upsert(input: UpsertProviderAppConfigInput): Promise<StoredProviderAppConfig> {
    const saved: StoredProviderAppConfig = {
      provider: input.provider,
      clientId: input.clientId,
      clientSecretCiphertext: input.clientSecretCiphertext,
      apiKeyCiphertext: input.apiKeyCiphertext,
      redirectUri: input.redirectUri,
      updatedAt: input.updatedAt ?? new Date(),
    };
    this.rows.set(input.provider, saved);
    return saved;
  }

  async delete(provider: ProviderName): Promise<boolean> {
    return this.rows.delete(provider);
  }
}

const encryptionKey = Buffer.alloc(32, 7);

function makeConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    appBaseUrl: "https://shorts.example.test",
    port: 5010,
    databaseUrl: "postgres://localhost/test",
    tokenEncryptionKey: encryptionKey,
    bootstrapSecret: "a".repeat(32),
    readApiToken: "",
    readApiTokenNext: "",
    cookieSecure: false,
    syncIntervalMs: 6 * 60 * 60 * 1000,
    googleClientId: "",
    googleClientSecret: "",
    googleRedirectUri: "",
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

describe("ProviderConfigService", () => {
  it("encrypts client secrets and YouTube API keys at rest and never returns them in setup info", async () => {
    const store = new MemoryProviderAppConfigStore();
    const service = new ProviderConfigService(store, makeConfig());

    const saved = await service.saveProviderConfig("youtube", {
      clientId: "yt-client-id",
      clientSecret: "yt-super-secret",
      apiKey: "yt-data-api-key",
    });

    const stored = store.rows.get("youtube");
    expect(stored).toBeDefined();
    expect(stored!.clientSecretCiphertext).toMatch(/^v1:/);
    expect(stored!.clientSecretCiphertext).not.toContain("yt-super-secret");
    expect(decryptSecret(stored!.clientSecretCiphertext, encryptionKey)).toBe("yt-super-secret");
    expect(stored!.apiKeyCiphertext).toMatch(/^v1:/);
    expect(stored!.apiKeyCiphertext).not.toContain("yt-data-api-key");
    expect(decryptSecret(stored!.apiKeyCiphertext!, encryptionKey)).toBe("yt-data-api-key");

    expect(saved).toMatchObject({
      provider: "youtube",
      name: "youtube",
      configured: true,
      source: "ui",
      clientId: "yt-client-id",
      hasClientSecret: true,
      hasApiKey: true,
      callbackUri: "https://shorts.example.test/api/youtube/connect/callback",
    });
    expect(JSON.stringify(saved)).not.toContain("yt-super-secret");
    expect(JSON.stringify(saved)).not.toContain("yt-data-api-key");
  });

  it("prefers DB credentials over .env and falls back to .env after delete", async () => {
    const store = new MemoryProviderAppConfigStore();
    const service = new ProviderConfigService(
      store,
      makeConfig({
        tiktokClientKey: "env-tiktok-key",
        tiktokClientSecret: "env-tiktok-secret",
        tiktokRedirectUri: "https://env.example.test/tiktok/cb",
      }),
    );

    const beforeSave = await service.resolve("tiktok");
    expect(beforeSave).toMatchObject({
      configured: true,
      source: "env",
      clientId: "env-tiktok-key",
      clientSecret: "env-tiktok-secret",
      redirectUri: "https://env.example.test/tiktok/cb",
    });

    await service.saveProviderConfig("tiktok", {
      clientId: "ui-tiktok-key",
      clientSecret: "ui-tiktok-secret",
    });

    const fromUi = await service.resolve("tiktok");
    expect(fromUi).toMatchObject({
      configured: true,
      source: "ui",
      clientId: "ui-tiktok-key",
      clientSecret: "ui-tiktok-secret",
      redirectUri: "https://shorts.example.test/api/providers/tiktok/connect/callback",
    });

    const afterDelete = await service.deleteProviderConfig("tiktok");
    expect(afterDelete).toMatchObject({
      configured: true,
      source: "env",
      clientId: "env-tiktok-key",
      hasClientSecret: true,
      callbackUri: "https://env.example.test/tiktok/cb",
    });
  });

  it("preserves existing secrets and API keys on blank updates and clears API key on clearApiKey", async () => {
    const store = new MemoryProviderAppConfigStore();
    const service = new ProviderConfigService(store, makeConfig());

    await service.saveProviderConfig("youtube", {
      clientId: "yt-id-1",
      clientSecret: "yt-secret-1",
      apiKey: "yt-api-key-1",
    });

    const updated = await service.saveProviderConfig("youtube", {
      clientId: "yt-id-2",
      clientSecret: "   ",
      apiKey: "",
    });
    expect(updated.clientId).toBe("yt-id-2");
    expect(updated.hasClientSecret).toBe(true);
    expect(updated.hasApiKey).toBe(true);
    expect(await service.resolve("youtube")).toMatchObject({
      clientId: "yt-id-2",
      clientSecret: "yt-secret-1",
      apiKey: "yt-api-key-1",
    });

    const clearedKey = await service.saveProviderConfig("youtube", {
      clientId: "yt-id-2",
      clearApiKey: true,
    });
    expect(clearedKey.hasApiKey).toBe(false);
    expect(await service.resolveYouTubeApiKey()).toBe("");
  });

  it("validates required clientId, initial clientSecret, and redirectUri format", async () => {
    const service = new ProviderConfigService(new MemoryProviderAppConfigStore(), makeConfig());

    await expect(
      service.saveProviderConfig("instagram", { clientId: "  ", clientSecret: "secret" }),
    ).rejects.toThrow(ProviderConfigValidationError);

    await expect(
      service.saveProviderConfig("instagram", { clientId: "ig-id" }),
    ).rejects.toMatchObject({ code: "client_secret_required" });

    await expect(
      service.saveProviderConfig("instagram", {
        clientId: "ig-id",
        clientSecret: "ig-secret",
        redirectUri: "not-a-url",
      }),
    ).rejects.toMatchObject({ code: "invalid_redirect_uri" });
  });

  it("always lists youtube, tiktok, and instagram in order with default callback URIs and mock status", async () => {
    const service = new ProviderConfigService(
      new MemoryProviderAppConfigStore(),
      makeConfig({
        appBaseUrl: "https://shorts.example.test/",
        googleClientId: "env-google-id",
        googleClientSecret: "env-google-secret",
        instagramMock: true,
      }),
    );

    expect(defaultCallbackUri("https://shorts.example.test/", "youtube")).toBe(
      "https://shorts.example.test/api/youtube/connect/callback",
    );

    const providers = await service.listSetupProviders(new Map([["youtube", 2]]));
    expect(providers.map((p) => p.provider)).toEqual(["youtube", "tiktok", "instagram"]);
    expect(providers[0]).toMatchObject({
      provider: "youtube",
      configured: true,
      source: "env",
      connectedAccounts: 2,
      callbackUri: "https://shorts.example.test/api/youtube/connect/callback",
    });
    expect(providers[1]).toMatchObject({
      provider: "tiktok",
      configured: false,
      source: "none",
      connectedAccounts: 0,
      callbackUri: "https://shorts.example.test/api/providers/tiktok/connect/callback",
    });
    expect(providers[2]).toMatchObject({
      provider: "instagram",
      configured: true,
      source: "mock",
      mock: true,
      callbackUri: "https://shorts.example.test/api/providers/instagram/connect/callback",
    });
  });

  it("resolves OAuth credentials and YouTube comment API key dynamically without restarting", async () => {
    const store = new MemoryProviderAppConfigStore();
    const service = new ProviderConfigService(store, makeConfig());

    const tiktokAccount: ProviderAccount = {
      provider: "tiktok",
      externalId: "tt-1",
      providerUserId: "tt-1",
      displayName: "Creator",
      handle: "@creator",
      profileUrl: "https://www.tiktok.com/@creator",
      avatarUrl: null,
      accountType: "tiktok_account",
      followerCount: 100,
      uploadsPlaylistId: "",
      nativeMetadata: {},
    };

    const tiktokOAuth = new TikTokOAuthService({
      resolveCredentials: async () => {
        const creds = await service.requireOAuthCredentials("tiktok");
        return {
          clientKey: creds.clientId,
          clientSecret: creds.clientSecret,
          redirectUri: creds.redirectUri,
        };
      },
      encryptionKey,
      stateStore: new InMemoryOAuthStateStore(),
      connectionStore: {
        saveConnection: async () => ({ connectionId: "conn-1", accountId: "acc-1" }),
      },
      adapter: { listAccounts: async () => [tiktokAccount] },
    });

    const instagramOAuth = new InstagramOAuthService({
      resolveCredentials: () => service.requireOAuthCredentials("instagram"),
      encryptionKey,
      stateStore: new InMemoryOAuthStateStore(),
      connectionStore: {
        saveConnection: async () => ({ connectionId: "conn-2", accountId: "acc-2" }),
      },
      adapter: { listAccounts: async () => [] },
    });

    const youtubeOAuth = new YouTubeOAuthService({
      resolveCredentials: () => service.requireOAuthCredentials("youtube"),
      encryptionKey,
      stateStore: new InMemoryOAuthStateStore(),
      connectionStore: {
        saveConnection: async () => ({ connectionId: "conn-3", accountId: "acc-3" }),
      },
      adapter: { listAccounts: async () => [] },
    });

    await expect(tiktokOAuth.start()).rejects.toBeInstanceOf(ProviderNotConfiguredError);
    await expect(instagramOAuth.start()).rejects.toBeInstanceOf(ProviderNotConfiguredError);
    await expect(youtubeOAuth.start()).rejects.toBeInstanceOf(ProviderNotConfiguredError);

    await service.saveProviderConfig("tiktok", {
      clientId: "live-tt-key",
      clientSecret: "live-tt-secret",
    });
    await service.saveProviderConfig("instagram", {
      clientId: "live-ig-id",
      clientSecret: "live-ig-secret",
    });
    await service.saveProviderConfig("youtube", {
      clientId: "live-yt-id",
      clientSecret: "live-yt-secret",
      apiKey: "live-yt-comment-key",
    });

    const ttUrl = new URL(await tiktokOAuth.start());
    expect(ttUrl.searchParams.get("client_key")).toBe("live-tt-key");
    expect(ttUrl.searchParams.get("redirect_uri")).toBe(
      "https://shorts.example.test/api/providers/tiktok/connect/callback",
    );

    const igUrl = new URL(await instagramOAuth.start());
    expect(igUrl.searchParams.get("client_id")).toBe("live-ig-id");
    expect(igUrl.searchParams.get("redirect_uri")).toBe(
      "https://shorts.example.test/api/providers/instagram/connect/callback",
    );

    const ytUrl = new URL(await youtubeOAuth.start());
    expect(ytUrl.searchParams.get("client_id")).toBe("live-yt-id");
    expect(ytUrl.searchParams.get("redirect_uri")).toBe(
      "https://shorts.example.test/api/youtube/connect/callback",
    );

    const seenHeaders: Array<Record<string, string>> = [];
    const fetcher = vi.fn(async (_input: string | URL, init?: RequestInit) => {
      seenHeaders.push((init?.headers ?? {}) as Record<string, string>);
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const ytApi = new YouTubeApiClient(fetcher, {
      resolveApiKey: () => service.resolveYouTubeApiKey(),
    });

    await ytApi.fetchVideoComments("oauth-token", "vid-1");
    expect(seenHeaders[0]).toMatchObject({ "X-Goog-Api-Key": "live-yt-comment-key" });

    await service.saveProviderConfig("youtube", {
      clientId: "live-yt-id",
      clearApiKey: true,
    });
    await ytApi.fetchVideoComments("oauth-token", "vid-1");
    expect(seenHeaders[1]).toMatchObject({ Authorization: "Bearer oauth-token" });
  });
});
