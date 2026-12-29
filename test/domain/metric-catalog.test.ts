import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  COUNT_KEYS,
  METRIC_CATALOG,
  METRIC_KEYS,
  type OverviewCountMetricId,
  displayLabel,
  isMetricId,
  metricDefinition,
} from "../../src/domain/metric-catalog.js";

describe("metric catalog", () => {
  it("defines every metric the snapshot schema stores", () => {
    for (const id of [
      "views",
      "likes",
      "comments",
      "shares",
      "watchTimeMinutes",
      "averageWatchTimeSeconds",
      "averageViewedPercentage",
      "followersGained",
      "engagedViews",
      "engagementRate",
      "viewsPerDay",
      "likesPerThousandViews",
      "posts",
      "saves",
      "reach",
    ]) {
      expect(isMetricId(id)).toBe(true);
    }
  });

  it("defines the metrics only Instagram supplies as native counts", () => {
    expect(metricDefinition("saves").unit).toBe("count");
    expect(metricDefinition("saves").comparability).toBe("native");
    expect(metricDefinition("reach").unit).toBe("count");
    expect(metricDefinition("reach").comparability).toBe("native");
    expect(displayLabel("saves", "Instagram")).toBe("Instagram saves");
    expect(displayLabel("reach", "Instagram")).toBe("Instagram reach");
  });

  it("gives every definition a non-empty label and semantics", () => {
    for (const [id, definition] of Object.entries(METRIC_CATALOG)) {
      expect(definition.id).toBe(id);
      expect(definition.label.length).toBeGreaterThan(0);
      expect(definition.semantics.length).toBeGreaterThan(0);
    }
  });

  it("marks raw counts native and ratios normalized", () => {
    expect(metricDefinition("views").comparability).toBe("native");
    expect(metricDefinition("likes").comparability).toBe("native");
    expect(metricDefinition("engagementRate").comparability).toBe("normalized");
    expect(metricDefinition("averageViewedPercentage").comparability).toBe("normalized");
    expect(metricDefinition("stayShare").comparability).toBe("normalized");
  });

  it("classifies every definition by how its value is produced", () => {
    const expectedKinds = {
      views: "content",
      likes: "content",
      comments: "content",
      shares: "content",
      saves: "content",
      reach: "content",
      watchTimeMinutes: "content",
      averageWatchTimeSeconds: "content",
      averageViewedPercentage: "content",
      followersGained: "content",
      engagementRate: "derived",
      viewsPerDay: "derived",
      likesPerThousandViews: "derived",
      posts: "aggregate",
    } as const;

    for (const [id, kind] of Object.entries(expectedKinds)) {
      expect(METRIC_CATALOG[id]?.kind).toBe(kind);
    }
  });

  it("derives read-path key sets from catalog definitions", () => {
    const definitions = Object.values(METRIC_CATALOG);

    expect(METRIC_KEYS).toEqual(
      definitions.filter((definition) => definition.kind === "content").map((definition) => definition.id),
    );
    expect(COUNT_KEYS).toEqual(
      definitions
        .filter((definition) => definition.overviewCount)
        .map((definition) => definition.id),
    );
  });

  it("marks every metric included in the platform count summary", () => {
    const expectedCountMetrics = new Set([
      "views",
      "likes",
      "comments",
      "shares",
      "saves",
      "reach",
      "watchTimeMinutes",
      "followersGained",
      "posts",
    ]);

    for (const [id, definition] of Object.entries(METRIC_CATALOG)) {
      expect(definition.overviewCount).toBe(expectedCountMetrics.has(id));
    }
  });

  it("types every overview count selector, including non-count units", () => {
    const watchTimeKey: OverviewCountMetricId = "watchTimeMinutes";

    expect(COUNT_KEYS).toContain(watchTimeKey);
  });

  it("prefixes native metrics with the platform and leaves normalized ones alone", () => {
    expect(displayLabel("views", "YouTube")).toBe("YouTube views");
    expect(displayLabel("engagementRate", "YouTube")).toBe("Engagement rate");
  });

  it("rejects an unknown id", () => {
    expect(isMetricId("impressions")).toBe(false);
  });

  it("defines every metric the TikTok adapter reports a capability for", async () => {
    const { TikTokAdapter } = await import("../../src/providers/tiktok/adapter.js");
    const capabilities = new TikTokAdapter(
      {} as never,
    ).describeCapabilities();

    for (const id of Object.keys(capabilities.metrics)) {
      expect(isMetricId(id)).toBe(true);
    }
  });

  it("notes that engagedViews and stayShare were verified against YouTube Studio", () => {
    expect(metricDefinition("engagedViews").semantics).toContain("stayed to watch");
    expect(metricDefinition("engagedViews").semantics).not.toMatch(/assumed|not yet checked/i);
    expect(metricDefinition("stayShare").semantics).toContain("stayed to watch");
    expect(metricDefinition("stayShare").semantics).toContain("engaged views divided by views");
  });

  it("imports nothing server-side, so it is safe for the client bundle", () => {
    const source = readFileSync(
      join(process.cwd(), "src/domain/metric-catalog.ts"),
      "utf8",
    );
    expect(source).not.toMatch(/from "node:/);
    expect(source).not.toMatch(/from "\.\.\/db\//);
    expect(source).not.toMatch(/from "fastify"/);
    expect(source).not.toMatch(/from "drizzle/);
  });
});
