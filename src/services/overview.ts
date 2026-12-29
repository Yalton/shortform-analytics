import { COUNT_KEYS } from "../domain/metric-catalog.js";
import {
  expandPlatformItems,
  mergeCrossPlatformItems,
  type SafeContentItem,
} from "./leaderboard.js";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export const RATE_KEYS = [
  "engagementRate",
  "averageViewedPercentage",
  "viewsPerDay",
  "likesPerThousandViews",
] as const;

export type OverviewRateKey = (typeof RATE_KEYS)[number];

export type Delta = {
  value: number | null;
  reason: "insufficient_history" | "stale_account" | null;
};

export type RateSummary = {
  median: number | null;
  mean: number | null;
  sincePrevious: Delta;
  sevenDay: Delta;
};

export type PlatformOverview = {
  provider: string;
  accountCount: number;
  shortFormCount: number;
  longFormCount?: number;
  rates: Record<string, RateSummary>;
  /** The newest chartable history batches, in chronological order. */
  history?: OverviewHistoryPoint[];
  counts: Record<string, number | null>;
  status: string;
  lastSuccessfulSync: string | null;
  analyticsDegraded: boolean;
};

export type OverviewAccount = {
  id: string;
  provider: string;
  displayName: string;
  followerCount: number | null;
  status: string;
  lastSuccessfulSync: string | null;
  analyticsDegraded: boolean;
};

export type OverviewHistoryPoint = {
  provider: string;
  capturedAt: string;
  rate: OverviewRateKey;
  value: number | null;
};

export type OverviewSummaryProvider = {
  provider: string;
  accountCount: number;
  shortFormCount: number;
  longFormCount?: number;
  nativeViews: number | null;
};

export type OverviewSummary = {
  accountCount: number;
  shortFormCount: number;
  longFormCount?: number;
  providers: OverviewSummaryProvider[];
};

export type OverviewAudienceHistoryPoint = {
  accountId: string;
  capturedAt: string;
  value: number | null;
};

export type OverviewAudiencePoint = {
  capturedAt: string;
  value: number | null;
};

export type OverviewAudienceSeries = {
  accountId: string;
  provider: string;
  displayName: string;
  current: number | null;
  history: OverviewAudiencePoint[];
  status: string;
  lastSuccessfulSync: string | null;
  analyticsDegraded: boolean;
};

export type OverviewTopContentPlatform = {
  id: string;
  accountId: string;
  accountName: string;
  provider: string;
  nativeViews: number | null;
  status: string;
};

export type OverviewTopContent = {
  id: string;
  accountId: string;
  accountName: string;
  provider: string;
  providers?: string[];
  title: string | null;
  thumbnailUrl: string | null;
  publishedAt: string | null;
  nativeViews: number | null;
  percentileRank: number | null;
  status: string;
  platforms?: OverviewTopContentPlatform[];
};

export type OverviewInput = {
  items: SafeContentItem[];
  accounts: OverviewAccount[];
  history: OverviewHistoryPoint[];
  audienceHistory: OverviewAudienceHistoryPoint[];
  currentCapturedAt: string | null;
  now: Date;
  platform?: string | null;
};

export type OverviewResponse = {
  platforms: PlatformOverview[];
  summary: OverviewSummary;
  audience: OverviewAudienceSeries[];
  topContent: OverviewTopContent[];
};

export const OVERVIEW_HISTORY_BATCH_LIMIT = 30;
export const OVERVIEW_TOP_CONTENT_LIMIT = 5;
export const OVERVIEW_AUDIENCE_HISTORY_LIMIT = 30;

function available(values: Array<number | null>): number[] {
  return values.filter((value): value is number => value !== null);
}

export function median(values: Array<number | null>): number | null {
  const present = available(values).sort((left, right) => left - right);
  if (present.length === 0) return null;
  const middle = Math.floor(present.length / 2);
  const middleValue = present[middle];
  if (middleValue === undefined) return null;
  if (present.length % 2 === 1) return middleValue;
  const lowerValue = present[middle - 1];
  if (lowerValue === undefined) return null;
  return (lowerValue + middleValue) / 2;
}

export function mean(values: Array<number | null>): number | null {
  const present = available(values);
  if (present.length === 0) return null;
  return present.reduce((total, value) => total + value, 0) / present.length;
}

function sumOrNull(values: Array<number | null>): number | null {
  const present = available(values);
  return present.length === 0 ? null : present.reduce((total, value) => total + value, 0);
}

