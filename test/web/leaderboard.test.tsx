// @vitest-environment jsdom

import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { LeaderboardView } from "../../web/views/Leaderboard.js";

const item = {
  id: "content-1",
  accountId: "acc-1",
  title: "I need more bullets",
  provider: "youtube",
  contentType: "short",
  classificationStatus: "short",
  permalink: "https://youtube.com/watch?v=1",
  thumbnailUrl: null,
  publishedAt: "2026-08-24T00:00:00.000Z",
  metrics: { views: 120, likes: 0, comments: 0, shares: 3, averageViewedPercentage: 71.2 },
  availability: { views: true, likes: true, comments: true, shares: true, averageViewedPercentage: true },
  derived: {
    engagementRate: 0.025,
    engagementRateInputs: ["likes", "comments", "shares"],
    engagementRateDenominator: "views",
    viewsPerDay: 29.6,
    likesPerThousandViews: 0,
    percentileRank: 64,
    growthSincePrevious: null,
  },
  status: "healthy",
  lastSyncedAt: "2026-08-29T00:00:00.000Z",
};

const detail = {
  id: item.id,
  accountId: item.accountId,
  title: item.title,
  provider: item.provider,
  contentType: item.contentType,
  classificationStatus: item.classificationStatus,
  permalink: item.permalink,
  thumbnailUrl: item.thumbnailUrl,
  durationSeconds: 24,
  publishedAt: item.publishedAt,
  firstSeenAt: "2026-08-24T00:00:00.000Z",
  lastMetadataSyncAt: "2026-08-29T00:00:00.000Z",
  account: {
    id: item.accountId,
    provider: item.provider,
    displayName: "Primary channel",
    status: "healthy",
    errorCategory: null,
    errorMessage: null,
    lastSuccessfulSync: "2026-08-29T00:00:00.000Z",
    lastAttemptedSync: "2026-08-29T00:00:00.000Z",
  },
  snapshots: [
    {
      capturedAt: "2026-08-29T00:00:00.000Z",
      providerMetricAt: null,
      metrics: { views: 120, likes: 0, comments: 0, shares: 3, averageViewedPercentage: 71.2 },
      availability: { views: true, likes: true, comments: true, shares: true, averageViewedPercentage: true },
      derived: { engagementRate: 0.025, viewsPerDay: 29.6, likesPerThousandViews: 0 },
    },
    {
      capturedAt: "2026-08-28T00:00:00.000Z",
      providerMetricAt: null,
      metrics: { views: 100, likes: 0, comments: 0, shares: 1, averageViewedPercentage: null },
      availability: { views: true, likes: true, comments: true, shares: true, averageViewedPercentage: false },
      derived: { engagementRate: 0.01, viewsPerDay: 25, likesPerThousandViews: 0 },
    },
  ],
};

const noop = () => undefined;

const baseProps = {
  items: [item],
  capabilities: {
    youtube: {
      contentTypes: ["short", "youtube_video"],
      metrics: {
        views: { label: "YouTube views", available: true, semantics: "current public counter" },
        engagementRate: { label: "Engagement rate", available: true, semantics: "interactions over views" },
        averageViewedPercentage: { label: "Average viewed", available: true, semantics: "share watched" },
        viewsPerDay: { label: "Views / day", available: true, semantics: "views over age" },
      },
    },
  },
  accounts: [
    { id: "acc-1", provider: "youtube", displayName: "Primary channel" },
    { id: "acc-2", provider: "youtube", displayName: "Secondary channel" },
  ],
  query: { accountId: null, contentType: "short", platform: null, sort: "percentileRank", dir: "desc", search: null },
  contentIsCurrent: true,
  onQueryChange: noop,
  loadDetail: async () => detail,
  nextCursor: null,
  onLoadMore: noop,
};

