const PROVIDER_NAMES: Record<string, string> = {
  youtube: "YouTube",
  tiktok: "TikTok",
  instagram: "Instagram",
};

const PROVIDER_COLORS: Record<string, string> = {
  youtube: "var(--provider-youtube, #EF4444)",
  tiktok: "var(--provider-tiktok, #2DD4BF)",
  instagram: "var(--provider-instagram, #E879F9)",
};

export function providerDisplayName(provider: string): string {
  const normalized = provider.trim().toLowerCase();
  if (!normalized) return "Unknown";
  return PROVIDER_NAMES[normalized] ?? provider.trim();
}

export function providerColor(provider: string): string {
  return PROVIDER_COLORS[provider.trim().toLowerCase()] ?? "var(--provider-unknown, #8B96A8)";
}

export function formatMetric(value: number | null | undefined): string {
  return value === null || value === undefined
    ? "—"
    : value.toLocaleString("en-US", { maximumFractionDigits: 1 });
}

export function formatInteger(value: number | null | undefined): string {
  return value === null || value === undefined
    ? "—"
    : Math.round(value).toLocaleString("en-US");
}

export function formatCompact(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return Math.round(value).toLocaleString("en-US");
}

export function formatPercent(value: number | null | undefined, options?: { isRatio?: boolean }): string {
  if (value === null || value === undefined) return "—";
  const pct = options?.isRatio ? value * 100 : value;
  return `${pct.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
}

export function formatRate(value: number | null | undefined, suffix = ""): string {
  if (value === null || value === undefined) return "—";
  const formatted = Math.abs(value) >= 100
    ? Math.round(value).toLocaleString("en-US")
    : value.toLocaleString("en-US", { maximumFractionDigits: 1 });
  return suffix ? `${formatted}${suffix}` : formatted;
}

export function formatDurationSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "—";
  const rounded = Math.round(seconds);
  if (rounded < 60) return `${rounded}s`;
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

export function formatWatchMinutes(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined) return "—";
  return `${formatInteger(minutes)} min`;
}

export function formatPercentile(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return `P${Math.round(value)}`;
}

export function formatMetricByKey(key: string, value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  if (key === "engagementRate" || key === "stayShare") {
    return formatPercent(value, { isRatio: true });
  }
  if (key === "averageViewedPercentage") {
    return formatPercent(value, { isRatio: false });
  }
  if (key === "viewsPerDay") {
    return formatRate(value, "/d");
  }
  if (key === "likesPerThousandViews") {
    return `${formatRate(value)} / 1k`;
  }
  if (key === "watchTimeMinutes") {
    return formatWatchMinutes(value);
  }
  if (key === "averageWatchTimeSeconds") {
    return `${value.toLocaleString("en-US", { maximumFractionDigits: 1 })}s`;
  }
  if (key === "percentileRank") {
    return formatPercentile(value);
  }
  return formatInteger(value);
}

export function formatRateDelta(key: string, value: number | null): string {
  if (value === null) return "—";
  const sign = value > 0 ? "+" : value < 0 ? "−" : "";
  const abs = Math.abs(value);
  if (abs === 0) return "0";
  if (key === "engagementRate" || key === "stayShare") {
    return `${sign}${(abs * 100).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
  }
  if (key === "averageViewedPercentage") {
    return `${sign}${abs.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
  }
  if (key === "viewsPerDay") {
    return `${sign}${formatRate(abs, "/d")}`;
  }
  return `${sign}${formatRate(abs)}`;
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function formatShortDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function formatRelativeSync(value: string | null | undefined, now = new Date()): string {
  if (!value) return "Never synced";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Never synced";
  const diffMs = now.getTime() - date.getTime();
  if (diffMs < 0) return formatShortDate(value);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return mins <= 1 ? "Just now" : `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 14) return `${days}d ago`;
  return formatShortDate(value);
}
