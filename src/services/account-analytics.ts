import type { ProviderCapabilities } from "../providers/types.js";
import { mean, median, RATE_KEYS, type OverviewRateKey, type OverviewTopContent } from "./overview.js";
import type { SafeAccountSummary, SafeContentItem } from "./leaderboard.js";

export type AccountAnalyticsDateRange = {
  from: Date | null;
  toExclusive: Date | null;
  fromDate: string | null;
  toDate: string | null;
};

export type AccountAnalyticsRangeEcho = {
  from: string | null;
  to: string | null;
};

export type AccountAnalyticsRateObservation = {
  contentId: string;
  capturedAt: string;
  values: Record<OverviewRateKey, number | null>;
};

export type AccountAnalyticsTimelinePoint = {
  capturedAt: string;
  value: number | null;
  sampleSize: number;
};

export type AccountAnalyticsData = {
  account: SafeAccountSummary;
  analyticsDegraded: boolean;
  audienceHistory: Array<{ capturedAt: string; value: number | null }>;
  channelWatchTimeHistory?: Array<{ capturedAt: string; value: number | null }>;
  items: SafeContentItem[];
  history: AccountAnalyticsRateObservation[];
  engagementTimelinePoints?: AccountAnalyticsTimelinePoint[];
};

export type ObservationWindow = {
  from: string | null;
  to: string | null;
};

export type AccountAnalyticsResponse = {
  account: {
    id: string;
    provider: string;
    displayName: string;
    followerCount: number | null;
    status: string;
    lastSuccessfulSync: string | null;
    lastAttemptedSync: string | null;
    errorCategory: string | null;
    errorMessage: string | null;
    analyticsDegraded: boolean;
  };
  range: AccountAnalyticsRangeEcho;
  capabilities: ProviderCapabilities;
  audience: {
    label: string;
    current: number | null;
    available: boolean;
    history: Array<{ capturedAt: string; value: number | null }>;
    observationWindow: ObservationWindow;
    sampleSize: number;
  } | null;
  channelWatchTime?: {
    label: string;
    current: number | null;
    available: boolean;
    history: Array<{ capturedAt: string; value: number | null }>;
    observationWindow: ObservationWindow;
    sampleSize: number;
  } | null;
  summary: {
    shortFormCount: number;
    longFormCount?: number;
    longForm?: {
      views: number | null;
      watchTimeMinutes: number | null;
      subscribersGained: number | null;
    };
    rates: Partial<Record<OverviewRateKey, {
      median: number | null;
      mean: number | null;
      sampleSize: number;
      observationWindow: ObservationWindow;
    }>>;
  };
  engagementTimeline: {
    points: Array<{ capturedAt: string; value: number | null; sampleSize: number }>;
    observationWindow: ObservationWindow;
    sampleSize: number;
    state: "ready" | "collecting" | "suppressed";
  };
  topContent: OverviewTopContent[];
};

export type AccountAnalyticsQueryErrorCode = "date_invalid" | "date_range_reversed";

export class AccountAnalyticsQueryError extends Error {
  constructor(
    readonly code: AccountAnalyticsQueryErrorCode,
    readonly field: string,
  ) {
    super(code);
    this.name = "AccountAnalyticsQueryError";
  }
}

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseStrictIsoDate(value: string): Date | null {
  const match = ISO_DATE_PATTERN.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return date;
}

export function parseAccountAnalyticsRange(raw: unknown): AccountAnalyticsDateRange {
  const value = typeof raw === "object" && raw !== null ? raw as Record<string, unknown> : {};
  const from = value.from;
  const to = value.to;
  if (from !== undefined && typeof from !== "string") {
    throw new AccountAnalyticsQueryError("date_invalid", "from");
  }
  if (to !== undefined && typeof to !== "string") {
    throw new AccountAnalyticsQueryError("date_invalid", "to");
  }

  const fromDate = from === undefined ? null : parseStrictIsoDate(from);
  const toDate = to === undefined ? null : parseStrictIsoDate(to);
  if (from !== undefined && !fromDate) throw new AccountAnalyticsQueryError("date_invalid", "from");
  if (to !== undefined && !toDate) throw new AccountAnalyticsQueryError("date_invalid", "to");
  if (fromDate && toDate && toDate < fromDate) {
    throw new AccountAnalyticsQueryError("date_range_reversed", "to");
  }

  return {
    from: fromDate,
    toExclusive: toDate
      ? new Date(Date.UTC(toDate.getUTCFullYear(), toDate.getUTCMonth(), toDate.getUTCDate() + 1))
      : null,
    fromDate: from === undefined ? null : from,
    toDate: to === undefined ? null : to,
  };
}

