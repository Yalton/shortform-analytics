// @vitest-environment jsdom

import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { formatDate } from "../../web/format.js";
import { OverviewView, type PlatformOverview } from "../../web/views/Overview.js";

const contentDetail = {
  id: "top-content-1",
  accountId: "yt-1",
  title: "First short",
  provider: "youtube",
  contentType: "short",
  classificationStatus: "short",
  permalink: null,
  thumbnailUrl: null,
  durationSeconds: 30,
  publishedAt: "2026-08-30T00:00:00.000Z",
  firstSeenAt: "2026-08-29T00:00:00.000Z",
  lastMetadataSyncAt: "2026-08-30T00:00:00.000Z",
  account: {
    id: "yt-1",
    provider: "youtube",
    displayName: "Studio Channel",
    status: "healthy",
    errorCategory: null,
    errorMessage: null,
    lastSuccessfulSync: "2026-08-30T00:00:00.000Z",
    lastAttemptedSync: "2026-08-30T00:00:00.000Z",
  },
  snapshots: [],
};

const platform: PlatformOverview = {
  provider: "youtube",
  accountCount: 1,
  shortFormCount: 33,
  rates: {
    engagementRate: { median: 0.042, mean: 0.05, sincePrevious: { value: 0.002, reason: null }, sevenDay: { value: null, reason: "insufficient_history" } },
    averageViewedPercentage: { median: 66.1, mean: 64, sincePrevious: { value: null, reason: "insufficient_history" }, sevenDay: { value: null, reason: "insufficient_history" } },
    viewsPerDay: { median: 20, mean: 1010, sincePrevious: { value: null, reason: "insufficient_history" }, sevenDay: { value: null, reason: "insufficient_history" } },
    likesPerThousandViews: { median: 36, mean: 40, sincePrevious: { value: null, reason: "insufficient_history" }, sevenDay: { value: null, reason: "insufficient_history" } },
  },
  counts: { views: 37803, likes: 1364, comments: 40, shares: 187, watchTimeMinutes: 23723, followersGained: 26, posts: 33 },
  status: "healthy",
  lastSuccessfulSync: "2026-08-29T00:00:00.000Z",
  analyticsDegraded: false,
};

