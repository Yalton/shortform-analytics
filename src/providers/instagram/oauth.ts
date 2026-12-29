import { randomBytes } from "node:crypto";

import { ProviderError, type ProviderErrorCategory } from "../../domain/errors.js";
import { encryptSecret } from "../../security/crypto.js";
import {
  consumeOAuthState,
  type OAuthStateStore,
} from "../../security/oauth-state.js";
import type { ProviderCredentials, RefreshedAccessToken } from "../../services/sync.js";
import type { ProviderAccount } from "../types.js";
import type { InstagramFetcher } from "./api.js";

const AUTHORIZE_URL = "https://www.instagram.com/oauth/authorize";
const TOKEN_URL = "https://api.instagram.com/oauth/access_token";
const GRAPH_BASE = "https://graph.instagram.com";
const LONG_LIVED_URL = `${GRAPH_BASE}/access_token`;
const REFRESH_URL = `${GRAPH_BASE}/refresh_access_token`;

const SCOPES = ["instagram_business_basic", "instagram_business_manage_insights"] as const;

export type InstagramConnectionStore = {
  saveConnection(input: {
    provider: "instagram";
    providerUserId: string;
    accessTokenCiphertext: string;
    refreshTokenCiphertext: string | null;
    tokenExpiresAt: Date | null;
    scopes: string[];
    account: ProviderAccount;
  }): Promise<{ connectionId: string; accountId: string }>;
};

export type InstagramOAuthCredentials = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
};

export type InstagramOAuthServiceOptions = {
  clientId?: string;
  clientSecret?: string;
  redirectUri?: string;
  resolveCredentials?: () => Promise<InstagramOAuthCredentials>;
  encryptionKey: Buffer;
  stateStore: OAuthStateStore;
  connectionStore: InstagramConnectionStore;
  adapter: { listAccounts(accessToken: string): Promise<ProviderAccount[]> };
  fetcher?: InstagramFetcher;
  now?: () => Date;
  /**
   * Overrides the authorization host. Defaults to Instagram's real endpoint.
   * Mock mode points this at this application's own callback so the OAuth
   * round trip can complete locally; `start()` performs no fetch, so swapping
   * the fetcher alone cannot redirect it.
   */
  authorizeUrl?: string | undefined;
};

type InstagramErrorEnvelope = {
  message?: string;
  type?: string;
  code?: number;
  error_subcode?: number;
  is_transient?: boolean;
  fbtrace_id?: string;
};

type InstagramShortLivedTokenResponse = {
  access_token?: string;
  user_id?: string | number;
  permissions?: string;
  error?: InstagramErrorEnvelope;
  // The token endpoint can also fail through a differently-shaped envelope
  // (`error_type` / `error_message`), documented for the OAuth endpoint
  // specifically rather than the general Graph error envelope.
  error_type?: string;
  error_message?: string;
};

type InstagramGraphTokenResponse = {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
  error?: InstagramErrorEnvelope;
};

function isAuthEnvelopeError(error: InstagramErrorEnvelope): boolean {
  return error.code === 190 || error.error_subcode === 460 || error.error_subcode === 463;
}

/**
 * The access token and client secret travel as query parameters on the
 * long-lived exchange and refresh requests (Instagram's own convention), so
 * error messages must never echo the request URL or any part of it -- only
 * the numeric code and subcode, mirroring InstagramApiClient's own
 * toProviderError in ./api.ts.
 */
function toProviderError(error: InstagramErrorEnvelope): ProviderError {
  const category: ProviderErrorCategory = isAuthEnvelopeError(error) ? "authentication" : "temporary";
  const transience = error.is_transient === true ? ", transient" : "";
  return new ProviderError(
    category,
    `Instagram API error (code ${error.code ?? "unknown"}, subcode ${error.error_subcode ?? "none"}${transience})`,
  );
}

export class InstagramOAuthService {
  private readonly fetcher: InstagramFetcher;
  private readonly now: () => Date;
  private readonly authorizeUrl: string;

  constructor(private readonly options: InstagramOAuthServiceOptions) {
    this.fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
    this.now = options.now ?? (() => new Date());
    this.authorizeUrl = options.authorizeUrl ?? AUTHORIZE_URL;
  }

  private async getCredentials(): Promise<InstagramOAuthCredentials> {
    if (this.options.resolveCredentials) return this.options.resolveCredentials();
    return {
      clientId: this.options.clientId ?? "",
      clientSecret: this.options.clientSecret ?? "",
      redirectUri: this.options.redirectUri ?? "",
    };
  }

