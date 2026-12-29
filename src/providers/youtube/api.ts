import { ProviderError, classifyProviderStatus } from "../../domain/errors.js";

const DATA_API_BASE = "https://www.googleapis.com/youtube/v3";
const ANALYTICS_API_BASE = "https://youtubeanalytics.googleapis.com/v2/reports";
const MAX_VIDEO_IDS = 50;
const MAX_COMMENT_PAGE_SIZE = 100;
/**
 * Hard cap on commentThreads.list pages fetched per video. Syncs run every
 * few hours and dedupe by id downstream, so paging a Short's full comment
 * history only burns quota for comments that are already stored. Bounding the
 * walk to a handful of newest-first pages keeps worst-case comment fetching
 * at MAX_COMMENT_PAGES quota units per video per sync instead of unbounded.
 */
const MAX_COMMENT_PAGES = 5;
const MAX_ANALYTICS_VIDEO_IDS = 500;
const MAX_ANALYTICS_RESULTS = 200;
const DEFAULT_MAX_ATTEMPTS = 3;

export type YouTubeFetcher = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export type YouTubeChannelResource = {
  id?: string;
  snippet?: {
    title?: string;
    customUrl?: string;
    thumbnails?: Record<string, { url?: string }>;
  };
  contentDetails?: { relatedPlaylists?: { uploads?: string } };
  statistics?: Record<string, string | undefined>;
};

export type YouTubeVideoResource = {
  id?: string;
  snippet?: {
    title?: string;
    publishedAt?: string;
    thumbnails?: Record<string, { url?: string }>;
  };
  contentDetails?: { duration?: string };
  statistics?: Record<string, string | undefined>;
};

export type UploadFetchResult = {
  items: YouTubeVideoResource[];
  pagesProcessed: number;
};

export type YouTubeVideoMetrics = {
  shares: number | null;
  watchTimeMinutes: number | null;
  averageWatchTimeSeconds: number | null;
  averageViewedPercentage: number | null;
  followersGained: number | null;
  engagedViews: number | null;
};

export type YouTubeChannelMetrics = { watchTimeMinutes: number | null };

/** One top-level comment returned by commentThreads.list. */
export type YouTubeComment = {
  id: string;
  authorDisplayName: string | null;
  textDisplay: string;
  publishedAt: string | null;
  likeCount: number | null;
};

type CommentThreadListResponse = {
  nextPageToken?: string;
  items?: Array<{
    snippet?: {
      topLevelComment?: {
        id?: string;
        snippet?: {
          authorDisplayName?: string;
          textDisplay?: string;
          publishedAt?: string;
          likeCount?: number;
        };
      };
    };
  }>;
};

const ANALYTICS_METRIC_COLUMNS = {
  shares: "shares",
  watchTimeMinutes: "estimatedMinutesWatched",
  averageWatchTimeSeconds: "averageViewDuration",
  averageViewedPercentage: "averageViewPercentage",
  followersGained: "subscribersGained",
  engagedViews: "engagedViews",
} as const;

const ANALYTICS_METRICS = Object.values(ANALYTICS_METRIC_COLUMNS).join(",");

type PlaylistItemListResponse = {
  nextPageToken?: string;
  items?: Array<{ contentDetails?: { videoId?: string } }>;
};

type VideoListResponse = { items?: YouTubeVideoResource[] };

type ChannelListResponse = { items?: YouTubeChannelResource[] };

type AnalyticsResponse = {
  columnHeaders?: Array<{ name?: string }>;
  rows?: unknown[][];
};

export class YouTubeApiClient {
  private readonly fetcher: YouTubeFetcher;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly maxAttempts: number;
  private readonly apiKey: string;
  private readonly resolveApiKey: (() => Promise<string>) | undefined;

  /** Whether public comments are read with the API key instead of OAuth. */
  get usesApiKeyForComments(): boolean {
    return this.apiKey !== "";
  }

  constructor(
    fetcher: YouTubeFetcher = globalThis.fetch.bind(globalThis),
    options: {
      sleep?: (milliseconds: number) => Promise<void>;
      maxAttempts?: number;
      /**
       * YouTube Data API key for public comments (bead sfa-ezc). Sent only
       * in the X-Goog-Api-Key header, never in the URL, so it cannot reach
       * a log line or error. Empty or absent leaves comments on OAuth.
       */
      apiKey?: string;
      /** Dynamic API key resolver (UI-stored config with .env fallback). */
      resolveApiKey?: () => Promise<string>;
    } = {},
  ) {
    this.fetcher = fetcher;
    this.apiKey = options.apiKey ?? "";
    this.resolveApiKey = options.resolveApiKey;
    this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  }

