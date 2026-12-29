import { describe, expect, it } from "vitest";

import {
  formatCompact,
  formatDurationSeconds,
  formatMetricByKey,
  formatPercent,
  formatPercentile,
  formatRateDelta,
  providerDisplayName,
} from "../../web/format.js";

describe("unit-aware display formatters", () => {
  it("formats engagement rate ratios as percentages instead of rounding to 0.1", () => {
    expect(formatMetricByKey("engagementRate", 0.058)).toBe("5.8%");
    expect(formatMetricByKey("engagementRate", 0.092)).toBe("9.2%");
    expect(formatMetricByKey("engagementRate", 0.071)).toBe("7.1%");
    expect(formatMetricByKey("engagementRate", 0)).toBe("0.0%");
    expect(formatMetricByKey("engagementRate", null)).toBe("—");
  });

  it("formats average viewed percentage, watch time, duration, velocity, and rank with units", () => {
    expect(formatMetricByKey("averageViewedPercentage", 74.2)).toBe("74.2%");
    expect(formatMetricByKey("watchTimeMinutes", 10820)).toBe("10,820 min");
    expect(formatMetricByKey("averageWatchTimeSeconds", 32.7)).toBe("32.7s");
    expect(formatMetricByKey("viewsPerDay", 15701.7)).toBe("15,702/d");
    expect(formatMetricByKey("viewsPerDay", 29.6)).toBe("29.6/d");
    expect(formatMetricByKey("likesPerThousandViews", 54.2)).toBe("54.2 / 1k");
    expect(formatPercentile(92.4)).toBe("P92");
    expect(formatDurationSeconds(47)).toBe("47s");
    expect(formatDurationSeconds(135)).toBe("2m 15s");
  });

  it("formats percentage deltas and compact counts cleanly", () => {
    expect(formatRateDelta("engagementRate", 0.004)).toBe("+0.4%");
    expect(formatRateDelta("engagementRate", -0.002)).toBe("−0.2%");
    expect(formatRateDelta("stayShare", 0.007)).toBe("+0.7%");
    expect(formatRateDelta("averageViewedPercentage", -22.1)).toBe("−22.1%");
    expect(formatRateDelta("averageViewedPercentage", 1.5)).toBe("+1.5%");
    expect(formatRateDelta("viewsPerDay", 145.6)).toBe("+146/d");
    expect(formatCompact(14820)).toBe("14.8k");
    expect(formatCompact(1_250_000)).toBe("1.3M");
    expect(formatPercent(0.125, { isRatio: true })).toBe("12.5%");
  });

  it("normalizes provider display names consistently", () => {
    expect(providerDisplayName("youtube")).toBe("YouTube");
    expect(providerDisplayName("tiktok")).toBe("TikTok");
    expect(providerDisplayName("instagram")).toBe("Instagram");
    expect(providerDisplayName("mystery")).toBe("mystery");
  });
});
