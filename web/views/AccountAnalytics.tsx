import { useState, type FormEvent } from "react";

import type { AccountAnalyticsResponse, ObservationWindow } from "../../src/services/account-analytics.js";
import type { ContentDetail } from "../../src/services/leaderboard.js";
import { ContentDetailDrawer, type DrawerState } from "../components/ContentDetailDrawer.js";
import type { DashboardCapabilities, InspectTarget } from "../components/ContentTable.js";
import { ProviderPip } from "../components/PlatformShareBar.js";
import { RateSparkline } from "../components/RateSparkline.js";
import type { DashboardAccount } from "../components/Sidebar.js";
import { TopContentList } from "../components/TopContentList.js";
import {
  formatDate,
  formatInteger,
  formatMetricByKey,
  formatWatchMinutes,
  providerDisplayName,
} from "../format.js";

export type AccountAnalyticsViewProps = {
  account: DashboardAccount;
  data: AccountAnalyticsResponse | null;
  loading: boolean;
  error: string | null;
  onBack: () => void;
  onApplyRange: (range: { from: string | null; to: string | null }) => void;
  loadDetail?: ((contentId: string) => Promise<ContentDetail>) | undefined;
  onInspect?: ((target: InspectTarget) => void) | undefined;
};

type ChartTab = "engagement" | "audience" | "watchTime";

function windowCopy(window: ObservationWindow): string {
  if (!window.from && !window.to) return "Observation window unavailable";
  return `Observation window ${formatDate(window.from)} – ${formatDate(window.to)}`;
}

function observationCopy(sampleSize: number): string {
  return `${sampleSize} observation${sampleSize === 1 ? "" : "s"}`;
}

function isoDateOffset(days: number): { from: string; to: string } {
  const end = new Date();
  const start = new Date(end.getTime() - days * 86_400_000);
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}

function AccountKpiStrip({ data }: { data: AccountAnalyticsResponse }) {
  const engagement = data.capabilities.metrics.engagementRate?.available ? data.summary.rates.engagementRate : undefined;
  const avgViewed = data.capabilities.metrics.averageViewedPercentage?.available ? data.summary.rates.averageViewedPercentage : undefined;
  const viewsPerDay = data.capabilities.metrics.viewsPerDay?.available ? data.summary.rates.viewsPerDay : undefined;
  const likesPerK = data.capabilities.metrics.likesPerThousandViews?.available ? data.summary.rates.likesPerThousandViews : undefined;

  return (
    <section className="kpi-ribbon" aria-label="Account summary metrics">
      <div className="kpi-cell">
        <span className="kpi-label">{data.audience?.label ?? "Audience"}</span>
        <strong className="kpi-value tabular">{formatInteger(data.audience?.current ?? null)}</strong>
        <p className="kpi-sub">
          {data.audience ? observationCopy(data.audience.sampleSize) : "Audience unavailable"}
        </p>
      </div>

      <div className="kpi-cell">
        <span className="kpi-label">Inventory</span>
        <strong className="kpi-value tabular">{formatInteger(data.summary.shortFormCount)} shorts</strong>
        <p className="kpi-sub">
          Long-form videos: {formatInteger(data.summary.longFormCount ?? 0)}
          {(data.summary.longFormCount ?? 0) > 0 && data.summary.longForm
            ? ` (${formatInteger(data.summary.longForm.views)} views · ${formatWatchMinutes(data.summary.longForm.watchTimeMinutes)})`
            : ""}
        </p>
      </div>

      <div className="kpi-cell">
        <span className="kpi-label">Engagement & retention</span>
        <strong className="kpi-value tabular">
          {engagement ? formatMetricByKey("engagementRate", engagement.median) : "—"}
        </strong>
        <p className="kpi-sub">
          {engagement ? `Mean ${formatMetricByKey("engagementRate", engagement.mean)} · ${observationCopy(engagement.sampleSize)}` : "Engagement unsupported"}
          {avgViewed ? ` · Avg viewed ${formatMetricByKey("averageViewedPercentage", avgViewed.median)}` : ""}
        </p>
      </div>

      <div className="kpi-cell">
        <span className="kpi-label">Velocity</span>
        <strong className="kpi-value tabular">
          {viewsPerDay ? formatMetricByKey("viewsPerDay", viewsPerDay.median) : "—"}
        </strong>
        <p className="kpi-sub">
          {likesPerK
            ? `Likes / 1k: ${formatMetricByKey("likesPerThousandViews", likesPerK.median)}`
            : data.channelWatchTime
              ? `${data.channelWatchTime.label}: ${formatWatchMinutes(data.channelWatchTime.current)}`
              : "Velocity rate"}
        </p>
      </div>
    </section>
  );
}