function rateValueOf(item: SafeContentItem, key: OverviewRateKey): number | null {
  if (key === "averageViewedPercentage") return item.metrics.averageViewedPercentage ?? null;
  const derived = item.derived as unknown as Record<string, number | null>;
  return derived[key] ?? null;
}

function chartHistoryFor(history: OverviewHistoryPoint[]): OverviewHistoryPoint[] {
  const chronological = [...history].sort(
    (left, right) => new Date(left.capturedAt).getTime() - new Date(right.capturedAt).getTime(),
  );
  const batches = [...new Set(chronological.map((point) => point.capturedAt))];
  const includedBatches = new Set(batches.slice(-OVERVIEW_HISTORY_BATCH_LIMIT));
  return chronological.filter((point) => includedBatches.has(point.capturedAt));
}

function buildSummary(
  platforms: PlatformOverview[],
  accounts: OverviewAccount[],
  items: SafeContentItem[],
): OverviewSummary {
  return {
    accountCount: accounts.length,
    shortFormCount: items.filter((item) => item.classificationStatus === "short").length,
    longFormCount: items.filter((item) => item.classificationStatus === "not_short").length,
    providers: platforms.map((platform) => ({
      provider: platform.provider,
      accountCount: platform.accountCount,
      shortFormCount: platform.shortFormCount,
      longFormCount: platform.longFormCount ?? 0,
      nativeViews: platform.counts.views ?? null,
    })),
  };
}

function buildAudienceSeries(
  accounts: OverviewAccount[],
  audienceHistory: OverviewAudienceHistoryPoint[],
): OverviewAudienceSeries[] {
  return accounts.map((account) => {
    const history = audienceHistory
      .filter((point) => point.accountId === account.id)
      .sort(
        (left, right) =>
          new Date(left.capturedAt).getTime() - new Date(right.capturedAt).getTime(),
      )
      .slice(-OVERVIEW_AUDIENCE_HISTORY_LIMIT)
      .map(({ capturedAt, value }) => ({ capturedAt, value }));

    return {
      accountId: account.id,
      provider: account.provider,
      displayName: account.displayName,
      current: account.followerCount,
      history,
      status: account.status,
      lastSuccessfulSync: account.lastSuccessfulSync,
      analyticsDegraded: account.analyticsDegraded,
    };
  });
}

function buildTopContent(
  items: SafeContentItem[],
  accounts: OverviewAccount[],
): OverviewTopContent[] {
  const accountNames = new Map(accounts.map((account) => [account.id, account.displayName]));
  return items
    .filter((item) => item.classificationStatus === "short")
    .sort((left, right) => {
      const leftViews = left.metrics.views ?? null;
      const rightViews = right.metrics.views ?? null;
      if (leftViews === null && rightViews !== null) return 1;
      if (leftViews !== null && rightViews === null) return -1;
      if (leftViews !== null && rightViews !== null && leftViews !== rightViews) {
        return rightViews - leftViews;
      }
      return left.id.localeCompare(right.id);
    })
    .slice(0, OVERVIEW_TOP_CONTENT_LIMIT)
    .map((item) => {
      const mergedPlatforms = item.platforms && item.platforms.length > 1
        ? item.platforms.map((entry) => ({
            id: entry.id,
            accountId: entry.accountId,
            accountName: accountNames.get(entry.accountId) ?? entry.accountId,
            provider: entry.provider,
            nativeViews: entry.metrics.views ?? null,
            status: entry.status,
          }))
        : undefined;
      const accountName = mergedPlatforms
        ? [...new Set(mergedPlatforms.map((entry) => entry.accountName))].join(", ")
        : (accountNames.get(item.accountId) ?? item.accountId);
      return {
        id: item.id,
        accountId: item.accountId,
        accountName,
        provider: item.provider,
        ...(mergedPlatforms
          ? {
              providers: [...new Set(mergedPlatforms.map((entry) => entry.provider))],
              platforms: mergedPlatforms,
            }
          : {}),
        title: item.title,
        thumbnailUrl: item.thumbnailUrl,
        publishedAt: item.publishedAt,
        nativeViews: item.metrics.views ?? null,
        percentileRank: item.derived.percentileRank ?? null,
        status: item.status,
      };
    });
}

type DeltaBoundaryOptions = {
  /**
   * "inclusive" keeps points at exactly the boundary (used by sevenDay,
   * where the boundary is a computed cutoff, not an exact batch match).
   * "exclusive" drops points at or after the boundary (used by
   * sincePrevious, where the boundary is the exact timestamp of the batch
   * that produced `current` and must never be selected as its own
   * reference).
   */
  boundaryMode?: "inclusive" | "exclusive";
  /**
   * When true, a missing boundary means "we don't know which batch is
   * current" and must yield insufficient_history rather than falling back
   * to comparing against whatever history happens to be newest.
   */
  boundaryRequired?: boolean;
};