  async fetchChannels(accessToken: string): Promise<YouTubeChannelResource[]> {
    const response = await this.requestJson<ChannelListResponse>(
      `${DATA_API_BASE}/channels`,
      accessToken,
      {
        part: "snippet,contentDetails,statistics",
        mine: "true",
      },
    );
    return response.items ?? [];
  }

  async fetchChannel(
    accessToken: string,
    channelId: string,
  ): Promise<YouTubeChannelResource | null> {
    const response = await this.requestJson<ChannelListResponse>(
      `${DATA_API_BASE}/channels`,
      accessToken,
      {
        part: "snippet,contentDetails,statistics",
        id: channelId,
      },
    );
    return response.items?.[0] ?? null;
  }

  async fetchUploads(
    accessToken: string,
    uploadsPlaylistId: string,
  ): Promise<UploadFetchResult> {
    const videoIds: string[] = [];
    let pageToken: string | undefined;
    let pagesProcessed = 0;

    do {
      const params: Record<string, string> = {
        part: "contentDetails",
        playlistId: uploadsPlaylistId,
        maxResults: String(MAX_VIDEO_IDS),
      };
      if (pageToken) params.pageToken = pageToken;
      const response = await this.requestJson<PlaylistItemListResponse>(
        `${DATA_API_BASE}/playlistItems`,
        accessToken,
        params,
      );
      pagesProcessed += 1;
      for (const item of response.items ?? []) {
        if (item.contentDetails?.videoId) videoIds.push(item.contentDetails.videoId);
      }
      pageToken = response.nextPageToken;
    } while (pageToken);

    return { items: await this.fetchVideos(accessToken, videoIds), pagesProcessed };
  }

  async fetchVideos(
    accessToken: string,
    videoIds: string[],
  ): Promise<YouTubeVideoResource[]> {
    const videos: YouTubeVideoResource[] = [];
    for (let offset = 0; offset < videoIds.length; offset += MAX_VIDEO_IDS) {
      const ids = videoIds.slice(offset, offset + MAX_VIDEO_IDS);
      const response = await this.requestJson<VideoListResponse>(
        `${DATA_API_BASE}/videos`,
        accessToken,
        { part: "snippet,contentDetails,statistics", id: ids.join(",") },
      );
      videos.push(...(response.items ?? []));
    }
    return videos;
  }

  /**
   * Fetches the top-level comment threads of one video through
   * commentThreads.list, paginating newest-first until either there are no
   * more pages or MAX_COMMENT_PAGES is reached — a full-history walk would
   * spend quota on comments already stored by earlier syncs. Uses the same
   * OAuth credentials and request plumbing as every other Data API call;
   * videos with comments disabled raise a ProviderError for the caller to
   * treat as "no comments". textFormat=plainText is requested explicitly so
   * the API does not fall back to its default html rendering.
   */
  async fetchVideoComments(accessToken: string, videoId: string): Promise<YouTubeComment[]> {
    const resolvedApiKey = this.resolveApiKey ? (await this.resolveApiKey()).trim() : this.apiKey;
    const comments: YouTubeComment[] = [];
    let pageToken: string | undefined;
    let pagesFetched = 0;
    do {
      const params: Record<string, string> = {
        part: "snippet",
        videoId,
        order: "time",
        textFormat: "plainText",
        maxResults: String(MAX_COMMENT_PAGE_SIZE),
      };
      if (pageToken) params.pageToken = pageToken;
      const response = await this.requestJson<CommentThreadListResponse>(
        `${DATA_API_BASE}/commentThreads`,
        resolvedApiKey ? { apiKey: resolvedApiKey } : accessToken,
        params,
      );
      for (const item of response.items ?? []) {
        const comment = item.snippet?.topLevelComment;
        if (!comment?.id) continue;
        comments.push({
          id: comment.id,
          authorDisplayName: comment.snippet?.authorDisplayName ?? null,
          textDisplay: comment.snippet?.textDisplay ?? "",
          publishedAt: comment.snippet?.publishedAt ?? null,
          likeCount: typeof comment.snippet?.likeCount === "number" ? comment.snippet.likeCount : null,
        });
      }
      pagesFetched += 1;
      pageToken = response.nextPageToken;
    } while (pageToken && pagesFetched < MAX_COMMENT_PAGES);
    return comments;
  }

