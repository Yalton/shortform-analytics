import type { OverviewSummary } from "../../src/services/overview.js";
import { formatDate, formatInteger, providerDisplayName } from "../format.js";
import { ProviderPip } from "./PlatformShareBar.js";

type OverviewSummaryStripProps = {
  summary: OverviewSummary;
  latestSync?: string | null;
  staleCount?: number;
};

export function OverviewSummaryStrip({
  summary,
  latestSync = null,
  staleCount = 0,
}: OverviewSummaryStripProps) {
  return (
    <section className="kpi-ribbon" aria-labelledby="overview-summary-heading">
      <h2 id="overview-summary-heading" className="sr-only">Overview summary</h2>

      <div className="kpi-cell">
        <span className="kpi-label">Tracked accounts</span>
        <strong className="kpi-value">{formatInteger(summary.accountCount)}</strong>
        <p className="kpi-sub">
          {summary.providers.length > 0
            ? summary.providers.map((item) => `${providerDisplayName(item.provider)} ${formatInteger(item.accountCount)}`).join(" · ")
            : "No providers connected"}
        </p>
      </div>

      <div className="kpi-cell">
        <span className="kpi-label">Short-form inventory</span>
        <strong className="kpi-value">{formatInteger(summary.shortFormCount)}</strong>
        <p className="kpi-sub">
          {summary.providers.length > 0
            ? summary.providers.map((item) => `${providerDisplayName(item.provider)} ${formatInteger(item.shortFormCount)}`).join(" · ")
            : "No short-form content reported"}
        </p>
      </div>

      <div className="kpi-cell kpi-cell-wide">
        <span className="kpi-label">Native views (directional)</span>
        {summary.providers.length === 0 ? (
          <p className="kpi-sub">No provider views reported</p>
        ) : (
          <div className="kpi-provider-views">
            {summary.providers.map((item) => (
              <div className="kpi-provider-row" key={item.provider}>
                <ProviderPip provider={item.provider} />
                <span className="sr-only">{`${providerDisplayName(item.provider)} views`}</span>
                <strong className="tabular">{formatInteger(item.nativeViews)}</strong>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="kpi-cell">
        <span className="kpi-label">Sync health</span>
        <strong className={`kpi-value${staleCount > 0 ? " warn" : ""}`}>
          {summary.accountCount === 0
            ? "—"
            : staleCount > 0
              ? `${staleCount} stale`
              : "Healthy"}
        </strong>
        <p className="kpi-sub">
          {latestSync ? `Latest sync ${formatDate(latestSync)}` : "Awaiting first sync"}
        </p>
      </div>
    </section>
  );
}
