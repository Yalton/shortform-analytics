import { randomBytes, createHash } from "node:crypto";

import { classifyProviderStatus, ProviderError } from "../../domain/errors.js";
import { encryptSecret } from "../../security/crypto.js";
import {
  consumeOAuthState,
  type OAuthStateStore,
} from "../../security/oauth-state.js";
import type { ProviderCredentials } from "../../services/sync.js";
import type { ProviderAccount } from "../types.js";

const AUTHORIZATION_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const DEFAULT_MAX_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 250;
const SCOPES = [
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
];

export type YouTubeConnectionStore = {
  saveConnection(input: {
    provider: "youtube";
    providerUserId: string;
    accessTokenCiphertext: string;
    refreshTokenCiphertext: string | null;
    tokenExpiresAt: Date | null;
    scopes: string[];
    account: ProviderAccount;
  }): Promise<{ connectionId: string; accountId: string }>;
};

export type YouTubeOAuthCredentials = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
};

export type YouTubeOAuthServiceOptions = {
  clientId?: string;
  clientSecret?: string;
  redirectUri?: string;
  resolveCredentials?: () => Promise<YouTubeOAuthCredentials>;
  encryptionKey: Buffer;
  stateStore: OAuthStateStore;
  connectionStore: YouTubeConnectionStore;
  adapter: { listAccounts(accessToken: string): Promise<ProviderAccount[]> };
  fetcher?: (
    input: string | URL,
    init?: RequestInit,
  ) => Promise<Response>;
  sleep?: (milliseconds: number) => Promise<void>;
  maxAttempts?: number;
  now?: () => Date;
};

type GoogleTokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
};

export type YouTubeTokenRefreshResult = {
  accessToken: string;
  refreshToken?: string | null;
  tokenExpiresAt: Date | null;
};

export class YouTubeOAuthService {
  private readonly fetcher: NonNullable<YouTubeOAuthServiceOptions["fetcher"]>;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly maxAttempts: number;
  private readonly now: () => Date;

  constructor(private readonly options: YouTubeOAuthServiceOptions) {
    this.fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
    this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
    this.now = options.now ?? (() => new Date());
  }

  private async getCredentials(): Promise<YouTubeOAuthCredentials> {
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
    const codeVerifier = randomBytes(32).toString("base64url");
    const codeChallenge = createHash("sha256")
      .update(codeVerifier)
      .digest("base64url");
    await this.options.stateStore.save({
      state,
      codeVerifier,
      provider: "youtube",
      expiresAt: new Date(this.now().getTime() + 10 * 60 * 1000),
    });

    const url = new URL(AUTHORIZATION_ENDPOINT);
    url.search = new URLSearchParams({
      client_id: credentials.clientId,
      redirect_uri: credentials.redirectUri,
      response_type: "code",
      access_type: "offline",
      prompt: "consent",
      scope: SCOPES.join(" "),
      state,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
    }).toString();
    return url.toString();
  }

  async complete(input: {
    code: string;
    state: string;
  }): Promise<{ connections: Array<{ connectionId: string; accountId: string; account: ProviderAccount }> }> {
    const state = await consumeOAuthState(this.options.stateStore, input.state, this.now());
    if (state.provider !== "youtube") {
      throw new ProviderError("malformed_response", "OAuth provider mismatch");
    }
    const tokenResponse = await this.exchangeCode(input.code, state.codeVerifier);
    const accounts = await this.options.adapter.listAccounts(tokenResponse.access_token!);
    if (accounts.length === 0) {
      throw new ProviderError("authorization", "No YouTube channel is available to this account");
    }
    const connections = await Promise.all(accounts.map(async (account) => {
      const saved = await this.options.connectionStore.saveConnection({
        provider: "youtube",
        providerUserId: account.providerUserId,
        accessTokenCiphertext: encryptSecret(tokenResponse.access_token!, this.options.encryptionKey),
        refreshTokenCiphertext: tokenResponse.refresh_token
          ? encryptSecret(tokenResponse.refresh_token, this.options.encryptionKey)
          : null,
        tokenExpiresAt: tokenResponse.expires_in
          ? new Date(this.now().getTime() + tokenResponse.expires_in * 1000)
          : null,
        scopes: (tokenResponse.scope ?? SCOPES.join(" ")).split(" ").filter(Boolean),
        account,
      });
      return { ...saved, account };
    }));
    return { connections };
  }

  async refreshAccessToken(credentials: ProviderCredentials): Promise<YouTubeTokenRefreshResult> {
    if (credentials.refreshToken === null) {
      throw new ProviderError(
        "authentication",
        "The youtube connection has no refresh token",
      );
    }
    const credentialsConfig = await this.getCredentials();
    const body = new URLSearchParams({
      client_id: credentialsConfig.clientId,
      client_secret: credentialsConfig.clientSecret,
      refresh_token: credentials.refreshToken,
      grant_type: "refresh_token",
    });
    let response: Response;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      try {
        response = await this.fetcher(TOKEN_ENDPOINT, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: body.toString(),
        });
      } catch {
        if (attempt < this.maxAttempts) {
          await this.sleep(RETRY_BASE_DELAY_MS * 2 ** (attempt - 1));
          continue;
        }
        throw new ProviderError("temporary", "Google token refresh failed");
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
      throw new ProviderError(category, "Google token refresh was rejected", response.status);
    }
    if (!response!) throw new ProviderError("temporary", "Google token refresh failed");

    let payload: GoogleTokenResponse;
    try {
      payload = (await response.json()) as GoogleTokenResponse;
    } catch {
      throw new ProviderError("malformed_response", "Google returned invalid refreshed token data");
    }
    if (!payload.access_token) {
      throw new ProviderError("malformed_response", "Google returned no refreshed access token");
    }

    const result: YouTubeTokenRefreshResult = {
      accessToken: payload.access_token,
      tokenExpiresAt: payload.expires_in !== undefined
        ? new Date(this.now().getTime() + payload.expires_in * 1000)
        : null,
    };
    if (payload.refresh_token !== undefined) result.refreshToken = payload.refresh_token;
    return result;
  }

  private async exchangeCode(
    code: string,
    codeVerifier: string,
  ): Promise<GoogleTokenResponse & { access_token: string }> {
    const credentials = await this.getCredentials();
    const body = new URLSearchParams({
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      code,
      code_verifier: codeVerifier,
      grant_type: "authorization_code",
      redirect_uri: credentials.redirectUri,
    });
    let response: Response;
    try {
      response = await this.fetcher(TOKEN_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
    } catch {
      throw new ProviderError("temporary", "Google token exchange failed");
    }
    if (!response.ok) {
      throw new ProviderError("authentication", "Google token exchange was rejected", response.status);
    }
    let payload: GoogleTokenResponse;
    try {
      payload = (await response.json()) as GoogleTokenResponse;
    } catch {
      throw new ProviderError("malformed_response", "Google returned invalid token data");
    }
    if (!payload.access_token) {
      throw new ProviderError("malformed_response", "Google returned no access token");
    }
    return { ...payload, access_token: payload.access_token };
  }
}

export { SCOPES };