function AccountTimelinePanel({ data }: { data: AccountAnalyticsResponse }) {
  const engagementSupported = data.capabilities.metrics.engagementRate?.available === true;
  const audienceSupported = data.audience !== null && data.audience.history.length > 0;
  const watchSupported = Boolean(data.channelWatchTime && data.channelWatchTime.history.length > 0);

  const defaultTab: ChartTab = engagementSupported ? "engagement" : audienceSupported ? "audience" : "watchTime";
  const [tab, setTab] = useState<ChartTab>(defaultTab);
  const activeTab = (tab === "engagement" && engagementSupported)
    || (tab === "audience" && audienceSupported)
    || (tab === "watchTime" && watchSupported)
    ? tab
    : defaultTab;

  if (!engagementSupported && !audienceSupported && !watchSupported) return null;

  return (
    <section className="panel chart-panel" aria-labelledby="engagement-timeline-heading">
      <div className="panel-head">
        <div>
          <h2 id="engagement-timeline-heading">
            {activeTab === "engagement"
              ? "Engagement timeline"
              : activeTab === "audience"
                ? `${data.audience?.label ?? "Audience"} timeline`
                : `${data.channelWatchTime?.label ?? "Channel watch time"} timeline`}
          </h2>
          <p className="panel-sub">
            {activeTab === "engagement"
              ? `${observationCopy(data.engagementTimeline.sampleSize)} · ${windowCopy(data.engagementTimeline.observationWindow)}`
              : activeTab === "audience" && data.audience
                ? `${observationCopy(data.audience.sampleSize)} · ${windowCopy(data.audience.observationWindow)}`
                : data.channelWatchTime
                  ? `${observationCopy(data.channelWatchTime.sampleSize)} · ${windowCopy(data.channelWatchTime.observationWindow)}`
                  : ""}
          </p>
        </div>

        <div className="segmented-tabs" role="tablist" aria-label="Timeline metric">
          {engagementSupported ? (
            <button type="button" role="tab" aria-selected={activeTab === "engagement"} className={activeTab === "engagement" ? "active" : ""} onClick={() => setTab("engagement")}>
              Engagement rate
            </button>
          ) : null}
          {audienceSupported ? (
            <button type="button" role="tab" aria-selected={activeTab === "audience"} className={activeTab === "audience" ? "active" : ""} onClick={() => setTab("audience")}>
              {data.audience?.label ?? "Audience"}
            </button>
          ) : null}
          {watchSupported ? (
            <button type="button" role="tab" aria-selected={activeTab === "watchTime"} className={activeTab === "watchTime" ? "active" : ""} onClick={() => setTab("watchTime")}>
              Watch time
            </button>
          ) : null}
        </div>
      </div>

      <div className="chart-body">
        {activeTab === "engagement" ? (
          data.engagementTimeline.state === "suppressed" ? (
            <p className="inline-warning">Trend suppressed while stale</p>
          ) : (
            <RateSparkline
              variant="full"
              provider={data.account.provider}
              metricLabel="Engagement rate"
              points={data.engagementTimeline.points}
              formatValue={(value) => formatMetricByKey("engagementRate", value)}
            />
          )
        ) : activeTab === "audience" && data.audience ? (
          <RateSparkline
            variant="full"
            provider={data.account.provider}
            metricLabel={data.audience.label}
            points={data.audience.history}
            formatValue={formatInteger}
          />
        ) : data.channelWatchTime ? (
          <RateSparkline
            variant="full"
            provider={data.account.provider}
            metricLabel={data.channelWatchTime.label}
            points={data.channelWatchTime.history}
            formatValue={formatWatchMinutes}
          />
        ) : null}
      </div>
    </section>
  );
}

