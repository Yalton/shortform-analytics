import { describe, expect, it, vi } from "vitest";

import type { DashboardCapabilities, LeaderboardItem } from "../../web/components/ContentTable.js";
import { buildLeaderboardCsv, downloadCsv } from "../../web/csv.js";

const item: LeaderboardItem = {
  id: "content-1",
  accountId: "account-1",
  title: '=SUM(1,1), "quoted"\nnext',
  provider: "youtube",
  contentType: "short",
  classificationStatus: "short",
  permalink: "https://youtube.example/content-1",
  thumbnailUrl: null,
  publishedAt: "2026-08-29T00:00:00.000Z",
  metrics: { views: 0, averageViewedPercentage: null },
  availability: { views: true, averageViewedPercentage: false },
  derived: {
    engagementRate: null,
    engagementRateInputs: [],
    engagementRateDenominator: null,
    viewsPerDay: 12,
    likesPerThousandViews: null,
    percentileRank: 0,
    growthSincePrevious: null,
  },
  status: "healthy",
  lastSyncedAt: "2026-08-30T00:00:00.000Z",
};

const capabilities: DashboardCapabilities = {
  youtube: {
    contentTypes: ["short"],
    metrics: {
      views: { label: "YouTube views", available: true, semantics: "public counter" },
      engagementRate: { label: "Engagement rate", available: true, semantics: "interactions over views" },
      averageViewedPercentage: { label: "Average viewed", available: true, semantics: "share watched" },
      viewsPerDay: { label: "Views / day", available: true, semantics: "views over age" },
    },
  },
};

describe("leaderboard CSV export", () => {
  it("escapes cells and preserves zero versus empty metric values", () => {
    const csv = buildLeaderboardCsv([item], capabilities, [
      { id: "account-1", provider: "youtube", displayName: "=Account" },
    ]);

    expect(csv.split("\r\n")[0]).toBe(
      "Content ID,Account,Account ID,Title,Permalink,Platform,Content Type,Classification,Published,Status,Last synced,YouTube views,Engagement rate,Average viewed,Views / day,Global directional view percentile",
    );
    expect(csv).toContain('"\'=SUM(1,1), ""quoted""\nnext"');
    expect(csv).toContain(",\'=Account,account-1,");
    expect(csv).toContain(",0,,,12,0\r\n");
  });

  it("creates and revokes a browser download with the requested filename", () => {
    const anchor = {
      href: "",
      download: "",
      hidden: false,
      click: vi.fn(),
      remove: vi.fn(),
    } as unknown as HTMLAnchorElement;
    const ownerDocument = {
      createElement: vi.fn(() => anchor),
      body: { appendChild: vi.fn() },
    } as unknown as Document;
    const url = {
      createObjectURL: vi.fn(() => "blob:csv"),
      revokeObjectURL: vi.fn(),
    } as unknown as Pick<typeof URL, "createObjectURL" | "revokeObjectURL">;

    downloadCsv("shortform-leaderboard.csv", "Content ID\r\ncontent-1\r\n", { document: ownerDocument, url });

    expect(anchor.download).toBe("shortform-leaderboard.csv");
    expect(anchor.href).toBe("blob:csv");
    expect(anchor.click).toHaveBeenCalledOnce();
    expect(anchor.remove).toHaveBeenCalledOnce();
    expect(url.createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    expect(url.revokeObjectURL).toHaveBeenCalledWith("blob:csv");
  });
});
