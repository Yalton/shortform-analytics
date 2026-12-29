import type { AppConfig } from "../config.js";
import type {
  ProviderAppConfigStore,
  StoredProviderAppConfig,
} from "../db/provider-config-store.js";
import { ProviderError } from "../domain/errors.js";
import { PROVIDER_NAMES, type ProviderName } from "../providers/types.js";
import { decryptSecret, encryptSecret } from "../security/crypto.js";
import type {
  ProviderConfigSource,
  SaveProviderConfigInput,
  SetupProviderInfo,
} from "./setup.js";

export const PROVIDER_DISPLAY_NAMES: Record<ProviderName, string> = {
  youtube: "YouTube",
  tiktok: "TikTok",
  instagram: "Instagram",
};

export type ResolvedProviderCredentials = {
  provider: ProviderName;
  configured: boolean;
  source: ProviderConfigSource;
  mock: boolean;
  clientId: string;
  clientSecret: string;
  apiKey: string;
  hasClientSecret: boolean;
  hasApiKey: boolean;
  redirectUri: string;
};

export class ProviderNotConfiguredError extends ProviderError {
  constructor(readonly provider: ProviderName) {
    super(
      "application",
      `${PROVIDER_DISPLAY_NAMES[provider]} credentials are not configured.`,
    );
    this.name = "ProviderNotConfiguredError";
  }
}

export class ProviderConfigValidationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "ProviderConfigValidationError";
  }
}

export function defaultCallbackUri(appBaseUrl: string, provider: ProviderName): string {
  const base = appBaseUrl.replace(/\/+$/, "");
  if (provider === "youtube") return `${base}/api/youtube/connect/callback`;
  return `${base}/api/providers/${provider}/connect/callback`;
}

function isMockEnabled(config: AppConfig, provider: ProviderName): boolean {
  if (provider === "tiktok") return config.tiktokMock;
  if (provider === "instagram") return config.instagramMock;
  return false;
}

function envCredentialsFor(config: AppConfig, provider: ProviderName): {
  clientId: string;
  clientSecret: string;
  apiKey: string;
  redirectUri: string;
} {
  if (provider === "youtube") {
    return {
      clientId: config.googleClientId.trim(),
      clientSecret: config.googleClientSecret.trim(),
      apiKey: config.youtubeApiKey.trim(),
      redirectUri: config.googleRedirectUri.trim() || defaultCallbackUri(config.appBaseUrl, "youtube"),
    };
  }
  if (provider === "tiktok") {
    return {
      clientId: config.tiktokClientKey.trim(),
      clientSecret: config.tiktokClientSecret.trim(),
      apiKey: "",
      redirectUri: config.tiktokRedirectUri.trim() || defaultCallbackUri(config.appBaseUrl, "tiktok"),
    };
  }
  return {
    clientId: config.instagramClientId.trim(),
    clientSecret: config.instagramClientSecret.trim(),
    apiKey: "",
    redirectUri:
      config.instagramRedirectUri.trim() || defaultCallbackUri(config.appBaseUrl, "instagram"),
  };
}

function validateRedirectUri(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ProviderConfigValidationError(
      "invalid_redirect_uri",
      "Callback URI must be a valid http or https URL.",
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ProviderConfigValidationError(
      "invalid_redirect_uri",
      "Callback URI must be a valid http or https URL.",
    );
  }
  return value;
}

export function toSetupProviderInfo(input: {
  config: AppConfig;
  provider: ProviderName;
  stored: StoredProviderAppConfig | null;
  connectedAccounts: number;
}): SetupProviderInfo {
  const { config, provider, stored, connectedAccounts } = input;
  const mock = isMockEnabled(config, provider);
  const env = envCredentialsFor(config, provider);
  const connectPath = `/api/providers/${provider}/connect/start`;

  if (mock) {
    return {
      provider,
      name: provider,
      displayName: PROVIDER_DISPLAY_NAMES[provider],
      enabled: true,
      configured: true,
      source: "mock",
      mock: true,
      clientId: env.clientId,
      hasClientSecret: env.clientSecret !== "",
      hasApiKey: false,
      callbackUri: env.redirectUri,
      redirectUri: env.redirectUri,
      connectPath,
      connectedAccounts,
    };
  }

  if (stored) {
    const callbackUri =
      stored.redirectUri?.trim() || defaultCallbackUri(config.appBaseUrl, provider);
    return {
      provider,
      name: provider,
      displayName: PROVIDER_DISPLAY_NAMES[provider],
      enabled: true,
      configured: true,
      source: "ui",
      mock: false,
      clientId: stored.clientId,
      hasClientSecret: stored.clientSecretCiphertext !== "",
      hasApiKey: provider === "youtube" && Boolean(stored.apiKeyCiphertext),
      callbackUri,
      redirectUri: callbackUri,
      connectPath,
      connectedAccounts,
    };
  }

  const configured = env.clientId !== "" && env.clientSecret !== "";
  return {
    provider,
    name: provider,
    displayName: PROVIDER_DISPLAY_NAMES[provider],
    enabled: true,
    configured,
    source: configured ? "env" : "none",
    mock: false,
    clientId: env.clientId,
    hasClientSecret: env.clientSecret !== "",
    hasApiKey: provider === "youtube" && env.apiKey !== "",
    callbackUri: env.redirectUri,
    redirectUri: env.redirectUri,
    connectPath,
    connectedAccounts,
  };
}