  async fetchCreatorContentTypes(
    accessToken: string,
    channelId: string,
    videoIds: string[],
  ): Promise<Map<string, string>> {
    if (videoIds.length === 0) return new Map();
    const result = new Map<string, string>();
    const endDate = new Date().toISOString().slice(0, 10);
    for (let offset = 0; offset < videoIds.length; offset += MAX_ANALYTICS_VIDEO_IDS) {
      const batch = videoIds.slice(offset, offset + MAX_ANALYTICS_VIDEO_IDS);
      let startIndex = 1;
      while (true) {
        const response = await this.requestJson<AnalyticsResponse>(
          ANALYTICS_API_BASE,
          accessToken,
          {
            ids: `channel==${channelId}`,
            startDate: "2005-01-01",
            endDate,
            metrics: "views",
            dimensions: "video,creatorContentType",
            filters: `video==${batch.join(",")}`,
            maxResults: String(MAX_ANALYTICS_RESULTS),
            startIndex: String(startIndex),
          },
        );

        const headers = (response.columnHeaders ?? []).map((header) => header.name);
        const videoIndex = headers.indexOf("video");
        const typeIndex = headers.indexOf("creatorContentType");
        const rows = response.rows ?? [];
        if (videoIndex >= 0 && typeIndex >= 0) {
          for (const row of rows) {
            const videoId = row[videoIndex];
            const contentType = row[typeIndex];
            if (typeof videoId === "string" && typeof contentType === "string") {
              result.set(videoId, contentType);
            }
          }
        }
        if (rows.length < MAX_ANALYTICS_RESULTS) break;
        startIndex += rows.length;
      }
    }
    return result;
  }

  async fetchVideoMetrics(
    accessToken: string,
    channelId: string,
    videoIds: string[],
  ): Promise<Map<string, YouTubeVideoMetrics>> {
    const result = new Map<string, YouTubeVideoMetrics>();
    if (videoIds.length === 0) return result;
    const endDate = new Date().toISOString().slice(0, 10);

    for (let offset = 0; offset < videoIds.length; offset += MAX_ANALYTICS_VIDEO_IDS) {
      const batch = videoIds.slice(offset, offset + MAX_ANALYTICS_VIDEO_IDS);
      let startIndex = 1;
      while (true) {
        const response = await this.requestJson<AnalyticsResponse>(
          ANALYTICS_API_BASE,
          accessToken,
          {
            ids: `channel==${channelId}`,
            startDate: "2005-01-01",
            endDate,
            metrics: ANALYTICS_METRICS,
            dimensions: "video",
            filters: `video==${batch.join(",")}`,
            maxResults: String(MAX_ANALYTICS_RESULTS),
            startIndex: String(startIndex),
          },
        );

        const headers = (response.columnHeaders ?? []).map((header) => header.name);
        const videoIndex = headers.indexOf("video");
        const rows = response.rows ?? [];

        if (videoIndex >= 0) {
          for (const row of rows) {
            const videoId = row[videoIndex];
            if (typeof videoId !== "string") continue;
            result.set(videoId, {
              shares: readMetric(row, headers, ANALYTICS_METRIC_COLUMNS.shares),
              watchTimeMinutes: readMetric(row, headers, ANALYTICS_METRIC_COLUMNS.watchTimeMinutes),
              averageWatchTimeSeconds: readMetric(
                row,
                headers,
                ANALYTICS_METRIC_COLUMNS.averageWatchTimeSeconds,
              ),
              averageViewedPercentage: readMetric(
                row,
                headers,
                ANALYTICS_METRIC_COLUMNS.averageViewedPercentage,
              ),
              followersGained: readMetric(row, headers, ANALYTICS_METRIC_COLUMNS.followersGained),
              engagedViews: readMetric(row, headers, ANALYTICS_METRIC_COLUMNS.engagedViews),
            });
          }
        }

        if (rows.length < MAX_ANALYTICS_RESULTS) break;
        startIndex += rows.length;
      }
    }

    return result;
  }

