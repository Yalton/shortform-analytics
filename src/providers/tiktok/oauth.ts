import { randomBytes } from "node:crypto";

import { classifyProviderStatus, ProviderError } from "../../domain/errors.js";
import { encryptSecret } from "../../security/crypto.js";
import {
  consumeOAuthState,
  type OAuthStateStore,
} from "../../security/oauth-state.js";
import type { ProviderCredentials } from "../../services/sync.js";
import type { ProviderAccount } from "../types.js";
import { classifyTikTokErrorCode } from "./api.js";

const AUTHORIZE_URL = "https://www.tiktok.com/v2/auth/authorize/";
const TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";
const DEFAULT_MAX_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 250;
const SCOPES = ["user.info.basic", "user.info.stats", "video.list"] as const;

export type TikTokConnectionStore = {
  saveConnection(input: {
    provider: "tiktok";
    providerUserId: string;
    accessTokenCiphertext: string;
    refreshTokenCiphertext: string | null;
    tokenExpiresAt: Date | null;
    scopes: string[];
    account: ProviderAccount;
  }): Promise<{ connectionId: string; accountId: string }>;
};

export type TikTokOAuthCredentials = {
  clientKey: string;
  clientSecret: string;
  redirectUri: string;
};

export type TikTokOAuthServiceOptions = {
  clientKey?: string;
  clientSecret?: string;
  redirectUri?: string;
  resolveCredentials?: () => Promise<TikTokOAuthCredentials>;
  encryptionKey: Buffer;
  stateStore: OAuthStateStore;
  connectionStore: TikTokConnectionStore;
  adapter: { listAccounts(accessToken: string): Promise<ProviderAccount[]> };
  fetcher?: (
    input: string | URL,
    init?: RequestInit,
  ) => Promise<Response>;
  sleep?: (milliseconds: number) => Promise<void>;
  maxAttempts?: number;
  now?: () => Date;
  /**
   * Overrides the authorization host. Defaults to TikTok's real endpoint.
   * Mock mode points this at this application's own callback so the OAuth
   * round trip can complete locally; `start()` performs no fetch, so swapping
   * the fetcher alone cannot redirect it.
   */
  authorizeUrl?: string | undefined;
};

type TikTokTokenErrorEnvelope = { code?: string; message?: string; log_id?: string };

type TikTokTokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  open_id?: string;
  scope?: string;
  token_type?: string;
  error?: TikTokTokenErrorEnvelope;
};

export type TikTokTokenRefreshResult = {
  accessToken: string;
  refreshToken?: string | null;
  tokenExpiresAt: Date | null;
};

export class TikTokOAuthService {
  private readonly fetcher: NonNullable<TikTokOAuthServiceOptions["fetcher"]>;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly maxAttempts: number;
  private readonly now: () => Date;
  private readonly authorizeUrl: string;

  constructor(private readonly options: TikTokOAuthServiceOptions) {
    this.fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
    this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
    this.now = options.now ?? (() => new Date());
    this.authorizeUrl = options.authorizeUrl ?? AUTHORIZE_URL;
  }

  private async getCredentials(): Promise<TikTokOAuthCredentials> {
    if (this.options.resolveCredentials) return this.options.resolveCredentials();
    return {
      clientKey: this.options.clientKey ?? "",
      clientSecret: this.options.clientSecret ?? "",
      redirectUri: this.options.redirectUri ?? "",
    };
  }

  async start(): Promise<string> {
    const credentials = await this.getCredentials();
    const state = randomBytes(32).toString("base64url");
    // TikTok's web OAuth flow documents `code_verifier` as mobile and
    // desktop only, so no PKCE material is generated here. The
    // `oauth_states.code_verifier_ciphertext` column is NOT NULL, so an
    // encrypted empty string is stored rather than a placeholder verifier.
    await this.options.stateStore.save({
      state,
      codeVerifier: "",
      provider: "tiktok",
      expiresAt: new Date(this.now().getTime() + 10 * 60 * 1000),
    });

    const url = new URL(this.authorizeUrl);
    const params: Record<string, string> = {
      client_key: credentials.clientKey,
      redirect_uri: credentials.redirectUri,
      response_type: "code",
      scope: SCOPES.join(","),
      state,
    };
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url.toString();
  }

  async complete(input: {
    code: string;
    state: string;
  }): Promise<{ connectionId: string; accountId: string; account: ProviderAccount }> {
    const state = await consumeOAuthState(this.options.stateStore, input.state, this.now());
    if (state.provider !== "tiktok") {
      throw new ProviderError("malformed_response", "OAuth provider mismatch");
    }
    const tokenResponse = await this.exchangeCode(input.code);
    const accounts = await this.options.adapter.listAccounts(tokenResponse.access_token);
    // TikTok's token response carries `open_id` directly, unlike Google's,
    // which carries no identifying information at all. If the adapter's
    // profile lookup comes back empty, fall back to a minimal account keyed
    // on that id rather than failing the connection outright. This account
    // stays thin (display name equal to the raw id, no avatar) permanently:
    // TikTokAdapter.syncAccount persists whatever account it is given
    // back as-is and never re-derives these fields, so there is no later
    // sync that backfills the profile. But if `open_id` is ALSO absent,
    // there is no identity at all to key a connection on; persisting an
    // account with an empty external id would be worse than failing loudly,
    // since a later sync would run against it as though it were real.
    let account = accounts[0];
    if (!account) {
      if (!tokenResponse.open_id) {
        throw new ProviderError(
          "malformed_response",
          "TikTok token exchange did not include an account identifier",
        );
      }
      account = fallbackAccount(tokenResponse.open_id);
    }

    const saved = await this.options.connectionStore.saveConnection({
      provider: "tiktok",
      providerUserId: account.providerUserId,
      accessTokenCiphertext: encryptSecret(tokenResponse.access_token, this.options.encryptionKey),
      refreshTokenCiphertext: tokenResponse.refresh_token
        ? encryptSecret(tokenResponse.refresh_token, this.options.encryptionKey)
        : null,
      // `!== undefined` rather than a truthy check (as YouTube's service
      // uses) so an `expires_in: 0` from TikTok would still compute an
      // already-expired date instead of silently falling through to `null`.
      // Deliberate, not an inconsistency to reconcile with YouTube's.
      tokenExpiresAt: tokenResponse.expires_in !== undefined
        ? new Date(this.now().getTime() + tokenResponse.expires_in * 1000)
        : null,
      scopes: (tokenResponse.scope ?? SCOPES.join(",")).split(",").filter(Boolean),
      account,
    });
    return { ...saved, account };
  }

