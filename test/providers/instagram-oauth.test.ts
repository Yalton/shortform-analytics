import { describe, expect, it, vi } from "vitest";

import { ProviderError } from "../../src/domain/errors.js";
import { decryptSecret } from "../../src/security/crypto.js";
import { InMemoryOAuthStateStore } from "../../src/security/oauth-state.js";
import { InstagramOAuthService } from "../../src/providers/instagram/oauth.js";

const encryptionKey = Buffer.alloc(32, 7);
const account = {
  provider: "instagram" as const,
  externalId: "ig-user-1",
  providerUserId: "ig-user-1",
  displayName: "Creator",
  handle: "creator",
  profileUrl: "https://www.instagram.com/creator",
  avatarUrl: null,
  accountType: "instagram_business_account",
  followerCount: 10,
  uploadsPlaylistId: "",
  nativeMetadata: {},
};

function service(
  fetcher: (input: string | URL, init?: RequestInit) => Promise<Response>,
  overrides: Partial<ConstructorParameters<typeof InstagramOAuthService>[0]> = {},
) {
  return new InstagramOAuthService({
    clientId: "client-id-1",
    clientSecret: "client-secret-1",
    redirectUri: "https://example.test/api/providers/instagram/connect/callback",
    encryptionKey,
    stateStore: new InMemoryOAuthStateStore(),
    connectionStore: { saveConnection: vi.fn().mockResolvedValue({ connectionId: "c", accountId: "a" }) },
    adapter: { listAccounts: vi.fn().mockResolvedValue([]) },
    fetcher,
    ...overrides,
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A fetcher completing the two-step exchange with the given permissions grant. */
function twoStepFetcher(permissions?: string) {
  return async (input: string | URL): Promise<Response> => {
    const url = new URL(input.toString());
    if (url.hostname === "api.instagram.com") {
      return jsonResponse({
        access_token: "short-token",
        user_id: "ig-user-1",
        token_type: "bearer",
        expires_in: 3600,
        ...(permissions === undefined ? {} : { permissions }),
      });
    }
    return jsonResponse({
      access_token: "long-token",
      token_type: "bearer",
      expires_in: 5184000,
    });
  };
}

describe("Instagram authorization URL", () => {
  it("points at the Instagram authorization host", async () => {
    const url = new URL(await service(async () => jsonResponse({})).start());
    expect(url.origin + url.pathname).toBe("https://www.instagram.com/oauth/authorize");
  });

  it("sends client_id and comma-delimited business scopes", async () => {
    const url = new URL(await service(async () => jsonResponse({})).start());
    expect(url.searchParams.get("client_id")).toBe("client-id-1");
    const scope = url.searchParams.get("scope") ?? "";
    expect(scope).toBe("instagram_business_basic,instagram_business_manage_insights");
    expect(scope).not.toContain(" ");
  });

  it("sends no PKCE parameters", async () => {
    const url = new URL(await service(async () => jsonResponse({})).start());
    expect(url.searchParams.get("code_challenge")).toBeNull();
    expect(url.searchParams.get("code_challenge_method")).toBeNull();
  });

  it("sends response_type=code and the configured redirect uri", async () => {
    const url = new URL(await service(async () => jsonResponse({})).start());
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://example.test/api/providers/instagram/connect/callback",
    );
  });

  it("sends a state parameter", async () => {
    const url = new URL(await service(async () => jsonResponse({})).start());
    expect((url.searchParams.get("state") ?? "").length).toBeGreaterThan(16);
  });

  it("overrides a state supplied on an authorizeUrl base with the one it issued", async () => {
    const stateStore = new InMemoryOAuthStateStore();
    const svc = new InstagramOAuthService({
      clientId: "client-id-1",
      clientSecret: "client-secret-1",
      redirectUri: "https://example.test/api/providers/instagram/connect/callback",
      encryptionKey,
      stateStore,
      connectionStore: { saveConnection: vi.fn() },
      adapter: { listAccounts: vi.fn().mockResolvedValue([]) },
      fetcher: async () => jsonResponse({}),
      authorizeUrl:
        "http://localhost:5010/api/providers/instagram/connect/callback?state=planted-state&code=mock-code",
    });

    const url = new URL(await svc.start());
    const state = url.searchParams.get("state") ?? "";

    expect(state).not.toBe("planted-state");
    expect(url.searchParams.get("code")).toBe("mock-code");
    expect(await stateStore.take("planted-state")).toBeUndefined();
    expect(await stateStore.take(state)).toBeDefined();
  });
});

describe("Instagram token exchange", () => {
  it("upgrades the short-lived token to a long-lived one before persisting", async () => {
    const calls: Array<{ method: string; url: URL }> = [];
    const svc = service(async (input, init) => {
      const url = new URL(input.toString());
      const method = init?.method ?? "GET";
      calls.push({ method, url });
      if (calls.length === 1) {
        return jsonResponse({
          access_token: "short-token",
          user_id: "ig-user-1",
          token_type: "bearer",
          expires_in: 3600,
        });
      }
      return jsonResponse({
        access_token: "long-token",
        token_type: "bearer",
        expires_in: 5184000,
      });
    });

    const started = new URL(await svc.start());
    await svc.complete({ code: "auth-code", state: started.searchParams.get("state") as string });

    expect(calls).toHaveLength(2);
    const shortLivedCall = calls[0]!;
    const longLivedCall = calls[1]!;
    expect(shortLivedCall.method).toBe("POST");
    expect(shortLivedCall.url.origin + shortLivedCall.url.pathname).toBe(
      "https://api.instagram.com/oauth/access_token",
    );
    expect(longLivedCall.url.origin + longLivedCall.url.pathname).toBe(
      "https://graph.instagram.com/access_token",
    );
    expect(longLivedCall.url.searchParams.get("grant_type")).toBe("ig_exchange_token");
  });

  it("persists the long-lived token, never the short-lived one", async () => {
    const saveConnection = vi.fn().mockResolvedValue({ connectionId: "c", accountId: "a" });
    const svc = new InstagramOAuthService({
      clientId: "client-id-1",
      clientSecret: "client-secret-1",
      redirectUri: "https://example.test/cb",
      encryptionKey,
      stateStore: new InMemoryOAuthStateStore(),
      connectionStore: { saveConnection },
      adapter: { listAccounts: vi.fn().mockResolvedValue([account]) },
      fetcher: twoStepFetcher(),
    });
    const started = new URL(await svc.start());

    await svc.complete({ code: "auth-code", state: started.searchParams.get("state") as string });

    const saved = saveConnection.mock.calls[0]?.[0] as Record<string, unknown>;
    // Decrypt and compare, rather than merely checking the ciphertext's
    // shape: AES-256-GCM ciphertext never contains its own plaintext, so a
    // "does not contain the plaintext" check on the ciphertext passes
    // identically whether the short-lived or long-lived token was encrypted.
    // Only decrypting and comparing the actual value proves which token was
    // persisted.
    expect(decryptSecret(String(saved.accessTokenCiphertext), encryptionKey)).toBe("long-token");
    expect(String(saved.accessTokenCiphertext).startsWith("v1:")).toBe(true);
  });

  it("computes tokenExpiresAt from the long-lived token's expires_in, not the short-lived one", async () => {
    const fixedNow = new Date("2026-01-01T00:00:00.000Z");
    const saveConnection = vi.fn().mockResolvedValue({ connectionId: "c", accountId: "a" });
    const svc = new InstagramOAuthService({
      clientId: "client-id-1",
      clientSecret: "client-secret-1",
      redirectUri: "https://example.test/cb",
      encryptionKey,
      stateStore: new InMemoryOAuthStateStore(),
      connectionStore: { saveConnection },
      adapter: { listAccounts: vi.fn().mockResolvedValue([account]) },
      now: () => fixedNow,
      // The short-lived response's expires_in (3600) and the long-lived
      // response's (5184000) deliberately differ, so a stored expiry
      // computed from the wrong one is numerically distinguishable.
      fetcher: twoStepFetcher(),
    });
    const started = new URL(await svc.start());

    await svc.complete({ code: "auth-code", state: started.searchParams.get("state") as string });

    const saved = saveConnection.mock.calls[0]?.[0] as { tokenExpiresAt: Date };
    expect(saved.tokenExpiresAt.getTime()).toBe(fixedNow.getTime() + 5184000 * 1000);
  });

  it("stores no refresh token, because Instagram issues none", async () => {
    const saveConnection = vi.fn().mockResolvedValue({ connectionId: "c", accountId: "a" });
    const svc = new InstagramOAuthService({
      clientId: "client-id-1",
      clientSecret: "client-secret-1",
      redirectUri: "https://example.test/cb",
      encryptionKey,
      stateStore: new InMemoryOAuthStateStore(),
      connectionStore: { saveConnection },
      adapter: { listAccounts: vi.fn().mockResolvedValue([account]) },
      fetcher: twoStepFetcher(),
    });
    const started = new URL(await svc.start());

    await svc.complete({ code: "auth-code", state: started.searchParams.get("state") as string });

    expect(saveConnection).toHaveBeenCalledWith(
      expect.objectContaining({ refreshTokenCiphertext: null }),
    );
  });

  it("passes the long-lived token to listAccounts, not the short-lived one", async () => {
    const listAccounts = vi.fn().mockResolvedValue([account]);
    const svc = new InstagramOAuthService({
      clientId: "client-id-1",
      clientSecret: "client-secret-1",
      redirectUri: "https://example.test/cb",
      encryptionKey,
      stateStore: new InMemoryOAuthStateStore(),
      connectionStore: { saveConnection: vi.fn().mockResolvedValue({ connectionId: "c", accountId: "a" }) },
      adapter: { listAccounts },
      fetcher: twoStepFetcher(),
    });
    const started = new URL(await svc.start());

    await svc.complete({ code: "auth-code", state: started.searchParams.get("state") as string });

    expect(listAccounts).toHaveBeenCalledWith("long-token");
  });

  it("stores the granted scopes from permissions, not merely the requested set", async () => {
    const saveConnection = vi.fn().mockResolvedValue({ connectionId: "c", accountId: "a" });
    const svc = new InstagramOAuthService({
      clientId: "client-id-1",
      clientSecret: "client-secret-1",
      redirectUri: "https://example.test/cb",
      encryptionKey,
      stateStore: new InMemoryOAuthStateStore(),
      connectionStore: { saveConnection },
      adapter: { listAccounts: vi.fn().mockResolvedValue([account]) },
      // The user declined instagram_business_manage_insights at the consent
      // screen, so the response's `permissions` carries fewer scopes than
      // were requested.
      fetcher: twoStepFetcher("instagram_business_basic"),
    });
    const started = new URL(await svc.start());

    await svc.complete({ code: "auth-code", state: started.searchParams.get("state") as string });

    expect(saveConnection).toHaveBeenCalledWith(
      expect.objectContaining({ scopes: ["instagram_business_basic"] }),
    );
  });

  it("falls back to the requested scopes when permissions is absent from the response", async () => {
    const saveConnection = vi.fn().mockResolvedValue({ connectionId: "c", accountId: "a" });
    const svc = new InstagramOAuthService({
      clientId: "client-id-1",
      clientSecret: "client-secret-1",
      redirectUri: "https://example.test/cb",
      encryptionKey,
      stateStore: new InMemoryOAuthStateStore(),
      connectionStore: { saveConnection },
      adapter: { listAccounts: vi.fn().mockResolvedValue([account]) },
      fetcher: twoStepFetcher(),
    });
    const started = new URL(await svc.start());

    await svc.complete({ code: "auth-code", state: started.searchParams.get("state") as string });

    expect(saveConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        scopes: ["instagram_business_basic", "instagram_business_manage_insights"],
      }),
    );
  });

  // An empty `permissions` is a report, not a silence: the response said the
  // grant is empty. Substituting the requested set there would have the
  // connection row claim two permissions the user never granted.
  it("stores an empty granted set when permissions is present but empty", async () => {
    const saveConnection = vi.fn().mockResolvedValue({ connectionId: "c", accountId: "a" });
    const svc = new InstagramOAuthService({
      clientId: "client-id-1",
      clientSecret: "client-secret-1",
      redirectUri: "https://example.test/cb",
      encryptionKey,
      stateStore: new InMemoryOAuthStateStore(),
      connectionStore: { saveConnection },
      adapter: { listAccounts: vi.fn().mockResolvedValue([account]) },
      fetcher: twoStepFetcher(""),
    });
    const started = new URL(await svc.start());

    await svc.complete({ code: "auth-code", state: started.searchParams.get("state") as string });

    expect(saveConnection).toHaveBeenCalledWith(expect.objectContaining({ scopes: [] }));
  });

  it("ignores empty entries in a permissions list without falling back", async () => {
    const saveConnection = vi.fn().mockResolvedValue({ connectionId: "c", accountId: "a" });
    const svc = new InstagramOAuthService({
      clientId: "client-id-1",
      clientSecret: "client-secret-1",
      redirectUri: "https://example.test/cb",
      encryptionKey,
      stateStore: new InMemoryOAuthStateStore(),
      connectionStore: { saveConnection },
      adapter: { listAccounts: vi.fn().mockResolvedValue([account]) },
      fetcher: twoStepFetcher("instagram_business_basic,"),
    });
    const started = new URL(await svc.start());

    await svc.complete({ code: "auth-code", state: started.searchParams.get("state") as string });

    expect(saveConnection).toHaveBeenCalledWith(
      expect.objectContaining({ scopes: ["instagram_business_basic"] }),
    );
  });

  it("consumes the state single-use", async () => {
    const svc = service(twoStepFetcher());
    const started = new URL(await svc.start());
    const state = started.searchParams.get("state") as string;

    await svc.complete({ code: "auth-code", state });

    await expect(svc.complete({ code: "auth-code", state })).rejects.toBeTruthy();
  });
});