  async fetchChannelMetrics(
    accessToken: string,
    channelId: string,
  ): Promise<YouTubeChannelMetrics> {
    const endDate = new Date().toISOString().slice(0, 10);
    let startIndex = 1;
    let total: number | null = null;

    // Analytics returns at most MAX_ANALYTICS_RESULTS daily rows. Continue until
    // the complete channel history is represented in this account snapshot.
    while (true) {
      const response = await this.requestJson<AnalyticsResponse>(ANALYTICS_API_BASE, accessToken, {
        ids: `channel==${channelId}`,
        startDate: "2005-01-01",
        endDate,
        metrics: "estimatedMinutesWatched",
        dimensions: "day",
        maxResults: String(MAX_ANALYTICS_RESULTS),
        startIndex: String(startIndex),
      });
      const headers = (response.columnHeaders ?? []).map((header) => header.name);
      const rows = response.rows ?? [];
      for (const row of rows) {
        const value = readMetric(row, headers, "estimatedMinutesWatched");
        if (value !== null) total = (total ?? 0) + value;
      }
      if (rows.length < MAX_ANALYTICS_RESULTS) break;
      startIndex += rows.length;
    }

    return { watchTimeMinutes: total };
  }

  private async requestJson<T>(
    baseUrl: string,
    credential: string | { apiKey: string },
    params: Record<string, string>,
  ): Promise<T> {
    const credentialHeader: Record<string, string> = typeof credential === "string"
      ? { Authorization: `Bearer ${credential}` }
      : { "X-Goog-Api-Key": credential.apiKey };
    const url = new URL(baseUrl);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);

    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      let response: Response;
      try {
        response = await this.fetcher(url, {
          headers: {
            Accept: "application/json",
            ...credentialHeader,
          },
        });
      } catch {
        if (attempt < this.maxAttempts) {
          await this.sleep(250 * 2 ** (attempt - 1));
          continue;
        }
        throw new ProviderError("temporary", "YouTube request failed");
      }

      if (!response.ok) {
        const category = classifyProviderStatus(response.status);
        if ((category === "rate_limit" || category === "temporary") && attempt < this.maxAttempts) {
          await this.sleep(250 * 2 ** (attempt - 1));
          continue;
        }
        throw new ProviderError(
          category,
          "YouTube request was not successful",
          response.status,
          await readErrorReason(response),
        );
      }

      try {
        return (await response.json()) as T;
      } catch {
        throw new ProviderError("malformed_response", "YouTube returned invalid JSON");
      }
    }

    throw new ProviderError("temporary", "YouTube request failed");
  }
}

function readMetric(
  row: unknown[],
  headers: Array<string | undefined>,
  columnName: string,
): number | null {
  const index = headers.indexOf(columnName);
  if (index < 0) return null;
  const value = row[index];
  const parsed = typeof value === "number" ? value : Number(value);
  return typeof value !== "undefined" && value !== null && Number.isFinite(parsed)
    ? parsed
    : null;
}

/**
 * Reads error.errors[0].reason (e.g. quotaExceeded, commentsDisabled) from a
 * YouTube error body so callers can tell account-wide failures from per-video
 * ones that share the same HTTP status. A key-level refusal (an invalid,
 * expired or API-restricted key, or a disabled API) is reported through the
 * google.rpc.ErrorInfo detail instead, whose reason then wins: its legacy
 * reason (badRequest, forbidden) would read as a per-video failure. Only the
 * reason code is kept; the rest of the body, which may quote the key, is
 * never surfaced.
 */
async function readErrorReason(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as {
      error?: { errors?: Array<{ reason?: unknown }>; details?: Array<{ reason?: unknown }> };
    };
    const keyReason = body?.error?.details
      ?.map((detail) => detail?.reason)
      .find((reason): reason is string => typeof reason === "string" && /^(API_KEY_[A-Z_]{1,48}|SERVICE_DISABLED)$/.test(reason));
    if (keyReason) return keyReason;
    const reason = body?.error?.errors?.[0]?.reason;
    return typeof reason === "string" && /^[A-Za-z_]{1,64}$/.test(reason) ? reason : undefined;
  } catch {
    return undefined;
  }
}

export { MAX_VIDEO_IDS, MAX_COMMENT_PAGES };
