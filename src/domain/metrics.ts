export type MetricDerivationInput = {
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  publishedAt: Date | null;
  now?: Date;
};

export type DerivedMetrics = {
  engagementRate: number | null;
  engagementRateInputs: string[];
  engagementRateDenominator: string | null;
  viewsPerDay: number | null;
  likesPerThousandViews: number | null;
};

const DAY_MS = 24 * 60 * 60 * 1000;

export function deriveMetrics(input: MetricDerivationInput): DerivedMetrics {
  const candidates: Array<[string, number | null]> = [
    ["likes", input.likes],
    ["comments", input.comments],
    ["shares", input.shares],
  ];
  const available = candidates.filter(
    (entry): entry is [string, number] => entry[1] !== null,
  );

  const canDivide = input.views !== null && input.views > 0;
  const engagementRate =
    canDivide && available.length > 0
      ? available.reduce((total, entry) => total + entry[1], 0) / (input.views as number)
      : null;
  const likesPerThousandViews =
    canDivide && input.likes !== null ? (input.likes / (input.views as number)) * 1000 : null;

  let viewsPerDay: number | null = null;
  if (input.views !== null && input.views >= 0 && input.publishedAt !== null) {
    const ageInDays = Math.max(
      1,
      ((input.now ?? new Date()).getTime() - input.publishedAt.getTime()) / DAY_MS,
    );
    viewsPerDay = input.views / ageInDays;
  }

  return {
    engagementRate,
    engagementRateInputs: engagementRate === null ? [] : available.map((entry) => entry[0]),
    engagementRateDenominator: engagementRate === null ? null : "views",
    viewsPerDay,
    likesPerThousandViews,
  };
}

export function computeStayShare(
  engagedViews: number | null,
  views: number | null,
): number | null {
  if (views == null || views <= 0 || engagedViews == null) return null;
  return engagedViews / views;
}