export function buildAccountAnalytics(input: {
  data: AccountAnalyticsData;
  capabilities: ProviderCapabilities;
  range: AccountAnalyticsRangeEcho;
}): AccountAnalyticsResponse {
  const { data, capabilities, range } = input;
  const shortFormItems = data.items.filter((item) => item.classificationStatus === "short");
  const longFormItems = data.items.filter((item) => item.classificationStatus === "not_short");
  const engagementAvailable = capabilities.metrics.engagementRate?.available === true;
  const rateValues = (key: OverviewRateKey) => shortFormItems.map((item) => rateValueOf(item, key));

  const rates: AccountAnalyticsResponse["summary"]["rates"] = {};
  for (const key of RATE_KEYS) {
    if (capabilities.metrics[key]?.available !== true) continue;
    const values = rateValues(key);
    rates[key] = {
      median: median(values),
      mean: mean(values),
      sampleSize: values.filter((value) => value !== null).length,
      observationWindow: observationWindow(
        shortFormItems
          .map((item, index) => ({ capturedAt: item.lastSyncedAt, value: values[index] ?? null }))
          .filter((point): point is { capturedAt: string; value: number } =>
            point.capturedAt !== null && point.value !== null,
          ),
      ),
    };
  }

  const timelinePoints = engagementAvailable
    ? data.engagementTimelinePoints
      ? [...data.engagementTimelinePoints].sort(
        (left, right) => new Date(left.capturedAt).getTime() - new Date(right.capturedAt).getTime(),
      )
      : (() => {
        const grouped = new Map<string, Array<number | null>>();
        for (const observation of data.history) {
          const values = grouped.get(observation.capturedAt) ?? [];
          values.push(observation.values.engagementRate ?? null);
          grouped.set(observation.capturedAt, values);
        }
        return [...grouped.entries()]
          .sort(([left], [right]) => new Date(left).getTime() - new Date(right).getTime())
          .map(([capturedAt, values]) => ({
            capturedAt,
            value: median(values),
            sampleSize: values.filter((value) => value !== null).length,
          }));
      })()
    : [];
  const nonNullTimelinePoints = timelinePoints.filter((point) => point.value !== null);

  let audience: AccountAnalyticsResponse["audience"] = null;
  if (capabilities.accountMetrics?.audience?.available === true) {
    const history = [...data.audienceHistory].sort(
      (left, right) => new Date(left.capturedAt).getTime() - new Date(right.capturedAt).getTime(),
    );
    audience = {
      label: capabilities.accountMetrics.audience.label,
      current: data.account.followerCount ?? null,
      available: true,
      history,
      observationWindow: observationWindow(history.filter((point): point is { capturedAt: string; value: number } => point.value !== null)),
      sampleSize: history.filter((point) => point.value !== null).length,
    };
  }
  const channelWatchTimeHistory = [...(data.channelWatchTimeHistory ?? [])].sort(
    (left, right) => new Date(left.capturedAt).getTime() - new Date(right.capturedAt).getTime(),
  );
  const channelWatchTime = capabilities.accountMetrics?.channelWatchTime?.available === true
    ? {
      label: capabilities.accountMetrics.channelWatchTime.label,
      current: channelWatchTimeHistory.at(-1)?.value ?? null,
      available: true,
      history: channelWatchTimeHistory,
      observationWindow: observationWindow(channelWatchTimeHistory.filter((point): point is { capturedAt: string; value: number } => point.value !== null)),
      sampleSize: channelWatchTimeHistory.filter((point) => point.value !== null).length,
    }
    : null;

  const account = data.account;
  const topContent = data.items
    .map((item) => ({
      item,
      nativeViews: item.metrics.views ?? null,
    }))
    .sort((left, right) => {
      if (left.nativeViews === null && right.nativeViews !== null) return 1;
      if (left.nativeViews !== null && right.nativeViews === null) return -1;
      if (left.nativeViews !== null && right.nativeViews !== null && left.nativeViews !== right.nativeViews) {
        return right.nativeViews - left.nativeViews;
      }
      return left.item.id.localeCompare(right.item.id);
    })
    .slice(0, 5)
    .map(({ item, nativeViews }) => ({
      id: item.id,
      accountId: item.accountId,
      accountName: account.displayName,
      provider: item.provider,
      title: item.title,
      thumbnailUrl: item.thumbnailUrl,
      publishedAt: item.publishedAt,
      nativeViews,
      percentileRank: null,
      status: item.status,
    }));

  return {
    account: {
      id: account.id,
      provider: account.provider,
      displayName: account.displayName,
      followerCount: account.followerCount ?? null,
      status: account.status,
      lastSuccessfulSync: account.lastSuccessfulSync ?? null,
      lastAttemptedSync: account.lastAttemptedSync ?? null,
      errorCategory: account.errorCategory ?? null,
      errorMessage: account.errorMessage ?? null,
      analyticsDegraded: data.analyticsDegraded,
    },
    range,
    capabilities,
    audience,
    channelWatchTime,
    summary: {
      shortFormCount: shortFormItems.length,
      longFormCount: longFormItems.length,
      longForm: {
        views: sumOrNull(longFormItems.map((item) => item.metrics.views ?? null)),
        watchTimeMinutes: sumOrNull(longFormItems.map((item) => item.metrics.watchTimeMinutes ?? null)),
        subscribersGained: sumOrNull(longFormItems.map((item) => item.metrics.followersGained ?? null)),
      },
      rates,
    },
    engagementTimeline: {
      points: timelinePoints,
      observationWindow: engagementAvailable
        ? observationWindow(
          nonNullTimelinePoints.map((point) => ({
            capturedAt: point.capturedAt,
            value: point.value as number,
          })),
        )
        : { from: null, to: null },
      sampleSize: timelinePoints.reduce((total, point) => total + point.sampleSize, 0),
      state: !engagementAvailable || account.status === "stale"
        ? "suppressed"
        : nonNullTimelinePoints.length >= 2 ? "ready" : "collecting",
    },
    topContent,
  };
}

function sumOrNull(values: Array<number | null>): number | null {
  const available = values.filter((value): value is number => value !== null);
  return available.length === 0 ? null : available.reduce((total, value) => total + value, 0);
}

function rateValueOf(item: SafeContentItem, key: OverviewRateKey): number | null {
  if (key === "averageViewedPercentage") return item.metrics[key] ?? null;
  return item.derived[key] ?? null;
}

function observationWindow(points: Array<{ capturedAt: string; value: number }>): ObservationWindow {
  if (points.length === 0) return { from: null, to: null };
  const timestamps = points.map((point) => point.capturedAt).sort();
  return { from: timestamps[0]!, to: timestamps[timestamps.length - 1]! };
}
