import { describe, expect, it } from "vitest";

import type { AppConfig } from "../src/config.js";
import {
  buildSetupProviderInfo,
  shouldRegisterInstagram,
  shouldRegisterTikTok,
} from "../src/runtime.js";
import { createProviderRegistry } from "../src/providers/registry.js";

function config(overrides: Partial<AppConfig>): AppConfig {
  return {
    port: 5010,
    databaseUrl: "postgres://localhost/test",
    appBaseUrl: "http://localhost:5010",
    tokenEncryptionKey: Buffer.alloc(32, 1),
    bootstrapSecret: "a".repeat(32),
    readApiToken: "",
    readApiTokenNext: "",
    cookieSecure: false,
    syncIntervalMs: 6 * 60 * 60 * 1000,
    googleClientId: "",
    googleClientSecret: "",
    googleRedirectUri: "",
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
    youtubeApiKey: "",
    ...overrides,
  };
}

const credentials = {
  tiktokClientKey: "key",
  tiktokClientSecret: "secret",
  tiktokRedirectUri: "https://example.test/cb",
};

const instagramCredentials = {
  instagramClientId: "client-id",
  instagramClientSecret: "client-secret",
  instagramRedirectUri: "https://example.test/ig-cb",
};

describe("TikTok registration", () => {
  it("does not register without credentials or mock mode", () => {
    expect(shouldRegisterTikTok(config({}))).toBe(false);
  });

  it("does not register on partial credentials", () => {
    expect(shouldRegisterTikTok(config({ tiktokClientKey: "key" }))).toBe(false);
    expect(
      shouldRegisterTikTok(config({ tiktokClientKey: "key", tiktokClientSecret: "secret" })),
    ).toBe(false);
  });

  it("registers on all three real credentials", () => {
    expect(shouldRegisterTikTok(config(credentials))).toBe(true);
  });

  it("registers in mock mode with no credentials at all", () => {
    expect(shouldRegisterTikTok(config({ tiktokMock: true }))).toBe(true);
  });

  it("registers in mock mode regardless of credential values", () => {
    expect(shouldRegisterTikTok(config({ ...credentials, tiktokMock: true }))).toBe(true);
    expect(
      shouldRegisterTikTok(config({ tiktokClientKey: "junk", tiktokMock: true })),
    ).toBe(true);
  });
});

describe("Instagram registration", () => {
  it("does not register without credentials or mock mode", () => {
    expect(shouldRegisterInstagram(config({}))).toBe(false);
  });

  it("does not register on partial credentials", () => {
    expect(shouldRegisterInstagram(config({ instagramClientId: "id" }))).toBe(false);
    expect(
      shouldRegisterInstagram(
        config({ instagramClientId: "id", instagramClientSecret: "secret" }),
      ),
    ).toBe(false);
  });

  it("registers on all three real credentials", () => {
    expect(shouldRegisterInstagram(config(instagramCredentials))).toBe(true);
  });

  it("registers in mock mode with no credentials at all", () => {
    expect(shouldRegisterInstagram(config({ instagramMock: true }))).toBe(true);
  });

  it("registers in mock mode regardless of credential values", () => {
    expect(
      shouldRegisterInstagram(config({ ...instagramCredentials, instagramMock: true })),
    ).toBe(true);
    expect(
      shouldRegisterInstagram(config({ instagramClientId: "junk", instagramMock: true })),
    ).toBe(true);
  });
});

describe("setup provider metadata", () => {
  it("marks mocks and supplies local mock callbacks without changing real callbacks", () => {
    const adapter = fakeAdapter();
    const registry = createProviderRegistry([
      {
        name: "youtube",
        displayName: "YouTube",
        adapter,
        oauth: { start: async () => "", complete: async () => undefined, refreshAccessToken: async () => ({ accessToken: "", tokenExpiresAt: null }) },
      },
      {
        name: "tiktok",
        displayName: "TikTok",
        adapter,
        oauth: { start: async () => "", complete: async () => undefined, refreshAccessToken: async () => ({ accessToken: "", tokenExpiresAt: null }) },
      },
      {
        name: "instagram",
        displayName: "Instagram",
        adapter,
        oauth: { start: async () => "", complete: async () => undefined, refreshAccessToken: async () => ({ accessToken: "", tokenExpiresAt: null }) },
      },
    ]);

    const metadata = buildSetupProviderInfo(
      config({
        googleRedirectUri: "https://google.example/callback",
        tiktokMock: true,
        tiktokRedirectUri: "",
        instagramRedirectUri: "https://instagram.example/callback",
      }),
      registry,
    );

    expect(metadata).toEqual([
      expect.objectContaining({
        name: "youtube",
        enabled: true,
        mock: false,
        redirectUri: "https://google.example/callback",
      }),
      expect.objectContaining({
        name: "tiktok",
        enabled: true,
        mock: true,
        redirectUri: "http://localhost:5010/api/providers/tiktok/connect/callback",
      }),
      expect.objectContaining({
        name: "instagram",
        enabled: true,
        mock: false,
        redirectUri: "https://instagram.example/callback",
      }),
    ]);
  });
});

function fakeAdapter() {
  return {
    provider: "youtube" as const,
    describeCapabilities: () => ({ contentTypes: [], metrics: {} }),
    listAccounts: async () => [],
    syncAccount: async () => { throw new Error("not used"); },
  };
}
