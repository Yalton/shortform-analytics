// @vitest-environment jsdom

import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

import type { AccountAnalyticsResponse } from "../../src/services/account-analytics.js";
import { RateSparkline } from "../../web/components/RateSparkline.js";
import { AccountAnalyticsView } from "../../web/views/AccountAnalytics.js";
import { formatDate } from "../../web/format.js";

const account = { id: "account-1", provider: "youtube", displayName: "Studio Channel", status: "healthy" };

const contentDetail = {
  id: "content-1", accountId: "account-1", title: "First short", provider: "youtube", contentType: "short",
  classificationStatus: "short", permalink: null, thumbnailUrl: null, durationSeconds: 30,
  publishedAt: "2026-08-30T00:00:00.000Z", firstSeenAt: "2026-08-29T00:00:00.000Z",
  lastMetadataSyncAt: "2026-08-30T00:00:00.000Z",
  account: { id: "account-1", provider: "youtube", displayName: "Studio Channel", status: "healthy", errorCategory: null, errorMessage: null, lastSuccessfulSync: null, lastAttemptedSync: null },
  snapshots: [],
};

const fixture: AccountAnalyticsResponse = {
  account: { ...account, followerCount: 100, lastSuccessfulSync: "2026-08-30T00:00:00.000Z", lastAttemptedSync: "2026-08-30T00:00:00.000Z", errorCategory: null, errorMessage: null, analyticsDegraded: false },
  range: { from: null, to: null },
  capabilities: {
    contentTypes: ["short"],
    metrics: {
      engagementRate: { label: "Engagement rate", available: true, semantics: "Interactions divided by views." },
      averageViewedPercentage: { label: "Average viewed", available: false, semantics: "" },
      viewsPerDay: { label: "Views per day", available: true, semantics: "" },
      likesPerThousandViews: { label: "Likes per thousand views", available: false, semantics: "" },
    },
    accountMetrics: { audience: { label: "Subscribers", available: true, semantics: "" } },
  },
  audience: { label: "Subscribers", current: 100, available: true, history: [], observationWindow: { from: null, to: null }, sampleSize: 0 },
  summary: {
    shortFormCount: 2,
    rates: {
      engagementRate: { median: 0.2, mean: 0.25, sampleSize: 2, observationWindow: { from: "2026-08-20T00:00:00.000Z", to: "2026-08-30T00:00:00.000Z" } },
      viewsPerDay: { median: 12, mean: 15, sampleSize: 2, observationWindow: { from: "2026-08-20T00:00:00.000Z", to: "2026-08-30T00:00:00.000Z" } },
    },
  },
  engagementTimeline: {
    state: "ready", sampleSize: 2, observationWindow: { from: "2026-08-20T00:00:00.000Z", to: "2026-08-30T00:00:00.000Z" },
    points: [
      { capturedAt: "2026-08-20T00:00:00.000Z", value: 0.2, sampleSize: 2 },
      { capturedAt: "2026-08-30T00:00:00.000Z", value: 0.3, sampleSize: 1 },
    ],
  },
  topContent: [{ id: "content-1", accountId: "account-1", accountName: "Studio Channel", provider: "youtube", title: "First short", thumbnailUrl: null, publishedAt: null, nativeViews: 1, percentileRank: null, status: "healthy" }],
};

const fixtureWithZeroAndNulls: AccountAnalyticsResponse = {
  ...fixture,
  audience: { ...fixture.audience!, current: 100 },
  summary: { ...fixture.summary, rates: { ...fixture.summary.rates, engagementRate: { ...fixture.summary.rates.engagementRate!, median: 0, mean: null } } },
};

function renderView(data: AccountAnalyticsResponse | null = fixture, extra: Partial<ComponentProps<typeof AccountAnalyticsView>> = {}) {
  return render(<AccountAnalyticsView account={account} data={data} loading={false} error={null} onBack={vi.fn()} onApplyRange={vi.fn()} {...extra} />);
}