  async start(): Promise<string> {
    const credentials = await this.getCredentials();
    const state = randomBytes(32).toString("base64url");
    // Instagram's documented flow carries no PKCE material, so — like
    // TikTok's web flow — an encrypted empty string stands in for the
    // NOT NULL `code_verifier_ciphertext` column.
    await this.options.stateStore.save({
      state,
      codeVerifier: "",
      provider: "instagram",
      expiresAt: new Date(this.now().getTime() + 10 * 60 * 1000),
    });

    const url = new URL(this.authorizeUrl);
    const params: Record<string, string> = {
      client_id: credentials.clientId,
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
    if (state.provider !== "instagram") {
      throw new ProviderError("malformed_response", "OAuth provider mismatch");
    }

    // 1. code -> short-lived token (1 hour).
    const short = await this.exchangeCode(input.code);

    // 2. short-lived -> long-lived token (60 days). A stored 1-hour token
    //    would expire before the first scheduled sync (the worker runs every
    //    six hours), so this exchange is not optional and must complete
    //    before anything is persisted.
    const long = await this.exchangeForLongLivedToken(short.access_token);

    const accounts = await this.options.adapter.listAccounts(long.access_token);
    let account = accounts[0];
    if (!account) {
      if (!short.user_id) {
        throw new ProviderError(
          "malformed_response",
          "Instagram token exchange did not include an account identifier",
        );
      }
      account = fallbackAccount(String(short.user_id));
    }

    const saved = await this.options.connectionStore.saveConnection({
      provider: "instagram",
      providerUserId: account.providerUserId,
      accessTokenCiphertext: encryptSecret(long.access_token, this.options.encryptionKey),
      // Instagram issues no refresh token at any point in this flow.
      refreshTokenCiphertext: null,
      tokenExpiresAt: long.expires_in !== undefined
        ? new Date(this.now().getTime() + long.expires_in * 1000)
        : null,
      // The granted set, not the requested one: the short-lived token
      // response's `permissions` field carries what the user actually agreed
      // to at the consent screen, which can be a strict subset of `SCOPES`
      // (e.g. a creator declining insights access). Recording the requested
      // set instead would have the connection row assert a permission that
      // was never granted. The requested set stands in only when the field
      // is absent from the response entirely; a present-but-empty
      // `permissions` is stored as the empty grant it reports.
      scopes: parseGrantedScopes(short.permissions),
      account,
    });
    return { ...saved, account };
  }

  async refreshAccessToken(credentials: ProviderCredentials): Promise<RefreshedAccessToken> {
    // Instagram issues no refresh token. Refresh presents the long-lived
    // access token itself, which must be at least 24 hours old and not yet
    // expired. `credentials.refreshToken` is intentionally never read here --
    // this is the whole reason the seam was widened to pass the full
    // ProviderCredentials rather than a bare refresh token.
    const refreshed = await this.getJson(REFRESH_URL, {
      grant_type: "ig_refresh_token",
      access_token: credentials.accessToken,
    });

    return {
      accessToken: this.requireAccessToken(refreshed),
      refreshToken: null,
      tokenExpiresAt: refreshed.expires_in !== undefined
        ? new Date(this.now().getTime() + refreshed.expires_in * 1000)
        : null,
    };
  }

  private async exchangeCode(
    code: string,
  ): Promise<InstagramShortLivedTokenResponse & { access_token: string }> {
    const credentials = await this.getCredentials();
    const body = new URLSearchParams({
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      grant_type: "authorization_code",
      redirect_uri: credentials.redirectUri,
      // No `code_verifier`: Instagram's documented flow carries no PKCE
      // material. The single-use `state` is this flow's CSRF defence.
      code,
    });

    let response: Response;
    try {
      response = await this.fetcher(TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
    } catch {
      throw new ProviderError("temporary", "Instagram token exchange failed");
    }

    const payload = await this.parseJsonResponse<InstagramShortLivedTokenResponse>(response);
    if (payload.error) throw toProviderError(payload.error);
    if (!response.ok || payload.error_type) {
      throw new ProviderError("authentication", "Instagram token exchange was rejected", response.status);
    }
    if (!payload.access_token) {
      throw new ProviderError("malformed_response", "Instagram returned no access token");
    }
    return { ...payload, access_token: payload.access_token };
  }

  private async exchangeForLongLivedToken(
    shortLivedAccessToken: string,
  ): Promise<InstagramGraphTokenResponse & { access_token: string }> {
    const credentials = await this.getCredentials();
    const payload = await this.getJson(LONG_LIVED_URL, {
      grant_type: "ig_exchange_token",
      client_secret: credentials.clientSecret,
      access_token: shortLivedAccessToken,
    });
    return { ...payload, access_token: this.requireAccessToken(payload) };
  }

  private requireAccessToken(payload: InstagramGraphTokenResponse): string {
    if (!payload.access_token) {
      throw new ProviderError("malformed_response", "Instagram returned no access token");
    }
    return payload.access_token;
  }

  /**
   * Shared GET helper for the two Graph token endpoints (long-lived exchange
   * and refresh). Both carry the client secret or access token as a query
   * parameter, so on failure only the numeric envelope code/subcode are ever
   * surfaced -- never the request URL, mirroring InstagramApiClient.
   */
  private async getJson(
    url: string,
    params: Record<string, string>,
  ): Promise<InstagramGraphTokenResponse> {
    const target = new URL(url);
    for (const [key, value] of Object.entries(params)) target.searchParams.set(key, value);

    let response: Response;
    try {
      response = await this.fetcher(target, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
    } catch {
      throw new ProviderError("temporary", "Instagram token request failed");
    }

    const payload = await this.parseJsonResponse<InstagramGraphTokenResponse>(response);
    if (payload.error) throw toProviderError(payload.error);
    if (!response.ok) {
      throw new ProviderError("authentication", "Instagram token request was rejected", response.status);
    }
    return payload;
  }

  private async parseJsonResponse<T>(response: Response): Promise<T> {
    try {
      return (await response.json()) as T;
    } catch {
      throw new ProviderError("malformed_response", "Instagram returned invalid token data");
    }
  }
}

/**
 * Absent and empty are different answers. A missing `permissions` field means
 * the response reported no grant at all, and the requested set is the only
 * record available. `permissions: ""` reports a grant -- an empty one -- and
 * that is the truth to store: substituting the requested set there would have
 * the connection row claim permissions the user never gave.
 */
function parseGrantedScopes(permissions: string | undefined): string[] {
  if (permissions === undefined) return SCOPES.slice();
  return permissions.split(",").filter(Boolean);
}

function fallbackAccount(userId: string): ProviderAccount {
  return {
    provider: "instagram",
    externalId: userId,
    providerUserId: userId,
    displayName: userId,
    handle: null,
    profileUrl: "https://www.instagram.com/",
    avatarUrl: null,
    accountType: "instagram_business_account",
    followerCount: null,
    uploadsPlaylistId: "",
    nativeMetadata: {},
  };
}