describe("Instagram token exchange failures", () => {
  it("rejects an error envelope arriving on a 200 from the token endpoint", async () => {
    const svc = service(async () =>
      jsonResponse({ error: { message: "bad code", code: 190, error_subcode: 460 } }, 200),
    );
    const started = new URL(await svc.start());

    await expect(
      svc.complete({ code: "auth-code", state: started.searchParams.get("state") as string }),
    ).rejects.toBeInstanceOf(ProviderError);
  });

  it("rejects a token endpoint response with no access_token", async () => {
    const svc = service(async () => jsonResponse({ user_id: "ig-user-1" }, 200));
    const started = new URL(await svc.start());

    await expect(
      svc.complete({ code: "auth-code", state: started.searchParams.get("state") as string }),
    ).rejects.toBeInstanceOf(ProviderError);
  });

  it("rejects a non-2xx status from the token endpoint", async () => {
    const svc = service(async () => jsonResponse({}, 500));
    const started = new URL(await svc.start());

    await expect(
      svc.complete({ code: "auth-code", state: started.searchParams.get("state") as string }),
    ).rejects.toBeInstanceOf(ProviderError);
  });
});

describe("Instagram refresh", () => {
  it("refreshes by presenting the access token", async () => {
    const seen: URL[] = [];
    const svc = service(async (input) => {
      seen.push(new URL(input.toString()));
      return jsonResponse({ access_token: "refreshed-token", token_type: "bearer", expires_in: 5184000 });
    });

    const result = await svc.refreshAccessToken({ accessToken: "long-token", refreshToken: null });

    const seenUrl = seen[0]!;
    expect(seenUrl.origin + seenUrl.pathname).toBe("https://graph.instagram.com/refresh_access_token");
    expect(seenUrl.searchParams.get("grant_type")).toBe("ig_refresh_token");
    expect(seenUrl.searchParams.get("access_token")).toBe("long-token");
    expect(result.accessToken).toBe("refreshed-token");
    expect(result.refreshToken).toBeNull();
    expect(result.tokenExpiresAt).toBeInstanceOf(Date);
  });

  it("computes tokenExpiresAt from the refreshed response's expires_in", async () => {
    const fixedNow = new Date("2026-01-01T00:00:00.000Z");
    const svc = service(
      async () =>
        jsonResponse({ access_token: "refreshed-token", token_type: "bearer", expires_in: 5184000 }),
      { now: () => fixedNow },
    );

    const result = await svc.refreshAccessToken({ accessToken: "long-token", refreshToken: null });

    expect(result.tokenExpiresAt?.getTime()).toBe(fixedNow.getTime() + 5184000 * 1000);
  });

  it("does not require a refresh token", async () => {
    const svc = service(async () =>
      jsonResponse({ access_token: "refreshed-token", token_type: "bearer", expires_in: 5184000 }),
    );

    await expect(
      svc.refreshAccessToken({ accessToken: "long-token", refreshToken: null }),
    ).resolves.toMatchObject({ accessToken: "refreshed-token" });
  });
});

describe("Instagram refresh failures", () => {
  it("rejects an error envelope arriving on a 200 from the refresh endpoint", async () => {
    const svc = service(async () =>
      jsonResponse({ error: { message: "bad token", code: 190, error_subcode: 460 } }, 200),
    );

    await expect(
      svc.refreshAccessToken({ accessToken: "long-token", refreshToken: null }),
    ).rejects.toBeInstanceOf(ProviderError);
  });

  it("rejects a refresh endpoint response with no access_token", async () => {
    const svc = service(async () => jsonResponse({ token_type: "bearer" }, 200));

    await expect(
      svc.refreshAccessToken({ accessToken: "long-token", refreshToken: null }),
    ).rejects.toBeInstanceOf(ProviderError);
  });

  it("rejects a non-2xx status from the refresh endpoint", async () => {
    const svc = service(async () => jsonResponse({}, 500));

    await expect(
      svc.refreshAccessToken({ accessToken: "long-token", refreshToken: null }),
    ).rejects.toBeInstanceOf(ProviderError);
  });
});