  async refreshAccessToken(credentials: ProviderCredentials): Promise<TikTokTokenRefreshResult> {
    if (credentials.refreshToken === null) {
      throw new ProviderError(
        "authentication",
        "The tiktok connection has no refresh token",
      );
    }
    const credentialsConfig = await this.getCredentials();
    const body = new URLSearchParams({
      client_key: credentialsConfig.clientKey,
      client_secret: credentialsConfig.clientSecret,
      refresh_token: credentials.refreshToken,
      grant_type: "refresh_token",
    });
    let response: Response;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      try {
        response = await this.fetcher(TOKEN_URL, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: body.toString(),
        });
      } catch {
        if (attempt < this.maxAttempts) {
          await this.sleep(RETRY_BASE_DELAY_MS * 2 ** (attempt - 1));
          continue;
        }
        throw new ProviderError("temporary", "TikTok token refresh failed");
      }
      if (response.ok) break;

      const category =
        response.status === 400 || response.status === 401
          ? "authentication"
          : classifyProviderStatus(response.status);
      if ((category === "rate_limit" || category === "temporary") && attempt < this.maxAttempts) {
        await this.sleep(RETRY_BASE_DELAY_MS * 2 ** (attempt - 1));
        continue;
      }
      throw new ProviderError(category, "TikTok token refresh was rejected", response.status);
    }
    if (!response!) throw new ProviderError("temporary", "TikTok token refresh failed");

    const payload = await this.parseTokenResponse(response);
    if (!payload.access_token) {
      throw new ProviderError("malformed_response", "TikTok returned no refreshed access token");
    }

    const result: TikTokTokenRefreshResult = {
      accessToken: payload.access_token,
      tokenExpiresAt: payload.expires_in !== undefined
        ? new Date(this.now().getTime() + payload.expires_in * 1000)
        : null,
    };
    // Set only when the response actually carries a refresh token, via
    // conditional spread, so an absent field yields `undefined` — never
    // `null`. The sync service treats `undefined` as "keep the stored
    // refresh token" and `null` as "clear it"; TikTok omitting a rotated
    // refresh token must never be read as TikTok revoking the old one.
    if (payload.refresh_token !== undefined) result.refreshToken = payload.refresh_token;
    return result;
  }

  private async exchangeCode(
    code: string,
  ): Promise<TikTokTokenResponse & { access_token: string }> {
    const credentials = await this.getCredentials();
    const body = new URLSearchParams({
      client_key: credentials.clientKey,
      client_secret: credentials.clientSecret,
      code,
      // No `code_verifier`: TikTok documents PKCE as mobile and desktop
      // only. The single-use `state` is this flow's CSRF defence.
      grant_type: "authorization_code",
      redirect_uri: credentials.redirectUri,
    });
    let response: Response;
    try {
      response = await this.fetcher(TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
    } catch {
      throw new ProviderError("temporary", "TikTok token exchange failed");
    }
    if (!response.ok) {
      throw new ProviderError("authentication", "TikTok token exchange was rejected", response.status);
    }
    const payload = await this.parseTokenResponse(response);
    if (!payload.access_token) {
      throw new ProviderError("malformed_response", "TikTok returned no access token");
    }
    return { ...payload, access_token: payload.access_token };
  }

  /**
   * TikTok's v2 token endpoint uses the same `{ ..., error: { code, message,
   * log_id } }` envelope as the rest of the v2 Open API, even on an HTTP 200
   * response. Reuses the API client's classifier so the two call sites don't
   * drift on what counts as authorization vs. rate-limit vs. temporary.
   */
  private async parseTokenResponse(response: Response): Promise<TikTokTokenResponse> {
    let payload: TikTokTokenResponse;
    try {
      payload = (await response.json()) as TikTokTokenResponse;
    } catch {
      throw new ProviderError("malformed_response", "TikTok returned invalid token data");
    }
    const code = payload.error?.code;
    if (code !== undefined && code !== "ok") {
      throw new ProviderError(classifyTikTokErrorCode(code), "TikTok token request was not successful");
    }
    return payload;
  }
}

function fallbackAccount(openId: string): ProviderAccount {
  return {
    provider: "tiktok",
    externalId: openId,
    providerUserId: openId,
    displayName: openId,
    handle: null,
    profileUrl: `https://www.tiktok.com/@${openId}`,
    avatarUrl: null,
    accountType: "tiktok_account",
    followerCount: null,
    uploadsPlaylistId: "",
    nativeMetadata: {},
  };
}
