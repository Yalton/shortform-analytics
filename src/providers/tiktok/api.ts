import { ProviderError, classifyProviderStatus } from "../../domain/errors.js";

const API_BASE = "https://open.tiktokapis.com/v2";
const MAX_VIDEO_PAGE_SIZE = 20;
const DEFAULT_MAX_ATTEMPTS = 3;

const USER_FIELDS = [
  "open_id",
  "union_id",
  "display_name",
  "avatar_url",
  "follower_count",
  "video_count",
] as const;

const VIDEO_FIELDS = [
  "id",
  "create_time",
  "duration",
  "view_count",
  "like_count",
  "comment_count",
  "share_count",
  "share_url",
  "cover_image_url",
  "title",
  "video_description",
] as const;

export type TikTokFetcher = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export type TikTokUser = {
  open_id?: string;
  union_id?: string;
  display_name?: string;
  avatar_url?: string;
  follower_count?: number;
  video_count?: number;
};

export type TikTokVideo = {
  id?: string;
  create_time?: number;
  duration?: number;
  view_count?: number;
  like_count?: number;
  comment_count?: number;
  share_count?: number;
  share_url?: string;
  cover_image_url?: string;
  title?: string;
  video_description?: string;
};

export type TikTokVideoPage = { items: TikTokVideo[]; pagesProcessed: number };

type TikTokErrorEnvelope = { code?: string; message?: string; log_id?: string };

type TikTokUserInfoResponse = {
  data?: { user?: TikTokUser };
  error?: TikTokErrorEnvelope;
};

type TikTokVideoListResponse = {
  data?: { videos?: TikTokVideo[]; cursor?: number; has_more?: boolean };
  error?: TikTokErrorEnvelope;
};

export class TikTokApiClient {
  private readonly fetcher: TikTokFetcher;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly maxAttempts: number;

  constructor(
    fetcher: TikTokFetcher = globalThis.fetch.bind(globalThis),
    options: {
      sleep?: (milliseconds: number) => Promise<void>;
      maxAttempts?: number;
    } = {},
  ) {
    this.fetcher = fetcher;
    this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  }

  async fetchUserInfo(accessToken: string): Promise<TikTokUser | null> {
    const response = await this.requestJson<TikTokUserInfoResponse>(
      `${API_BASE}/user/info/`,
      accessToken,
      { fields: USER_FIELDS.join(",") },
      {},
    );
    return response.data?.user ?? null;
  }

  async fetchVideos(accessToken: string): Promise<TikTokVideoPage> {
    const items: TikTokVideo[] = [];
    let cursor: number | undefined;
    let hasMore = true;
    let pagesProcessed = 0;

    while (hasMore) {
      const response = await this.requestJson<TikTokVideoListResponse>(
        `${API_BASE}/video/list/`,
        accessToken,
        { fields: VIDEO_FIELDS.join(",") },
        {
          max_count: MAX_VIDEO_PAGE_SIZE,
          ...(cursor !== undefined ? { cursor } : {}),
        },
      );
      pagesProcessed += 1;

      items.push(...(response.data?.videos ?? []));

      const nextCursor = response.data?.cursor;
      hasMore = Boolean(response.data?.has_more) && nextCursor !== undefined;
      cursor = nextCursor;
    }

    return { items, pagesProcessed };
  }

  private async requestJson<T>(
    baseUrl: string,
    accessToken: string,
    queryParams: Record<string, string>,
    body: Record<string, unknown>,
  ): Promise<T> {
    const url = new URL(baseUrl);
    for (const [key, value] of Object.entries(queryParams)) url.searchParams.set(key, value);

    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      let response: Response;
      try {
        response = await this.fetcher(url, {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify(body),
        });
      } catch {
        if (attempt < this.maxAttempts) {
          await this.sleep(250 * 2 ** (attempt - 1));
          continue;
        }
        throw new ProviderError("temporary", "TikTok request failed");
      }

      if (!response.ok) {
        const category = classifyProviderStatus(response.status);
        if ((category === "rate_limit" || category === "temporary") && attempt < this.maxAttempts) {
          await this.sleep(250 * 2 ** (attempt - 1));
          continue;
        }
        throw new ProviderError(category, "TikTok request was not successful", response.status);
      }

      let parsed: T;
      try {
        parsed = (await response.json()) as T;
      } catch {
        throw new ProviderError("malformed_response", "TikTok returned invalid JSON");
      }

      if (typeof parsed !== "object" || parsed === null) {
        throw new ProviderError("malformed_response", "TikTok returned a malformed response body");
      }

      const envelope = (parsed as { error?: TikTokErrorEnvelope }).error;
      const code = envelope?.code;
      if (code === undefined) {
        throw new ProviderError("malformed_response", "TikTok response is missing the error envelope");
      }
      if (code !== "ok") {
        throw new ProviderError(classifyTikTokErrorCode(code), `TikTok API error: ${code}`);
      }

      return parsed;
    }

    throw new ProviderError("temporary", "TikTok request failed");
  }
}

export function classifyTikTokErrorCode(code: string): "authorization" | "rate_limit" | "temporary" {
  const normalized = code.toLowerCase();
  if (
    normalized.includes("scope") ||
    normalized.includes("auth") ||
    normalized.includes("token")
  ) {
    return "authorization";
  }
  if (normalized.includes("rate") || normalized.includes("limit")) {
    return "rate_limit";
  }
  return "temporary";
}

export { MAX_VIDEO_PAGE_SIZE };
