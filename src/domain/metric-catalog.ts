export type MetricUnit = "count" | "percent" | "seconds" | "minutes" | "rate";

export type MetricComparability = "native" | "normalized";

export type MetricKind = "content" | "derived" | "aggregate";

export type MetricDefinition = {
  id: string;
  label: string;
  unit: MetricUnit;
  comparability: MetricComparability;
  kind: MetricKind;
  overviewCount: boolean;
  semantics: string;
};

const definitions = {
  views: {
    id: "views",
    label: "Views",
    unit: "count",
    comparability: "native",
    kind: "content",
    overviewCount: true,
    semantics: "Current public view counter. A view is defined by the platform and is not equivalent across platforms.",
  },
  likes: {
    id: "likes",
    label: "Likes",
    unit: "count",
    comparability: "native",
    kind: "content",
    overviewCount: true,
    semantics: "Current public like counter.",
  },
  comments: {
    id: "comments",
    label: "Comments",
    unit: "count",
    comparability: "native",
    kind: "content",
    overviewCount: true,
    semantics: "Current public comment counter.",
  },
  shares: {
    id: "shares",
    label: "Shares",
    unit: "count",
    comparability: "native",
    kind: "content",
    overviewCount: true,
    semantics: "Times viewers shared the item, as reported by the owner-only analytics API.",
  },
  saves: {
    id: "saves",
    label: "Saves",
    unit: "count",
    comparability: "native",
    kind: "content",
    overviewCount: true,
    semantics:
      "Times viewers saved the item for later. Reported by Instagram only; YouTube and TikTok expose no equivalent.",
  },
  reach: {
    id: "reach",
    label: "Reach",
    unit: "count",
    comparability: "native",
    kind: "content",
    overviewCount: true,
    semantics:
      "Unique accounts that saw the item, which is not the same as views and must never be compared against them. Reported by Instagram only.",
  },
  watchTimeMinutes: {
    id: "watchTimeMinutes",
    label: "Watch time",
    unit: "minutes",
    comparability: "native",
    kind: "content",
    overviewCount: true,
    semantics: "Estimated minutes watched. Counting rules differ by platform.",
  },
  averageWatchTimeSeconds: {
    id: "averageWatchTimeSeconds",
    label: "Average watch time",
    unit: "seconds",
    comparability: "native",
    kind: "content",
    overviewCount: false,
    semantics: "Average seconds watched per view.",
  },
  averageViewedPercentage: {
    id: "averageViewedPercentage",
    label: "Average viewed",
    unit: "percent",
    comparability: "normalized",
    kind: "content",
    overviewCount: false,
    semantics: "Average share of the item watched per view. A ratio, so it is comparable across platforms.",
  },
  followersGained: {
    id: "followersGained",
    label: "Followers gained",
    unit: "count",
    comparability: "native",
    kind: "content",
    overviewCount: true,
    semantics: "Followers or subscribers gained that the platform attributes to this item.",
  },
  engagementRate: {
    id: "engagementRate",
    label: "Engagement rate",
    unit: "rate",
    comparability: "normalized",
    kind: "derived",
    overviewCount: false,
    semantics: "Available interactions divided by views. The denominator is stated wherever the value is shown.",
  },
  viewsPerDay: {
    id: "viewsPerDay",
    label: "Views / day",
    unit: "rate",
    comparability: "normalized",
    kind: "derived",
    overviewCount: false,
    semantics: "Views divided by days since publication, with the divisor floored at one day.",
  },
  likesPerThousandViews: {
    id: "likesPerThousandViews",
    label: "Likes / 1k views",
    unit: "rate",
    comparability: "normalized",
    kind: "derived",
    overviewCount: false,
    semantics: "Likes divided by views, scaled to a per-thousand-views rate. A ratio, so it is comparable across platforms.",
  },
  posts: {
    id: "posts",
    label: "Posts",
    unit: "count",
    comparability: "native",
    kind: "aggregate",
    overviewCount: true,
    semantics: "Count of published items in the window. What counts as a post is defined by the platform.",
  },
  engagedViews: {
    id: "engagedViews",
    label: "Engaged views",
    unit: "count",
    comparability: "native",
    kind: "content",
    overviewCount: false,
    semantics:
      "Views where the viewer kept watching instead of swiping away, from the owner-only YouTube Analytics engagedViews metric. Verified against YouTube Studio's 'stayed to watch' figure.",
  },
  stayShare: {
    id: "stayShare",
    label: "Stay share",
    unit: "rate",
    comparability: "normalized",
    kind: "derived",
    overviewCount: false,
    semantics:
      "Share of viewers who kept watching instead of swiping away: engaged views divided by views. Verified against YouTube Studio's 'stayed to watch' figure. Blank when views is zero or engaged views is missing.",
  },
} as const satisfies Record<string, MetricDefinition>;

export const METRIC_CATALOG: Record<string, MetricDefinition> = definitions;

export type MetricId = keyof typeof definitions;

type MetricIdOfKind<Kind extends MetricKind> = {
  [Id in MetricId]: (typeof definitions)[Id]["kind"] extends Kind ? Id : never;
}[MetricId];

export type ContentMetricId = MetricIdOfKind<"content">;
export type OverviewCountMetricId = {
  [Id in MetricId]: (typeof definitions)[Id]["overviewCount"] extends true ? Id : never;
}[MetricId];

export const METRIC_KEYS = Object.values(METRIC_CATALOG)
  .filter((definition) => definition.kind === "content")
  .map((definition) => definition.id) as readonly ContentMetricId[];

export const COUNT_KEYS = Object.values(METRIC_CATALOG)
  .filter((definition) => definition.overviewCount)
  .map((definition) => definition.id) as readonly OverviewCountMetricId[];

export function isMetricId(value: string): value is MetricId {
  return Object.prototype.hasOwnProperty.call(definitions, value);
}

export function metricDefinition(id: MetricId): MetricDefinition {
  return definitions[id];
}

export function displayLabel(id: MetricId, platformLabel: string): string {
  const definition = definitions[id];
  if (definition.comparability === "normalized") return definition.label;
  return `${platformLabel} ${definition.label.toLowerCase()}`;
}
