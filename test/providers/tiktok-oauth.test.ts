import { describe, expect, it, vi } from "vitest";

import { ProviderError } from "../../src/domain/errors.js";
import { InMemoryOAuthStateStore } from "../../src/security/oauth-state.js";
import { TikTokOAuthService } from "../../src/providers/tiktok/oauth.js";

const encryptionKey = Buffer.alloc(32, 7);

function service(fetcher: (input: string | URL, init?: RequestInit) => Promise<Response>) {
  return new TikTokOAuthService({
    clientKey: "client-key-1",
    clientSecret: "client-secret-1",
    redirectUri: "https://example.test/api/providers/tiktok/connect/callback",
    encryptionKey,
    stateStore: new InMemoryOAuthStateStore(),
    connectionStore: { saveConnection: vi.fn().mockResolvedValue({ connectionId: "c", accountId: "a" }) },
    adapter: { listAccounts: vi.fn().mockResolvedValue([]) },
    fetcher,
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("TikTok authorization URL", () => {
  it("sends client_key, not client_id", async () => {
    const url = new URL(await service(async () => jsonResponse({})).start());

    expect(url.searchParams.get("client_key")).toBe("client-key-1");
    expect(url.searchParams.get("client_id")).toBeNull();
  });

  it("points at the TikTok authorization host", async () => {
    const url = new URL(await service(async () => jsonResponse({})).start());

    expect(url.origin + url.pathname).toBe("https://www.tiktok.com/v2/auth/authorize/");
  });

  it("comma-delimits the requested scopes", async () => {
    const url = new URL(await service(async () => jsonResponse({})).start());
    const scope = url.searchParams.get("scope") ?? "";

    expect(scope).toContain(",");
    expect(scope).not.toContain(" ");
    expect(scope.split(",")).toEqual(
      expect.arrayContaining(["user.info.basic", "user.info.stats", "video.list"]),
    );
  });

  it("sends no PKCE parameters, which the web flow does not use", async () => {
    const url = new URL(await service(async () => jsonResponse({})).start());

    expect(url.searchParams.get("code_challenge")).toBeNull();
    expect(url.searchParams.get("code_challenge_method")).toBeNull();
  });

  it("sends a state parameter", async () => {
    const url = new URL(await service(async () => jsonResponse({})).start());

    expect((url.searchParams.get("state") ?? "").length).toBeGreaterThan(16);
  });

  it("sends response_type=code and the configured redirect uri", async () => {
    const url = new URL(await service(async () => jsonResponse({})).start());

    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://example.test/api/providers/tiktok/connect/callback",
    );
  });
});

describe("TikTok token exchange", () => {
  it("posts form-encoded credentials to the token endpoint", async () => {
    const calls: Array<{ url: string; body: string; contentType: string }> = [];
    const svc = service(async (input, init) => {
      calls.push({
        url: input.toString(),
        body: String(init?.body ?? ""),
        contentType: String(
          (init?.headers as Record<string, string> | undefined)?.["content-type"] ?? "",
        ),
      });
      return jsonResponse({
        access_token: "access-1",
        refresh_token: "refresh-1",
        expires_in: 86400,
        open_id: "open-id-1",
        scope: "user.info.basic,user.info.stats,video.list",
        token_type: "Bearer",
      });
    });

    const started = new URL(await svc.start());
    await svc.complete({ code: "auth-code", state: started.searchParams.get("state") as string });

    const call = calls[0]!;
    expect(call.url).toBe("https://open.tiktokapis.com/v2/oauth/token/");
    expect(call.contentType).toContain("application/x-www-form-urlencoded");
    const body = new URLSearchParams(call.body);
    expect(body.get("client_key")).toBe("client-key-1");
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code")).toBe("auth-code");
  });

  it("rejects a state it did not issue", async () => {
    const svc = service(async () => jsonResponse({}));

    await expect(svc.complete({ code: "c", state: "never-issued" })).rejects.toBeTruthy();
  });

  it("rejects a state a second time, because state is single use", async () => {
    const svc = service(async () =>
      jsonResponse({
        access_token: "access-1",
        refresh_token: "refresh-1",
        expires_in: 86400,
        open_id: "open-id-1",
        scope: "video.list",
      }),
    );
    const started = new URL(await svc.start());
    const state = started.searchParams.get("state") as string;

    await svc.complete({ code: "auth-code", state });

    await expect(svc.complete({ code: "auth-code", state })).rejects.toBeTruthy();
  });

  it("splits the comma-separated scope string into an array", async () => {
    const saveConnection = vi.fn().mockResolvedValue({ connectionId: "c", accountId: "a" });
    const svc = new TikTokOAuthService({
      clientKey: "k",
      clientSecret: "s",
      redirectUri: "https://example.test/cb",
      encryptionKey,
      stateStore: new InMemoryOAuthStateStore(),
      connectionStore: { saveConnection },
      adapter: {
        listAccounts: vi.fn().mockResolvedValue([
          {
            provider: "tiktok",
            externalId: "open-id-1",
            providerUserId: "open-id-1",
            displayName: "Creator",
            handle: null,
            profileUrl: "https://www.tiktok.com/@creator",
            avatarUrl: null,
            accountType: "tiktok_account",
            followerCount: 1,
            uploadsPlaylistId: "",
            nativeMetadata: {},
          },
        ]),
      },
      fetcher: async () =>
        jsonResponse({
          access_token: "access-1",
          refresh_token: "refresh-1",
          expires_in: 86400,
          open_id: "open-id-1",
          scope: "user.info.basic,video.list",
        }),
    });
    const started = new URL(await svc.start());

    await svc.complete({ code: "c", state: started.searchParams.get("state") as string });

    expect(saveConnection).toHaveBeenCalledWith(
      expect.objectContaining({ scopes: ["user.info.basic", "video.list"] }),
    );
  });

  it("stores tokens encrypted, never in plaintext", async () => {
    const saveConnection = vi.fn().mockResolvedValue({ connectionId: "c", accountId: "a" });
    const svc = new TikTokOAuthService({
      clientKey: "k",
      clientSecret: "s",
      redirectUri: "https://example.test/cb",
      encryptionKey,
      stateStore: new InMemoryOAuthStateStore(),
      connectionStore: { saveConnection },
      adapter: {
        listAccounts: vi.fn().mockResolvedValue([
          {
            provider: "tiktok",
            externalId: "open-id-1",
            providerUserId: "open-id-1",
            displayName: "Creator",
            handle: null,
            profileUrl: "https://www.tiktok.com/@creator",
            avatarUrl: null,
            accountType: "tiktok_account",
            followerCount: 1,
            uploadsPlaylistId: "",
            nativeMetadata: {},
          },
        ]),
      },
      fetcher: async () =>
        jsonResponse({
          access_token: "plaintext-access",
          refresh_token: "plaintext-refresh",
          expires_in: 86400,
          open_id: "open-id-1",
          scope: "video.list",
        }),
    });
    const started = new URL(await svc.start());

    await svc.complete({ code: "c", state: started.searchParams.get("state") as string });

    const saved = saveConnection.mock.calls[0]?.[0] as Record<string, string>;
    expect(saved.accessTokenCiphertext).not.toContain("plaintext-access");
    expect(saved.refreshTokenCiphertext).not.toContain("plaintext-refresh");
    expect(saved.accessTokenCiphertext!.startsWith("v1:")).toBe(true);
  });

  it("completes with an open_id-only account when listAccounts returns nothing", async () => {
    const saveConnection = vi.fn().mockResolvedValue({ connectionId: "c", accountId: "a" });
    const svc = new TikTokOAuthService({
      clientKey: "k",
      clientSecret: "s",
      redirectUri: "https://example.test/cb",
      encryptionKey,
      stateStore: new InMemoryOAuthStateStore(),
      connectionStore: { saveConnection },
      adapter: { listAccounts: vi.fn().mockResolvedValue([]) },
      fetcher: async () =>
        jsonResponse({
          access_token: "access-1",
          refresh_token: "refresh-1",
          expires_in: 86400,
          open_id: "open-id-fallback",
          scope: "video.list",
        }),
    });
    const started = new URL(await svc.start());

    await svc.complete({ code: "c", state: started.searchParams.get("state") as string });

    expect(saveConnection).toHaveBeenCalledWith(
      expect.objectContaining({ providerUserId: "open-id-fallback" }),
    );
  });

  it("rejects when the token response has no open_id and listAccounts is empty", async () => {
    const saveConnection = vi.fn().mockResolvedValue({ connectionId: "c", accountId: "a" });
    const svc = new TikTokOAuthService({
      clientKey: "k",
      clientSecret: "s",
      redirectUri: "https://example.test/cb",
      encryptionKey,
      stateStore: new InMemoryOAuthStateStore(),
      connectionStore: { saveConnection },
      adapter: { listAccounts: vi.fn().mockResolvedValue([]) },
      fetcher: async () =>
        jsonResponse({
          access_token: "access-1",
          refresh_token: "refresh-1",
          expires_in: 86400,
          scope: "video.list",
        }),
    });
    const started = new URL(await svc.start());

    await expect(
      svc.complete({ code: "c", state: started.searchParams.get("state") as string }),
    ).rejects.toBeInstanceOf(ProviderError);
    expect(saveConnection).not.toHaveBeenCalled();
  });
});

describe("TikTok token refresh", () => {
  it("posts grant_type=refresh_token to the same token endpoint", async () => {
    let body = "";
    let url = "";
    const svc = service(async (input, init) => {
      url = input.toString();
      body = String(init?.body ?? "");
      return jsonResponse({
        access_token: "access-2",
        refresh_token: "refresh-2",
        expires_in: 86400,
      });
    });

    await svc.refreshAccessToken({ accessToken: "access-token-1", refreshToken: "refresh-1" });

    expect(url).toBe("https://open.tiktokapis.com/v2/oauth/token/");
    const parsed = new URLSearchParams(body);
    expect(parsed.get("grant_type")).toBe("refresh_token");
    expect(parsed.get("refresh_token")).toBe("refresh-1");
    expect(parsed.get("client_key")).toBe("client-key-1");
  });

  it("returns the rotated refresh token so the caller can persist it", async () => {
    const svc = service(async () =>
      jsonResponse({ access_token: "access-2", refresh_token: "refresh-2", expires_in: 86400 }),
    );

    const result = await svc.refreshAccessToken({ accessToken: "access-token-1", refreshToken: "refresh-1" });

    expect(result.accessToken).toBe("access-2");
    expect(result.refreshToken).toBe("refresh-2");
  });

  it("computes a token expiry from expires_in", async () => {
    const svc = service(async () =>
      jsonResponse({ access_token: "access-2", expires_in: 86400 }),
    );

    const result = await svc.refreshAccessToken({ accessToken: "access-token-1", refreshToken: "refresh-1" });

    expect(result.tokenExpiresAt).toBeInstanceOf(Date);
  });

  it("omits the refresh token when the response carries none, so the stored one is preserved", async () => {
    const svc = service(async () => jsonResponse({ access_token: "access-2", expires_in: 86400 }));

    const result = await svc.refreshAccessToken({ accessToken: "access-token-1", refreshToken: "refresh-1" });

    expect(result.refreshToken).toBeUndefined();
  });

  it("rejects a refresh with no refresh token", async () => {
    const refresh = service(async () => jsonResponse({})).refreshAccessToken({
      accessToken: "access-token-1",
      refreshToken: null,
    });

    await expect(refresh).rejects.toThrow(/refresh token/i);
    // toSafeError discards the message and picks its operator-facing text
    // from the category alone, so the category is what actually matters.
    await expect(refresh).rejects.toMatchObject({ category: "authentication" });
    await expect(refresh).rejects.toBeInstanceOf(ProviderError);
  });
});

describe("authorize URL override", () => {
  it("defaults to TikTok's real authorization host", async () => {
    const url = new URL(await service(async () => jsonResponse({})).start());

    expect(url.origin + url.pathname).toBe("https://www.tiktok.com/v2/auth/authorize/");
  });

  it("uses an overridden base and preserves its existing query parameters", async () => {
    const svc = new TikTokOAuthService({
      clientKey: "k",
      clientSecret: "s",
      redirectUri: "https://example.test/cb",
      encryptionKey,
      stateStore: new InMemoryOAuthStateStore(),
      connectionStore: { saveConnection: vi.fn() },
      adapter: { listAccounts: vi.fn().mockResolvedValue([]) },
      fetcher: async () => jsonResponse({}),
      authorizeUrl: "http://localhost:5010/api/providers/tiktok/connect/callback?code=mock-code",
    });

    const url = new URL(await svc.start());

    expect(url.origin + url.pathname).toBe(
      "http://localhost:5010/api/providers/tiktok/connect/callback",
    );
    expect(url.searchParams.get("code")).toBe("mock-code");
    expect((url.searchParams.get("state") ?? "").length).toBeGreaterThan(16);
  });

  it("overrides a state supplied on the base URL with the one it issued", async () => {
    const stateStore = new InMemoryOAuthStateStore();
    const svc = new TikTokOAuthService({
      clientKey: "k",
      clientSecret: "s",
      redirectUri: "https://example.test/cb",
      encryptionKey,
      stateStore,
      connectionStore: { saveConnection: vi.fn() },
      adapter: { listAccounts: vi.fn().mockResolvedValue([]) },
      fetcher: async () => jsonResponse({}),
      authorizeUrl: "http://localhost:5010/api/providers/tiktok/connect/callback?state=planted-state",
    });

    const url = new URL(await svc.start());
    const state = url.searchParams.get("state") ?? "";

    expect(state).not.toBe("planted-state");
    expect(await stateStore.take("planted-state")).toBeUndefined();
    expect(await stateStore.take(state)).toBeDefined();
  });
});