describe("overview view", () => {
  it("renders five mixed-provider top-content rows with safe native views and labels", () => {
    const providers = ["youtube", "tiktok", "instagram", "mystery", "youtube", "tiktok"];
    const accountNames = ["YouTube channel", "TikTok account", "Instagram account", "Mystery account", "YouTube channel", "TikTok account"];
    const topContent = Array.from({ length: 6 }, (_, index) => ({
      id: `content-${index + 1}`,
      accountId: index % 2 === 0 ? "yt-1" : "ig-1",
      accountName: accountNames[index]!,
      provider: providers[index]!,
      title: `Top short ${index + 1}`,
      thumbnailUrl: null,
      publishedAt: index === 0 ? "2026-08-30T00:00:00.000Z" : null,
      nativeViews: index === 0 ? null : index === 1 ? 0 : index * 100,
      percentileRank: 100 - index,
      status: "healthy",
    }));

    const loadDetail = vi.fn(async () => contentDetail);
    render(<OverviewView platforms={[]} topContent={topContent} loadDetail={loadDetail} />);

    expect(screen.getByRole("heading", { name: /top content/i })).toBeInTheDocument();
    const rows = Array.from(document.querySelectorAll<HTMLElement>(".top-content-table tbody tr"));
    expect(rows).toHaveLength(5);
    expect(rows.map((row) => row.querySelector(".content-title-text")?.textContent)).toEqual([
      "Top short 1", "Top short 2", "Top short 3", "Top short 4", "Top short 5",
    ]);
    expect(screen.getAllByRole("button", { name: /view details for/i })).toHaveLength(5);
    expect(screen.getAllByText("YouTube views")).toHaveLength(2);
    expect(screen.getByText("TikTok views")).toBeInTheDocument();
    expect(screen.getByText("Instagram views")).toBeInTheDocument();
    expect(screen.getByText("mystery views")).toBeInTheDocument();
    expect(screen.getByText(formatDate("2026-08-30T00:00:00.000Z"))).toBeInTheDocument();
    expect(within(rows[0]!).getByText("—")).toBeInTheDocument();
    expect(within(rows[1]!).getByText("0")).toBeInTheDocument();
    expect(screen.queryByText("Top short 6")).not.toBeInTheDocument();
  });

  it("shows nonhealthy top-content statuses without cluttering healthy rows", () => {
    render(
      <OverviewView
        platforms={[]}
        topContent={[
          { id: "stale-content", accountId: "yt-1", accountName: "Studio Channel", provider: "youtube", title: "Stale short", thumbnailUrl: null, publishedAt: null, nativeViews: 10, percentileRank: 80, status: "stale" },
          { id: "degraded-content", accountId: "tt-1", accountName: "TikTok account", provider: "tiktok", title: "Degraded short", thumbnailUrl: null, publishedAt: null, nativeViews: 5, percentileRank: 70, status: "degraded" },
        ]}
      />,
    );

    const staleRow = screen.getByText("Stale short").closest("tr");
    const degradedRow = screen.getByText("Degraded short").closest("tr");
    expect(staleRow).not.toBeNull();
    expect(degradedRow).not.toBeNull();
    expect(within(staleRow!).getByText("stale")).toHaveClass("status-tag", "stale");
    expect(within(degradedRow!).getByText("degraded")).toHaveClass("status-tag", "degraded");
  });

  it("opens the slide-over content detail drawer for a selected top-content item", async () => {
    const loadDetail = vi.fn(async (contentId: string) => {
      expect(contentId).toBe("top-content-1");
      return contentDetail;
    });

    render(
      <OverviewView
        platforms={[]}
        topContent={[{
          id: "top-content-1", accountId: "yt-1", accountName: "Studio Channel", provider: "youtube", title: "First short",
          thumbnailUrl: null, publishedAt: "2026-08-30T00:00:00.000Z", nativeViews: 10, percentileRank: 100, status: "healthy",
        }]}
        capabilities={{}}
        loadDetail={loadDetail}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "View details for First short" }));

    expect(loadDetail).toHaveBeenCalledWith("top-content-1");
    const dialog = await screen.findByRole("dialog", {}, { timeout: 5000 });
    expect(await within(dialog).findByRole("heading", { name: "First short" }, { timeout: 5000 })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /close content inspector/i }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows a detail error in the drawer and retries", async () => {
    let calls = 0;
    const loadDetail = async () => {
      calls += 1;
      if (calls === 1) throw new Error("Temporary detail failure.");
      return contentDetail;
    };

    render(
      <OverviewView
        platforms={[]}
        topContent={[{
          id: "top-content-1", accountId: "yt-1", accountName: "Studio Channel", provider: "youtube", title: "First short",
          thumbnailUrl: null, publishedAt: "2026-08-30T00:00:00.000Z", nativeViews: 10, percentileRank: 100, status: "healthy",
        }]}
        capabilities={{}}
        loadDetail={loadDetail}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "View details for First short" }));
    expect(await screen.findByRole("alert", {}, { timeout: 5000 })).toHaveTextContent("Temporary detail failure.");

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    const dialog = await screen.findByRole("dialog", {}, { timeout: 5000 });
    expect(await within(dialog).findByRole("heading", { name: "First short" }, { timeout: 5000 })).toBeInTheDocument();
    expect(calls).toBe(2);
  });

  it("renders provider-scoped summary totals without aggregating native views", () => {
    render(
      <OverviewView
        platforms={[]}
        summary={{
          accountCount: 2,
          shortFormCount: 9,
          providers: [
            { provider: "youtube", accountCount: 1, shortFormCount: 5, nativeViews: 100 },
            { provider: "instagram", accountCount: 1, shortFormCount: 4, nativeViews: null },
          ],
        }}
      />,
    );

    expect(screen.getByText("Tracked accounts")).toBeInTheDocument();
    expect(screen.getByText("Short-form inventory")).toBeInTheDocument();
    expect(screen.getByText("Native views (directional)")).toBeInTheDocument();
    expect(screen.getByText("YouTube 1 · Instagram 1")).toBeInTheDocument();
    expect(screen.getByText("YouTube 5 · Instagram 4")).toBeInTheDocument();
    expect(screen.getByText("YouTube views")).toBeInTheDocument();
    expect(screen.getByText("100")).toBeInTheDocument();
    expect(screen.getByText("Instagram views")).toBeInTheDocument();
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });

  it("keeps same-name audience chart and tooltip identifiers unique per account", () => {
    render(
      <OverviewView
        platforms={[]}
        audience={[
          {
            accountId: "yt-1", provider: "youtube", displayName: "Studio Channel", current: 42, history: [
              { capturedAt: "2026-08-27T12:00:00.000Z", value: 20 },
              { capturedAt: "2026-08-29T12:00:00.000Z", value: 42 },
            ], status: "healthy", lastSuccessfulSync: null, analyticsDegraded: false,
          },
          {
            accountId: "yt-2", provider: "youtube", displayName: "Studio Channel", current: 18, history: [
              { capturedAt: "2026-08-27T12:00:00.000Z", value: 10 },
              { capturedAt: "2026-08-29T12:00:00.000Z", value: 18 },
            ], status: "healthy", lastSuccessfulSync: null, analyticsDegraded: false,
          },
        ]}
      />,
    );

    const chartGroups = screen.getAllByRole("group", { name: /youtube Studio Channel native audience trend.*observations/i });
    expect(chartGroups).toHaveLength(2);
    chartGroups.forEach((chartGroup) => fireEvent.focus(chartGroup));

    const chartIds = screen.getAllByRole("img", { name: /youtube Studio Channel native audience trend/i })
      .map((chart) => chart.closest(".matrix-account-spark")?.id);
    const tooltipIds = screen.getAllByRole("tooltip").map((tooltip) => tooltip.id);
    expect(new Set(chartIds).size).toBe(2);
    expect(new Set(tooltipIds).size).toBe(2);
  });

  it("renders provider-scoped audience rows with zero, unavailable, and stale states", () => {
    const lastSuccessfulSync = "2026-08-29T12:00:00.000Z";
    render(
      <OverviewView
        platforms={[]}
        audience={[
          { accountId: "yt-1", provider: "youtube", displayName: "YouTube channel", current: 0, history: [], status: "healthy", lastSuccessfulSync, analyticsDegraded: false },
          {
            accountId: "ig-1", provider: "instagram", displayName: "Instagram account", current: 1234,
            history: [
              { capturedAt: "2026-08-28T12:00:00.000Z", value: 1200 },
              { capturedAt: "2026-08-30T12:00:00.000Z", value: 1234 },
            ],
            status: "stale", lastSuccessfulSync: null, analyticsDegraded: true,
          },
        ]}
      />,
    );

    expect(screen.getByText("YouTube channel")).toBeInTheDocument();
    expect(screen.getByText("Instagram account")).toBeInTheDocument();
    const ytRow = screen.getByText("YouTube channel").closest(".matrix-account-row") as HTMLElement;
    expect(within(ytRow).getByText("0")).toBeInTheDocument();
    expect(screen.getByText("1,234")).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`Last sync ${formatDate(lastSuccessfulSync)}`, "i"))).toBeInTheDocument();
    expect(screen.getByText(/audience trend suppressed while stale/i)).toBeInTheDocument();
    expect(screen.getByText(/analytics degraded/i)).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /Instagram account native audience trend/i })).not.toBeInTheDocument();
  });

  it("limits audience share to eligible same-provider accounts", () => {
    const account = (accountId: string, displayName: string, current: number | null, provider = "youtube") => ({
      accountId, provider, displayName, current, history: [], status: "healthy", lastSuccessfulSync: null, analyticsDegraded: false,
    });
    const { rerender } = render(<OverviewView platforms={[]} audience={[account("yt-1", "One", 25), account("yt-2", "Two", 75)]} />);

    fireEvent.click(screen.getByRole("button", { name: "Show audience share" }));
    expect(screen.getByText("25% share")).toBeInTheDocument();
    expect(screen.getByText("75% share")).toBeInTheDocument();

    rerender(<OverviewView platforms={[]} audience={[account("yt-1", "One", 25), account("ig-1", "Other", 75, "instagram")]} />);
    expect(screen.queryByRole("button", { name: "Show audience share" })).not.toBeInTheDocument();
    expect(screen.getByText(/never combined across mixed providers/i)).toBeInTheDocument();
  });

  it("renders unit-formatted platform rates and reveals raw provider totals on toggle", () => {
    render(
      <OverviewView
        platforms={[
          { ...platform, counts: { ...platform.counts, likes: 0, saves: null } },
          { ...platform, provider: "tiktok" },
        ]}
      />,
    );

    expect(screen.getByText("YouTube")).toBeInTheDocument();
    expect(screen.getByText("TikTok")).toBeInTheDocument();
    expect(screen.getAllByText("4.2%")).toHaveLength(2);
    expect(screen.getAllByText("66.1%")).toHaveLength(2);
    expect(screen.getAllByText("Prev: +0.2%")).toHaveLength(2);

    const rawButtons = screen.getAllByRole("button", { name: /raw totals/i });
    expect(rawButtons[0]).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(rawButtons[0]!);
    expect(rawButtons[0]).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("YouTube views")).toBeInTheDocument();
    expect(screen.getByText("37,803")).toBeInTheDocument();
    const likesCell = screen.getByText("YouTube likes").closest(".raw-total-cell") as HTMLElement;
    expect(within(likesCell).getByText("0")).toBeInTheDocument();
    const savesCell = screen.getByText("YouTube saves").closest(".raw-total-cell") as HTMLElement;
    expect(within(savesCell).getByText("—")).toBeInTheDocument();
  });

  it("renders accessible trend charts and preserves gaps for unavailable history", () => {
    const history = [
      { provider: "youtube", capturedAt: "2026-08-27T12:00:00.000Z", rate: "engagementRate" as const, value: 0.02 },
      { provider: "youtube", capturedAt: "2026-08-28T12:00:00.000Z", rate: "engagementRate" as const, value: 0.03 },
      { provider: "youtube", capturedAt: "2026-08-29T12:00:00.000Z", rate: "engagementRate" as const, value: null },
      { provider: "youtube", capturedAt: "2026-08-30T12:00:00.000Z", rate: "engagementRate" as const, value: 0.04 },
    ];

    render(<OverviewView platforms={[{ ...platform, history }]} />);

    const chart = screen.getByRole("img", { name: /youtube engagement rate trend/i });
    expect(chart).toBeInTheDocument();
    expect(chart.querySelectorAll("circle")).toHaveLength(3);
    expect(chart.querySelectorAll("polyline")).toHaveLength(1);

    const chartGroup = screen.getByRole("group", { name: /youtube engagement rate trend observations/i });
    fireEvent.focus(chartGroup);
    expect(screen.getByRole("tooltip")).toHaveTextContent(formatDate(history[3]!.capturedAt));
    expect(screen.getByRole("tooltip")).toHaveTextContent("4.0%");
    fireEvent.keyDown(chartGroup, { key: "ArrowLeft" });
    expect(screen.getByRole("tooltip")).toHaveTextContent(formatDate(history[1]!.capturedAt));
    fireEvent.keyDown(chartGroup, { key: "Home" });
    expect(screen.getByRole("tooltip")).toHaveTextContent(formatDate(history[0]!.capturedAt));
  });

  it("shows collecting state and empty state when nothing is connected", () => {
    render(<OverviewView platforms={[]} />);
    expect(screen.getByText(/no channel connected/i)).toBeInTheDocument();
  });
});