describe("leaderboard view", () => {
  it("renders one row per item with formatted engagement percentage and rank", () => {
    render(<LeaderboardView {...baseProps} />);

    expect(screen.getByText("I need more bullets")).toBeInTheDocument();
    expect(screen.getByText("2.5%")).toBeInTheDocument();
    expect(screen.getByText("71.2%")).toBeInTheDocument();
    expect(screen.getByText("P64")).toBeInTheDocument();
  });

  it("uses neutral Views header when multiple platforms are present and provider header when filtered", () => {
    const multiCaps = {
      ...baseProps.capabilities,
      tiktok: {
        contentTypes: ["short"],
        metrics: {
          views: { label: "TikTok views", available: true, semantics: "TikTok views" },
          engagementRate: { label: "Engagement rate", available: true, semantics: "" },
        },
      },
    };
    const { rerender } = render(<LeaderboardView {...baseProps} capabilities={multiCaps} />);
    expect(screen.getByRole("button", { name: /sort by views;/i })).toBeInTheDocument();

    rerender(<LeaderboardView {...baseProps} capabilities={multiCaps} query={{ ...baseProps.query, platform: "tiktok" }} />);
    expect(screen.getByRole("button", { name: /sort by tiktok views;/i })).toBeInTheDocument();
  });

  it("shows no per-row sync badge for a healthy row and marks stale rows", () => {
    const { rerender } = render(<LeaderboardView {...baseProps} />);
    expect(screen.queryByText(/healthy/i)).not.toBeInTheDocument();

    rerender(<LeaderboardView {...baseProps} items={[{ ...item, status: "stale" }]} />);
    expect(screen.getByText(/stale/i)).toBeInTheDocument();
  });

  it("hides columns whose metric no provider reports as available", () => {
    const capabilities = {
      youtube: {
        contentTypes: ["short"],
        metrics: {
          ...baseProps.capabilities.youtube.metrics,
          averageViewedPercentage: { label: "Average viewed", available: false, semantics: "unavailable" },
        },
      },
    };
    render(<LeaderboardView {...baseProps} capabilities={capabilities} />);
    expect(screen.queryByText("Average viewed")).not.toBeInTheDocument();
  });

  it("reports the engagement rate formula and denominator on the column", () => {
    render(<LeaderboardView {...baseProps} />);
    const header = screen.getByText("Engagement rate");
    expect(header.getAttribute("title") ?? header.closest("th")?.getAttribute("title") ?? "").toMatch(/likes/i);
  });

  it("blocks inverted date ranges and raises query changes for filters and sorts", () => {
    const onQueryChange = vi.fn();
    render(<LeaderboardView {...baseProps} onQueryChange={onQueryChange} query={{ ...baseProps.query, from: "2026-08-20" }} />);

    fireEvent.change(screen.getByLabelText(/to date/i), { target: { value: "2026-08-10" } });
    expect(screen.getByRole("alert")).toHaveTextContent(/start date must be on or before end date/i);
    expect(onQueryChange).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/content type/i), { target: { value: "all" } });
    expect(onQueryChange).toHaveBeenCalledWith(expect.objectContaining({ contentType: "all" }));

    fireEvent.change(screen.getByLabelText(/account/i), { target: { value: "acc-2" } });
    expect(onQueryChange).toHaveBeenCalledWith(expect.objectContaining({ accountId: "acc-2" }));

    const viewsHeader = screen.getByRole("button", {
      name: "Sort by YouTube views; not currently sorted; activate to sort descending",
    });
    fireEvent.click(viewsHeader);
    expect(onQueryChange).toHaveBeenCalledWith(expect.objectContaining({ sort: "views", dir: "desc" }));
  });

  it("downloads CSV and disables export/pagination while stale", () => {
    const createObjectURL = vi.fn(() => "blob:csv");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    try {
      const { rerender } = render(<LeaderboardView {...baseProps} />);
      fireEvent.click(screen.getByRole("button", { name: /export csv/i }));
      expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
      expect(click).toHaveBeenCalledOnce();
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:csv");

      rerender(<LeaderboardView {...baseProps} contentIsCurrent={false} nextCursor="stale-cursor" />);
      expect(screen.getByRole("button", { name: /export csv/i })).toBeDisabled();
      expect(screen.getByRole("button", { name: /load more/i })).toBeDisabled();
    } finally {
      click.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("opens the slide-over detail drawer, supports retry, and groups unsupported metrics cleanly", async () => {
    const loadDetail = vi.fn()
      .mockRejectedValueOnce(new Error("detail unavailable"))
      .mockResolvedValue(detail);
    render(<LeaderboardView {...baseProps} loadDetail={loadDetail} />);

    expect(loadDetail).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /view details for i need more bullets/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("detail unavailable");
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Recent snapshots")).toBeInTheDocument();
    expect(within(dialog).getByText(/not reported by youtube/i)).toHaveTextContent(/likes/i);
    expect(within(dialog).queryByText("Reported")).not.toBeInTheDocument();

    const history = within(dialog).getByRole("table", { name: "Recent snapshots" });
    const rows = within(history).getAllByRole("row");
    expect(rows).toHaveLength(3);
    expect(within(rows[2]!).getByText("Unavailable in this snapshot")).toBeInTheDocument();
  });

  it("renders a merged cross-platform row with proportional share bar and expands per-platform sub-rows", async () => {
    const loadDetail = vi.fn(async () => detail);
    const mergedItem = {
      ...item,
      id: "tt-1",
      provider: "tiktok",
      title: "Cross-posted Short",
      metrics: { views: 320, likes: 30, comments: 5, shares: 5, averageViewedPercentage: 71.2 },
      derived: { ...item.derived, engagementRate: 40 / 320, percentileRank: 90 },
      platforms: [
        {
          id: "tt-1",
          accountId: "acc-tt",
          provider: "tiktok",
          contentType: "tiktok_video",
          classificationStatus: "short",
          permalink: "https://tiktok.com/@creator/video/1",
          thumbnailUrl: null,
          publishedAt: "2026-08-25T00:00:00.000Z",
          metrics: { views: 200, likes: 20, comments: 3, shares: 2, averageViewedPercentage: null },
          availability: { views: true, likes: true, comments: true, shares: true, averageViewedPercentage: false },
          derived: { engagementRate: 0.125, engagementRateInputs: ["likes", "comments", "shares"], engagementRateDenominator: "views", viewsPerDay: 40, likesPerThousandViews: 100, percentileRank: null, growthSincePrevious: null },
          status: "healthy",
          lastSyncedAt: "2026-08-29T00:00:00.000Z",
        },
        {
          id: "content-1",
          accountId: "acc-1",
          provider: "youtube",
          contentType: "short",
          classificationStatus: "short",
          permalink: "https://youtube.com/watch?v=1",
          thumbnailUrl: null,
          publishedAt: "2026-08-24T00:00:00.000Z",
          metrics: { views: 120, likes: 10, comments: 2, shares: 3, averageViewedPercentage: 71.2 },
          availability: { views: true, likes: true, comments: true, shares: true, averageViewedPercentage: true },
          derived: { engagementRate: 0.125, engagementRateInputs: ["likes", "comments", "shares"], engagementRateDenominator: "views", viewsPerDay: 24, likesPerThousandViews: 83.3, percentileRank: null, growthSincePrevious: null },
          status: "healthy",
          lastSyncedAt: "2026-08-29T00:00:00.000Z",
        },
      ],
    };

    render(<LeaderboardView {...baseProps} items={[mergedItem]} loadDetail={loadDetail} />);

    const table = screen.getByRole("table");
    expect(within(table).getByText("Cross-posted Short")).toBeInTheDocument();
    expect(within(table).getByText("320")).toBeInTheDocument();
    expect(within(table).getByRole("img", { name: /platform view split: TikTok 200 · YouTube 120/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    expect(loadDetail).not.toHaveBeenCalled();

    expect(screen.getByRole("link", { name: "TikTok post" })).toHaveAttribute("href", "https://tiktok.com/@creator/video/1");
    expect(screen.getByRole("link", { name: "YouTube post" })).toHaveAttribute("href", "https://youtube.com/watch?v=1");

    fireEvent.click(screen.getByRole("button", { name: "Details for Cross-posted Short on YouTube" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(loadDetail).toHaveBeenCalledWith("content-1");
  });

  it("shows an empty state when filters match nothing", () => {
    render(<LeaderboardView {...baseProps} items={[]} />);
    expect(screen.getByText(/no content matches/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /export csv/i })).toBeDisabled();
  });
});
