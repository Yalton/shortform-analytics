import { describe, expect, it, vi } from "vitest";

import { buildApp } from "../../src/app.js";
import { AuthService, type AuthStore } from "../../src/services/auth.js";
import {
  YouTubeOAuthService,
  type YouTubeConnectionStore,
} from "../../src/providers/youtube/oauth.js";
import { InMemoryOAuthStateStore } from "../../src/security/oauth-state.js";
import { createProviderRegistry } from "../../src/providers/registry.js";
import type { ProviderAccount, ProviderAdapter } from "../../src/providers/types.js";

const bootstrapSecret = "bootstrap-secret-for-tests-32-characters";

class MemoryAuthStore implements AuthStore {
  private readonly users = new Map<string, { id: string; username: string; passwordHash: string }>();
  private readonly sessions = new Map<string, { userId: string; digest: string; expiresAt: Date }>();

  async countUsers() { return this.users.size; }
  async createInitialUser(input: { username: string; passwordHash: string }) {
    if (this.users.size > 0) return null;
    return this.createUser(input);
  }
  async createUser(input: { username: string; passwordHash: string }) {
    const user = { id: "user-1", ...input };
    this.users.set(user.username, user);
    return user;
  }
  async findUserByUsername(username: string) { return this.users.get(username) ?? null; }
  async createSession(session: { userId: string; digest: string; expiresAt: Date }) {
    this.sessions.set(session.digest, session);
  }
  async findSessionByDigest(digest: string) { return this.sessions.get(digest) ?? null; }
  async deleteSession(digest: string) { this.sessions.delete(digest); }
}

const account: ProviderAccount = {
  provider: "youtube",
  externalId: "channel-1",
  providerUserId: "channel-1",
  displayName: "Studio Channel",
  handle: "@studiochannel",
  profileUrl: "https://www.youtube.com/channel/channel-1",
  avatarUrl: null,
  accountType: "youtube_channel",
  followerCount: 10,
  uploadsPlaylistId: "uploads-1",
  nativeMetadata: {},
};

function createOAuthApp() {
  const auth = new AuthService(new MemoryAuthStore(), { sessionTtlMs: 60_000, bootstrapSecret });
  const stateStore = new InMemoryOAuthStateStore();
  const connectionStore: YouTubeConnectionStore & { saved?: unknown } = {
    async saveConnection(input) {
      connectionStore.saved = input;
      return { connectionId: "connection-1", accountId: "account-1" };
    },
  };
  const fetcher = vi.fn(async (input: string | URL, _init?: RequestInit) => {
    expect(input.toString()).toBe("https://oauth2.googleapis.com/token");
    return new Response(
      JSON.stringify({
        access_token: "access-token-secret",
        refresh_token: "refresh-token-secret",
        expires_in: 3600,
        scope: "https://www.googleapis.com/auth/youtube.readonly",
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });
  const sleep = vi.fn(async (_milliseconds: number) => {});
  const oauth = new YouTubeOAuthService({
    clientId: "client-id",
    clientSecret: "client-secret",
    redirectUri: "http://localhost:5010/api/youtube/connect/callback",
    encryptionKey: Buffer.alloc(32, 3),
    stateStore,
    connectionStore,
    adapter: { listAccounts: async () => [account] },
    fetcher,
    sleep,
  });
  const fakeAdapter = {
    provider: "youtube",
    describeCapabilities: () => ({ contentTypes: [], metrics: {} }),
    listAccounts: async () => [account],
    syncAccount: async () => {
      throw new Error("not used");
    },
  } as unknown as ProviderAdapter;
  const registry = createProviderRegistry([
    {
      name: "youtube",
      displayName: "YouTube",
      adapter: fakeAdapter,
      oauth,
    },
  ]);
  const app = buildApp({
    health: { databaseReady: async () => true },
    auth: { service: auth, cookieSecure: false },
    providers: { registry },
  });
  return { app, connectionStore, oauth, fetcher, sleep };
}

async function authenticate(app: Awaited<ReturnType<typeof buildApp>>) {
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

describe("YouTube OAuth routes", () => {
  it("starts OAuth with state, PKCE, and read-only scopes", async () => {
    const { app } = createOAuthApp();
    const cookie = await authenticate(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/providers/youtube/connect/start",
      headers: { cookie },
    });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toContain(
      "scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fyoutube.readonly",
    );
    expect(response.headers.location).toContain("code_challenge=");
    expect(response.headers.location).toContain("state=");
    await app.close();
  });

  it("exchanges the callback and persists encrypted tokens only", async () => {
    const { app, connectionStore } = createOAuthApp();
    const cookie = await authenticate(app);
    const started = await app.inject({
      method: "GET",
      url: "/api/providers/youtube/connect/start",
      headers: { cookie },
    });
    const location = new URL(started.headers.location as string);
    const callback = await app.inject({
      method: "GET",
      url: `/api/providers/youtube/connect/callback?code=authorization-code&state=${location.searchParams.get("state")}`,
      headers: { cookie },
    });

    expect(callback.statusCode).toBe(302);
    expect(connectionStore.saved).toMatchObject({
      provider: "youtube",
      providerUserId: "channel-1",
    });
    expect(connectionStore.saved).not.toMatchObject({
      accessToken: "access-token-secret",
      refreshToken: "refresh-token-secret",
    });
    await app.close();
  });

  it("refreshes an access token through Google's token endpoint", async () => {
    const { app, oauth, fetcher } = createOAuthApp();

    await expect(
      oauth.refreshAccessToken({
        accessToken: "access-token-secret",
        refreshToken: "refresh-token-secret",
      }),
    ).resolves.toMatchObject({
      accessToken: "access-token-secret",
      tokenExpiresAt: expect.any(Date),
    });

    const request = fetcher.mock.calls[0]?.[1] as RequestInit;
    const body = new URLSearchParams(String(request.body));
    expect(body.get("grant_type")).toBe("refresh_token");
    expect(body.get("refresh_token")).toBe("refresh-token-secret");
    await app.close();
  });

  it("retries transient token refresh failures with bounded exponential backoff", async () => {
    const { app, oauth, fetcher, sleep } = createOAuthApp();
    fetcher.mockReset();
    fetcher
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(new Response(
        JSON.stringify({ access_token: "refreshed-access-token", expires_in: 3600 }),
        { status: 200, headers: { "content-type": "application/json" } },
      ));

    await expect(
      oauth.refreshAccessToken({
        accessToken: "access-token-secret",
        refreshToken: "refresh-token-secret",
      }),
    ).resolves.toMatchObject({
      accessToken: "refreshed-access-token",
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenNthCalledWith(1, 250);
    expect(sleep).toHaveBeenNthCalledWith(2, 500);
    await app.close();
  });

  it("preserves transient categories after the refresh retry budget is exhausted", async () => {
    const { app, oauth, fetcher, sleep } = createOAuthApp();
    fetcher.mockReset();
    fetcher.mockResolvedValue(new Response(null, { status: 429 }));
    await expect(
      oauth.refreshAccessToken({
        accessToken: "access-token-secret",
        refreshToken: "refresh-token-secret",
      }),
    ).rejects.toMatchObject({
      category: "rate_limit",
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);

    fetcher.mockReset();
    fetcher.mockResolvedValue(new Response(null, { status: 503 }));
    await expect(
      oauth.refreshAccessToken({
        accessToken: "access-token-secret",
        refreshToken: "refresh-token-secret",
      }),
    ).rejects.toMatchObject({
      category: "temporary",
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(4);
    await app.close();
  });
});
