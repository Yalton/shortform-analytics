export type AppConfig = {
  appBaseUrl: string;
  port: number;
  databaseUrl: string;
  tokenEncryptionKey: Buffer;
  bootstrapSecret: string;
  readApiToken: string;
  /** Second read token, set only while rotating; empty means off. */
  readApiTokenNext: string;
  cookieSecure: boolean;
  syncIntervalMs: number;
  googleClientId: string;
  /** YouTube Data API key for public comments; empty means off. */
  youtubeApiKey: string;
  googleClientSecret: string;
  googleRedirectUri: string;
  tiktokClientKey: string;
  tiktokClientSecret: string;
  tiktokRedirectUri: string;
  tiktokMock: boolean;
  instagramClientId: string;
  instagramClientSecret: string;
  instagramRedirectUri: string;
  instagramMock: boolean;
  /** ntfy server base URL for owner alerts; alerts are off when this or ntfyTopic is empty. */
  ntfyUrl: string;
  ntfyTopic: string;
  ntfyToken: string;
};

function requiredInteger(name: string, value: string | undefined, fallback: number): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

function optionalToken(name: string, value: string | undefined): string {
  const token = value ?? "";
  if (token !== "" && Buffer.byteLength(token, "utf8") < 32) {
    throw new Error(`${name} must be at least 32 bytes when set`);
  }
  return token;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const encodedKey = env.TOKEN_ENCRYPTION_KEY ?? "";
  const tokenEncryptionKey = Buffer.from(encodedKey, "base64");
  if (tokenEncryptionKey.length !== 32) {
    throw new Error("TOKEN_ENCRYPTION_KEY must decode to 32 bytes");
  }
  const bootstrapSecret = env.BOOTSTRAP_SECRET ?? "";
  if (Buffer.byteLength(bootstrapSecret, "utf8") < 32) {
    throw new Error("BOOTSTRAP_SECRET must be at least 32 bytes");
  }

  const readApiToken = optionalToken("READ_API_TOKEN", env.READ_API_TOKEN);
  const readApiTokenNext = optionalToken("READ_API_TOKEN_NEXT", env.READ_API_TOKEN_NEXT);

  const appBaseUrl = (env.APP_BASE_URL ?? "http://localhost:5010").replace(/\/+$/, "");

  return {
    appBaseUrl,
    port: requiredInteger("PORT", env.PORT, 5010),
    databaseUrl: env.DATABASE_URL ?? "postgres://analytics:analytics@localhost:5432/analytics",
    tokenEncryptionKey,
    bootstrapSecret,
    readApiToken,
    readApiTokenNext,
    cookieSecure: env.COOKIE_SECURE === "true",
    syncIntervalMs: requiredInteger("SYNC_INTERVAL_MS", env.SYNC_INTERVAL_MS, 6 * 60 * 60 * 1000),
    googleClientId: env.GOOGLE_CLIENT_ID ?? "",
    youtubeApiKey: (env.YOUTUBE_API_KEY ?? "").trim(),
    googleClientSecret: env.GOOGLE_CLIENT_SECRET ?? "",
    googleRedirectUri: env.GOOGLE_REDIRECT_URI ?? `${appBaseUrl}/api/youtube/connect/callback`,
    tiktokClientKey: env.TIKTOK_CLIENT_KEY ?? "",
    tiktokClientSecret: env.TIKTOK_CLIENT_SECRET ?? "",
    tiktokRedirectUri: env.TIKTOK_REDIRECT_URI ?? "",
    tiktokMock: env.TIKTOK_MOCK === "true",
    instagramClientId: env.INSTAGRAM_CLIENT_ID ?? "",
    instagramClientSecret: env.INSTAGRAM_CLIENT_SECRET ?? "",
    instagramRedirectUri: env.INSTAGRAM_REDIRECT_URI ?? "",
    instagramMock: env.INSTAGRAM_MOCK === "true",
    ntfyUrl: env.NTFY_URL ?? "",
    ntfyTopic: env.NTFY_TOPIC ?? "",
    ntfyToken: env.NTFY_TOKEN ?? "",
  };
}