describe("account analytics view", () => {
  it("hides unsupported metrics, formats zero engagement as 0.0%, and exposes account scope", () => {
    renderView(fixtureWithZeroAndNulls);

    expect(screen.getByRole("heading", { name: "Studio Channel analytics" })).toBeInTheDocument();
    expect(screen.getByText("0.0%")).toBeInTheDocument();
    expect(screen.getByText(/Mean —/)).toBeInTheDocument();
    expect(screen.queryByText(/Avg viewed/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/2 observations/).length).toBeGreaterThan(0);
  });

  it("shows the formatted last successful sync in the account header", () => {
    renderView(fixture);
    expect(screen.getByText(`Last successful sync ${formatDate(fixture.account.lastSuccessfulSync)}`)).toBeInTheDocument();
  });

  it("shows long-video totals beside the Shorts total", () => {
    renderView({ ...fixture, summary: { ...fixture.summary, longFormCount: 1, longForm: { views: 1200, watchTimeMinutes: 600, subscribersGained: 4 } } });
    expect(screen.getByText(/Long-form videos: 1/)).toBeInTheDocument();
    expect(screen.getByText(/1,200 views/)).toBeInTheDocument();
    expect(screen.getByText(/600 min/)).toBeInTheDocument();
  });

  it("shows an unavailable last successful sync when the account has never synced", () => {
    renderView({ ...fixture, account: { ...fixture.account, lastSuccessfulSync: null } });
    expect(screen.getByText("Last successful sync —")).toBeInTheDocument();
  });

  it("sends labeled date values through Apply and guards inverted ranges", () => {
    const onApplyRange = vi.fn();
    renderView(fixture, { onApplyRange });

    fireEvent.change(screen.getByLabelText("From date"), { target: { value: "2026-08-31" } });
    fireEvent.change(screen.getByLabelText("To date"), { target: { value: "2026-08-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply dates" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/start date must be on or before end date/i);
    expect(onApplyRange).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("From date"), { target: { value: "2026-08-01" } });
    fireEvent.change(screen.getByLabelText("To date"), { target: { value: "2026-08-31" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply dates" }));
    expect(onApplyRange).toHaveBeenCalledWith({ from: "2026-08-01", to: "2026-08-31" });
  });

  it("announces loading and request errors", () => {
    const { rerender } = renderView(null, { loading: true });
    expect(screen.getByRole("status")).toHaveTextContent("Loading account analytics");

    rerender(<AccountAnalyticsView account={account} data={null} loading={false} error="Analytics unavailable" onBack={vi.fn()} onApplyRange={vi.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Analytics unavailable");
  });

  it("suppresses a stale trend while retaining its observation window", () => {
    renderView({ ...fixture, engagementTimeline: { ...fixture.engagementTimeline, state: "suppressed", points: [] } });

    expect(screen.getByText("Trend suppressed while stale")).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /engagement rate trend/i })).not.toBeInTheDocument();
    expect(screen.getAllByText(/Observation window/).length).toBeGreaterThan(0);
  });

  it("hides the engagement timeline when engagement is unsupported", () => {
    renderView({
      ...fixture,
      capabilities: {
        ...fixture.capabilities,
        metrics: { ...fixture.capabilities.metrics, engagementRate: { ...fixture.capabilities.metrics.engagementRate!, available: false } },
      },
      engagementTimeline: { ...fixture.engagementTimeline, state: "suppressed", points: [] },
    });

    expect(screen.queryByRole("heading", { name: "Engagement timeline" })).not.toBeInTheDocument();
    expect(screen.queryByText("Trend suppressed while stale")).not.toBeInTheDocument();
  });

  it("keeps a one-point timeline honest while collecting", () => {
    renderView({ ...fixture, engagementTimeline: { ...fixture.engagementTimeline, state: "collecting", sampleSize: 1, points: [{ capturedAt: "2026-08-30T00:00:00.000Z", value: 0.2, sampleSize: 1 }] } });

    expect(screen.getByRole("status")).toHaveTextContent("Trend chart collecting");
    expect(screen.getByText(/1 observation/)).toBeInTheDocument();
  });

  it("warns when analytics enrichment is degraded", () => {
    renderView({ ...fixture, account: { ...fixture.account, analyticsDegraded: true } });
    expect(screen.getByText(/Analytics enrichment degraded/)).toBeInTheDocument();
  });

  it("shows sample size and formatted percentages in the accessible full-width chart tooltip", () => {
    renderView();
    const chart = screen.getByRole("group", { name: /youtube engagement rate trend observations/i });
    fireEvent.focus(chart);
    expect(screen.getByRole("tooltip")).toHaveTextContent("1 item");
    expect(screen.getByRole("tooltip")).toHaveTextContent("30.0%");

    const svg = screen.getByRole("img", { name: /youtube engagement rate trend/i });
    Object.defineProperty(svg, "getBoundingClientRect", { value: () => ({ left: 0, width: 760 }) });
    fireEvent.mouseMove(svg, { clientX: 60 });
    expect(screen.getByRole("tooltip")).toHaveTextContent("2 items");
  });

  it("does not turn an absent point sample size into zero", () => {
    render(
      <RateSparkline
        provider="youtube"
        metricLabel="Engagement rate"
        points={[
          { capturedAt: "2026-08-20T00:00:00.000Z", value: 0.2, sampleSize: 2 },
          { capturedAt: "2026-08-30T00:00:00.000Z", value: 0.3 },
        ]}
      />,
    );

    const chart = screen.getByRole("group", { name: /youtube engagement rate trend observations/i });
    fireEvent.focus(chart);

    expect(screen.getByRole("tooltip")).toHaveTextContent("Sample size unavailable");
    expect(screen.getByRole("tooltip")).not.toHaveTextContent("0 items");
  });

  it("opens the slide-over detail drawer for selected-account top content", async () => {
    const loadDetail = vi.fn(async () => contentDetail);
    renderView(fixture, { loadDetail });

    expect(screen.getByText("Top five items for this account, including long-form videos.")).toBeInTheDocument();
    expect(loadDetail).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "View details for First short" }));
    expect(loadDetail).toHaveBeenCalledWith("content-1");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "First short" })).toBeInTheDocument();
  });

  it("shows an account-scoped empty state when there is no short-form content", () => {
    renderView({ ...fixture, topContent: [] });
    expect(screen.getByText("No content for this account yet.")).toBeInTheDocument();
  });
});