export class ProviderConfigService {
  constructor(
    private readonly store: ProviderAppConfigStore,
    private readonly config: AppConfig,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async resolve(provider: ProviderName): Promise<ResolvedProviderCredentials> {
    const mock = isMockEnabled(this.config, provider);
    const env = envCredentialsFor(this.config, provider);

    if (mock) {
      return {
        provider,
        configured: true,
        source: "mock",
        mock: true,
        clientId: env.clientId,
        clientSecret: env.clientSecret,
        apiKey: "",
        hasClientSecret: env.clientSecret !== "",
        hasApiKey: false,
        redirectUri: env.redirectUri,
      };
    }

    const stored = await this.store.get(provider);
    if (stored) {
      const clientSecret = decryptSecret(
        stored.clientSecretCiphertext,
        this.config.tokenEncryptionKey,
      );
      const apiKey =
        provider === "youtube" && stored.apiKeyCiphertext
          ? decryptSecret(stored.apiKeyCiphertext, this.config.tokenEncryptionKey)
          : "";
      return {
        provider,
        configured: true,
        source: "ui",
        mock: false,
        clientId: stored.clientId,
        clientSecret,
        apiKey,
        hasClientSecret: clientSecret !== "",
        hasApiKey: apiKey !== "",
        redirectUri:
          stored.redirectUri?.trim() || defaultCallbackUri(this.config.appBaseUrl, provider),
      };
    }

    const configured = env.clientId !== "" && env.clientSecret !== "";
    return {
      provider,
      configured,
      source: configured ? "env" : "none",
      mock: false,
      clientId: env.clientId,
      clientSecret: env.clientSecret,
      apiKey: env.apiKey,
      hasClientSecret: env.clientSecret !== "",
      hasApiKey: provider === "youtube" && env.apiKey !== "",
      redirectUri: env.redirectUri,
    };
  }

  async requireOAuthCredentials(provider: ProviderName): Promise<{
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  }> {
    const resolved = await this.resolve(provider);
    if (!resolved.configured) {
      throw new ProviderNotConfiguredError(provider);
    }
    return {
      clientId: resolved.clientId,
      clientSecret: resolved.clientSecret,
      redirectUri: resolved.redirectUri,
    };
  }

  async resolveYouTubeApiKey(): Promise<string> {
    const resolved = await this.resolve("youtube");
    return resolved.apiKey;
  }

  async listSetupProviders(
    connectedAccountsByProvider: ReadonlyMap<string, number> = new Map(),
  ): Promise<SetupProviderInfo[]> {
    const storedRows = await this.store.list();
    const byProvider = new Map(storedRows.map((row) => [row.provider, row]));
    return PROVIDER_NAMES.map((provider) =>
      toSetupProviderInfo({
        config: this.config,
        provider,
        stored: byProvider.get(provider) ?? null,
        connectedAccounts: connectedAccountsByProvider.get(provider) ?? 0,
      }),
    );
  }

  async saveProviderConfig(
    provider: ProviderName,
    input: SaveProviderConfigInput,
    connectedAccounts = 0,
  ): Promise<SetupProviderInfo> {
    const clientId = typeof input.clientId === "string" ? input.clientId.trim() : "";
    if (clientId === "") {
      throw new ProviderConfigValidationError("client_id_required", "Client ID is required.");
    }

    const existing = await this.store.get(provider);
    const trimmedSecret = typeof input.clientSecret === "string" ? input.clientSecret.trim() : "";
    let clientSecretCiphertext: string;
    if (trimmedSecret !== "") {
      clientSecretCiphertext = encryptSecret(trimmedSecret, this.config.tokenEncryptionKey);
    } else if (existing) {
      clientSecretCiphertext = existing.clientSecretCiphertext;
    } else {
      throw new ProviderConfigValidationError(
        "client_secret_required",
        "Client Secret is required when saving credentials for the first time.",
      );
    }

    let apiKeyCiphertext: string | null = null;
    if (provider === "youtube") {
      if (input.clearApiKey === true) {
        apiKeyCiphertext = null;
      } else if (typeof input.apiKey === "string" && input.apiKey.trim() !== "") {
        apiKeyCiphertext = encryptSecret(input.apiKey.trim(), this.config.tokenEncryptionKey);
      } else {
        apiKeyCiphertext = existing?.apiKeyCiphertext ?? null;
      }
    }

    let redirectUri: string | null = existing?.redirectUri ?? null;
    if (input.redirectUri !== undefined) {
      const trimmedUri = typeof input.redirectUri === "string" ? input.redirectUri.trim() : "";
      redirectUri = trimmedUri === "" ? null : validateRedirectUri(trimmedUri);
    }

    const saved = await this.store.upsert({
      provider,
      clientId,
      clientSecretCiphertext,
      apiKeyCiphertext,
      redirectUri,
      updatedAt: this.now(),
    });

    return toSetupProviderInfo({
      config: this.config,
      provider,
      stored: saved,
      connectedAccounts,
    });
  }

  async deleteProviderConfig(
    provider: ProviderName,
    connectedAccounts = 0,
  ): Promise<SetupProviderInfo> {
    await this.store.delete(provider);
    return toSetupProviderInfo({
      config: this.config,
      provider,
      stored: null,
      connectedAccounts,
    });
  }
}