export function AccountAnalyticsView({
  account,
  data,
  loading,
  error,
  onBack,
  onApplyRange,
  loadDetail,
  onInspect,
}: AccountAnalyticsViewProps) {
  const [from, setFrom] = useState(data?.range.from ?? "");
  const [to, setTo] = useState(data?.range.to ?? "");
  const [activePreset, setActivePreset] = useState<7 | 30 | 90 | "all" | "custom">(
    data?.range.from || data?.range.to ? "custom" : "all",
  );
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [localDrawer, setLocalDrawer] = useState<DrawerState>({ status: "closed" });
  const [lastTarget, setLastTarget] = useState<InspectTarget | null>(null);
  const accountCapabilities: DashboardCapabilities = data ? { [data.account.provider]: data.capabilities } : {};

  const openLocalDetail = (target: InspectTarget) => {
    if (!loadDetail) return;
    setLastTarget(target);
    setLocalDrawer({ status: "loading", contentId: target.id, title: target.title });
    void loadDetail(target.id)
      .then((detail) => setLocalDrawer({ status: "loaded", contentId: target.id, detail }))
      .catch((err: unknown) => {
        const message = err instanceof Error && err.message.length > 0 ? err.message : "Could not load content details.";
        setLocalDrawer({ status: "error", contentId: target.id, title: target.title, message });
      });
  };

  const applyRange = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (from && to && from > to) {
      setRangeError("Start date must be on or before end date.");
      return;
    }
    setRangeError(null);
    setActivePreset(from || to ? "custom" : "all");
    onApplyRange({ from: from || null, to: to || null });
  };

  const applyPreset = (days: 7 | 30 | 90 | null) => {
    setRangeError(null);
    if (days === null) {
      setFrom("");
      setTo("");
      setActivePreset("all");
      onApplyRange({ from: null, to: null });
      return;
    }
    const next = isoDateOffset(days);
    setFrom(next.from);
    setTo(next.to);
    setActivePreset(days);
    onApplyRange(next);
  };

  return (
    <section className="view-stack" aria-labelledby="account-analytics-heading">
      <header className="account-header-bar">
        <div className="account-header-id">
          <h1 id="account-analytics-heading">{account.displayName} analytics</h1>
          <div className="account-header-meta">
            <ProviderPip provider={account.provider} />
            {data && data.account.status !== "healthy" ? (
              <span className={`status-tag ${data.account.status}`}>{data.account.status}</span>
            ) : null}
            {data ? <span>Last successful sync {formatDate(data.account.lastSuccessfulSync)}</span> : null}
          </div>
        </div>
        <div className="account-header-actions">
          {data && (data.account.status === "stale" || data.account.status === "error") ? (
            <a
              className="btn btn-primary"
              href={`/api/providers/${encodeURIComponent(data.account.provider)}/connect/start`}
            >
              Reconnect {providerDisplayName(data.account.provider)}
            </a>
          ) : null}
          <button type="button" className="btn btn-secondary" onClick={onBack}>Back to overview</button>
        </div>
      </header>

      <div className="panel range-toolbar">
        <div className="range-presets" role="group" aria-label="Quick date presets">
          {([7, 30, 90] as const).map((days) => (
            <button
              key={days}
              type="button"
              className={`preset-btn${activePreset === days ? " active" : ""}`}
              aria-pressed={activePreset === days}
              onClick={() => applyPreset(days)}
            >
              {days}d
            </button>
          ))}
          <button
            type="button"
            className={`preset-btn${activePreset === "all" ? " active" : ""}`}
            aria-pressed={activePreset === "all"}
            onClick={() => applyPreset(null)}
          >
            All
          </button>
        </div>
        <form className="range-form" onSubmit={applyRange}>
          <label className="filter-field">
            <span>From date</span>
            <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
          </label>
          <label className="filter-field">
            <span>To date</span>
            <input type="date" value={to} onChange={(event) => setTo(event.target.value)} />
          </label>
          <button type="submit" className="btn btn-primary">Apply dates</button>
        </form>
        {rangeError ? <p className="inline-error" role="alert">{rangeError}</p> : null}
      </div>

      {loading ? <p className="panel empty-inline" role="status">Loading account analytics…</p> : null}
      {error ? <p className="panel inline-error-box" role="alert">{error}</p> : null}
      {!loading && !error && !data ? <p className="panel empty-inline">Account analytics are unavailable.</p> : null}

      {data ? (
        <>
          {data.account.analyticsDegraded ? (
            <p className="inline-warning-box">
              Analytics enrichment degraded on the last sync — some rates may be incomplete.
            </p>
          ) : null}
          <AccountKpiStrip data={data} />
          <AccountTimelinePanel data={data} />
          <TopContentList
            items={data.topContent}
            onInspect={onInspect ?? (loadDetail ? openLocalDetail : undefined)}
            description="Top five items for this account, including long-form videos."
            emptyMessage="No content for this account yet."
          />
        </>
      ) : null}

      {!onInspect ? (
        <ContentDetailDrawer
          state={localDrawer}
          capabilities={accountCapabilities}
          onClose={() => setLocalDrawer({ status: "closed" })}
          onRetry={() => {
            if (lastTarget) openLocalDetail(lastTarget);
          }}
        />
      ) : null}
    </section>
  );
}