function deltaFor(
  history: OverviewHistoryPoint[],
  current: number | null,
  boundary: Date | null,
  stale: boolean,
  options: DeltaBoundaryOptions = {},
): Delta {
  const { boundaryMode = "inclusive", boundaryRequired = false } = options;

  if (stale) return { value: null, reason: "stale_account" };
  if (current === null) return { value: null, reason: "insufficient_history" };
  if (boundaryRequired && boundary === null) {
    return { value: null, reason: "insufficient_history" };
  }

  const candidates = history
    .filter((point) => point.value !== null)
    .filter((point) => {
      if (!boundary) return true;
      const capturedAtMs = new Date(point.capturedAt).getTime();
      return boundaryMode === "exclusive"
        ? capturedAtMs < boundary.getTime()
        : capturedAtMs <= boundary.getTime();
    })
    .sort((left, right) => new Date(right.capturedAt).getTime() - new Date(left.capturedAt).getTime());

  const reference = candidates[0];
  if (!reference || reference.value === null) {
    return { value: null, reason: "insufficient_history" };
  }
  return { value: current - reference.value, reason: null };
}

export function buildOverview(input: OverviewInput): OverviewResponse {
  const platformFilter = input.platform ?? null;
  const filteredAccounts = platformFilter
    ? input.accounts.filter((account) => account.provider === platformFilter)
    : input.accounts;
  const rawItems = expandPlatformItems(input.items);
  const filteredRawItems = platformFilter
    ? rawItems.filter((item) => item.provider === platformFilter)
    : rawItems;
  const filteredHistory = platformFilter
    ? input.history.filter((point) => point.provider === platformFilter)
    : input.history;
  const filteredAccountIds = new Set(filteredAccounts.map((account) => account.id));
  const filteredAudienceHistory = platformFilter
    ? input.audienceHistory.filter((point) => filteredAccountIds.has(point.accountId))
    : input.audienceHistory;

  const providers = [...new Set(filteredAccounts.map((account) => account.provider))].sort();
  const sevenDaysAgo = new Date(input.now.getTime() - SEVEN_DAYS_MS);
  const currentCapturedAt = input.currentCapturedAt ? new Date(input.currentCapturedAt) : null;

  const platforms = providers.map((provider) => {
    const accounts = filteredAccounts.filter((account) => account.provider === provider);
    const items = filteredRawItems.filter((item) => item.provider === provider);
    const stale = accounts.some((account) => account.status === "stale");
    const providerHistory = filteredHistory.filter((point) => point.provider === provider);
    const chartHistory = chartHistoryFor(providerHistory);

    const rates: Record<string, RateSummary> = {};
    for (const key of RATE_KEYS) {
      const values = items.map((item) => rateValueOf(item, key));
      const current = median(values);
      const keyHistory = providerHistory.filter((point) => point.rate === key);
      rates[key] = {
        median: current,
        mean: mean(values),
        sincePrevious: deltaFor(keyHistory, current, currentCapturedAt, stale, {
          boundaryMode: "exclusive",
          boundaryRequired: true,
        }),
        sevenDay: deltaFor(keyHistory, current, sevenDaysAgo, stale),
      };
    }

    const counts: Record<string, number | null> = {};
    for (const key of COUNT_KEYS) {
      counts[key] = sumOrNull(items.map((item) => item.metrics[key] ?? null));
    }
    counts.posts = items.length;

    const lastSyncs = accounts
      .map((account) => account.lastSuccessfulSync)
      .filter((value): value is string => value !== null)
      .sort();

    return {
      provider,
      accountCount: accounts.length,
      shortFormCount: items.filter((item) => item.classificationStatus === "short").length,
      longFormCount: items.filter((item) => item.classificationStatus === "not_short").length,
      rates,
      history: chartHistory,
      counts,
      status: stale ? "stale" : (accounts[0]?.status ?? "pending"),
      lastSuccessfulSync: lastSyncs[lastSyncs.length - 1] ?? null,
      analyticsDegraded: accounts.some((account) => account.analyticsDegraded),
    };
  });

  const mergedItems = platformFilter ? filteredRawItems : mergeCrossPlatformItems(filteredRawItems);

  return {
    platforms,
    summary: buildSummary(platforms, filteredAccounts, mergedItems),
    audience: buildAudienceSeries(filteredAccounts, filteredAudienceHistory),
    topContent: buildTopContent(mergedItems, filteredAccounts),
  };
}
