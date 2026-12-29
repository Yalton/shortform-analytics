import { describe, expect, it, vi } from "vitest";

import { ProviderError } from "../../src/domain/errors.js";
import { InMemoryOAuthStateStore } from "../../src/security/oauth-state.js";
import { YouTubeOAuthService } from "../../src/providers/youtube/oauth.js";

const encryptionKey = Buffer.alloc(32, 7);

function service(fetcher: (input: string | URL, init?: RequestInit) => Promise<Response>) {
  return new YouTubeOAuthService({
    clientId: "client-id-1",
    clientSecret: "client-secret-1",
    redirectUri: "https://example.test/api/providers/youtube/connect/callback",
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

describe("YouTube token refresh", () => {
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
