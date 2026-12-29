import { useState } from "react";

import { COUNT_KEYS, displayLabel } from "../../src/domain/metric-catalog.js";
import type { Delta, OverviewAudienceSeries, PlatformOverview } from "../../src/services/overview.js";
import {
  formatDate,
  formatInteger,
  formatMetricByKey,
  formatRateDelta,
  providerDisplayName,
} from "../format.js";
import { ChevronDownIcon, ChevronRightIcon } from "./Icons.js";
import { ProviderPip } from "./PlatformShareBar.js";
import { RateSparkline } from "./RateSparkline.js";

const RATE_KEYS = ["engagementRate", "averageViewedPercentage", "viewsPerDay", "likesPerThousandViews"] as const;

type PlatformMatrixProps = {
  platforms: PlatformOverview[];
  audience: OverviewAudienceSeries[];
  onSelectAccount?: ((accountId: string) => void) | undefined;
};

function formatDeltaCopy(key: string, delta: Delta): string {
  if (delta.reason === "insufficient_history") return "Collecting";
  if (delta.reason === "stale_account") return "Stale";
  if (delta.value === null) return "—";
  return formatRateDelta(key, delta.value);
}

function deltaTone(delta: Delta): string {
  if (delta.reason === "stale_account") return "warn";
  if (delta.value === null || delta.value === 0) return "muted";
  return delta.value > 0 ? "pos" : "neg";
}

function audienceShareMessage(series: OverviewAudienceSeries[]): string | null {
  if (series.length < 2) return null;
  if (series.some((item) => item.current === null)) {
    return "Audience share requires current values on every account.";
  }
  const total = series.reduce((sum, item) => sum + (item.current ?? 0), 0);
  if (total <= 0) return "Audience total is zero.";
  return null;
}

function AccountAudienceRow({
  series,
  shareTotal,
  showShare,
  onSelectAccount,
}: {
  series: OverviewAudienceSeries;
  shareTotal: number | null;
  showShare: boolean;
  onSelectAccount?: ((accountId: string) => void) | undefined;
}) {
  const isStale = series.status === "stale";
  const sharePct = shareTotal !== null && showShare && series.current !== null
    ? `${((series.current / shareTotal) * 100).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`
    : null;

  return (
    <div className="matrix-account-row">
      <div className="matrix-account-id">
        {onSelectAccount ? (
          <button
            type="button"
            className="text-link-btn"
            onClick={() => onSelectAccount(series.accountId)}
          >
            {series.displayName}
          </button>
        ) : (
          <span className="matrix-account-name">{series.displayName}</span>
        )}
        <span className="matrix-account-sync">Last sync {formatDate(series.lastSuccessfulSync)}</span>
        {series.status !== "healthy" ? (
          <span className={`status-tag ${series.status}`}>{series.status}</span>
        ) : null}
        {series.analyticsDegraded ? (
          <span className="status-tag warn">Analytics degraded</span>
        ) : null}
      </div>

      <div className="matrix-account-audience">
        <span className="mobile-inline-label">Audience</span>
        <strong className="tabular">{formatInteger(series.current)}</strong>
        {sharePct ? <span className="share-chip">{sharePct} share</span> : null}
      </div>

      <div className="matrix-account-spark" id={`audience-chart-${series.accountId}`}>
        {isStale ? (
          <span className="muted-note">Audience trend suppressed while stale</span>
        ) : (
          <RateSparkline
            provider={series.provider}
            metricLabel={`${series.displayName} native audience trend · account ${series.accountId}`}
            points={series.history}
            formatValue={formatInteger}
          />
        )}
      </div>
    </div>
  );
}

function PlatformBlock({
  platform,
  accounts,
  onSelectAccount,
}: {
  platform: PlatformOverview;
  accounts: OverviewAudienceSeries[];
  onSelectAccount?: ((accountId: string) => void) | undefined;
}) {
  const [countsOpen, setCountsOpen] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const shareMessage = audienceShareMessage(accounts);
  const canShowShare = accounts.length >= 2 && shareMessage === null;
  const shareTotal = canShowShare ? accounts.reduce((sum, item) => sum + (item.current ?? 0), 0) : null;
  const detailsId = `platform-details-${platform.provider}`;
  const isStale = platform.status === "stale";

  return (
    <section className="platform-band" aria-labelledby={`platform-heading-${platform.provider}`}>
      <div className="platform-band-head">
        <div className="platform-band-title">
          <h3 id={`platform-heading-${platform.provider}`}>
            <ProviderPip provider={platform.provider} />
          </h3>
          <span className="platform-band-meta">
            {platform.accountCount} account{platform.accountCount === 1 ? "" : "s"} · {platform.shortFormCount} shorts
            {(platform.longFormCount ?? 0) > 0 ? ` · ${platform.longFormCount} long` : ""} · Synced {formatDate(platform.lastSuccessfulSync)}
          </span>
          {platform.status !== "healthy" ? (
            <span className={`status-tag ${platform.status}`}>{platform.status}</span>
          ) : null}
        </div>
        <div className="platform-band-actions">
          {canShowShare ? (
            <button
              type="button"
              className="ghost-btn"
              onClick={() => setShowShare((open) => !open)}
            >
              {showShare ? "Hide audience share" : "Show audience share"}
            </button>
          ) : null}
          <button
            type="button"
            className="ghost-btn"
            aria-expanded={countsOpen}
            aria-controls={detailsId}
            onClick={() => setCountsOpen((open) => !open)}
          >
            {countsOpen ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
            <span>{countsOpen ? "Hide raw totals" : "Raw totals"}</span>
          </button>
        </div>
      </div>

      {platform.analyticsDegraded ? (
        <p className="inline-warning">Analytics enrichment degraded on the last sync — some rates may be incomplete.</p>
      ) : null}

      <div className="rate-ledger">
        {RATE_KEYS.map((key) => {
          const rate = platform.rates[key];
          if (!rate) return null;
          const label = displayLabel(key, "");
          const meanText = rate.mean === null ? undefined : `Mean ${formatMetricByKey(key, rate.mean)}`;
          return (
            <div className="rate-cell" key={key}>
              <div className="rate-cell-head">
                <span className="rate-label">{label}</span>
                {isStale ? null : (
                  <span className={`delta-chip ${deltaTone(rate.sevenDay)}`} title="7-day delta">
                    7d: {formatDeltaCopy(key, rate.sevenDay)}
                  </span>
                )}
              </div>
              <div className="rate-cell-body">
                <div>
                  <strong className="rate-value tabular" title={meanText}>
                    {formatMetricByKey(key, rate.median)}
                  </strong>
                  <span className={`rate-prev ${deltaTone(rate.sincePrevious)}`}>
                    {isStale ? "Trend paused" : `Prev: ${formatDeltaCopy(key, rate.sincePrevious)}`}
                  </span>
                </div>
                <div className="rate-spark-slot">
                  {isStale ? (
                    <span className="muted-note">—</span>
                  ) : (
                    <RateSparkline
                      provider={platform.provider}
                      metricLabel={label}
                      points={(platform.history ?? []).filter((point) => point.rate === key)}
                      formatValue={(value) => formatMetricByKey(key, value)}
                    />
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {accounts.length > 0 ? (
        <div className="matrix-accounts">
          <div className="matrix-accounts-head">
            <span>{providerDisplayName(platform.provider)} accounts</span>
            <span>Native audience</span>
            <span>Trend</span>
          </div>
          {accounts.map((series) => (
            <AccountAudienceRow
              key={series.accountId}
              series={series}
              shareTotal={shareTotal}
              showShare={showShare}
              onSelectAccount={onSelectAccount}
            />
          ))}
        </div>
      ) : null}

      {countsOpen ? (
        <div className="raw-totals-strip" id={detailsId}>
          {COUNT_KEYS.map((key) => (
            <div className="raw-total-cell" key={key}>
              <span className="raw-total-label">{displayLabel(key, providerDisplayName(platform.provider))}</span>
              <strong className="tabular">{formatMetricByKey(key, platform.counts[key])}</strong>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

export function PlatformMatrix({ platforms, audience, onSelectAccount }: PlatformMatrixProps) {
  const providerOrder = [...new Set([...platforms.map((p) => p.provider), ...audience.map((a) => a.provider)])];
  const hasAudienceData = audience.some((s) => s.current !== null || s.history.some((p) => p.value !== null));

  if (providerOrder.length === 0) {
    return (
      <section className="panel empty-panel">
        <h2>Platforms & accounts</h2>
        <p className="muted">No channel connected yet. Connect a provider to start collecting snapshots.</p>
      </section>
    );
  }

  return (
    <section className="panel matrix-panel" aria-labelledby="platforms-heading">
      <div className="panel-head">
        <div>
          <h2 id="platforms-heading">Platform & account performance</h2>
          <p className="panel-sub">Native audience and metrics stay scoped to each provider; never combined across mixed providers.</p>
        </div>
      </div>

      {platforms.length === 0 && !hasAudienceData ? (
        <p className="empty-inline">Collecting audience data; values will appear after a provider reports them.</p>
      ) : null}

      {platforms.map((platform) => (
        <PlatformBlock
          key={platform.provider}
          platform={platform}
          accounts={audience.filter((item) => item.provider === platform.provider)}
          onSelectAccount={onSelectAccount}
        />
      ))}

      {platforms.length === 0 && hasAudienceData ? (
        providerOrder.map((provider) => {
          const series = audience.filter((item) => item.provider === provider);
          return (
            <AudienceOnlyGroup
              key={provider}
              provider={provider}
              series={series}
              onSelectAccount={onSelectAccount}
            />
          );
        })
      ) : null}
    </section>
  );
}

function AudienceOnlyGroup({
  provider,
  series,
  onSelectAccount,
}: {
  provider: string;
  series: OverviewAudienceSeries[];
  onSelectAccount?: ((accountId: string) => void) | undefined;
}) {
  const [showShare, setShowShare] = useState(false);
  const shareMessage = audienceShareMessage(series);
  const canShowShare = series.length >= 2 && shareMessage === null;
  const shareTotal = canShowShare ? series.reduce((sum, item) => sum + (item.current ?? 0), 0) : null;

  return (
    <section className="platform-band">
      <div className="platform-band-head">
        <div className="platform-band-title">
          <h3><ProviderPip provider={provider} /></h3>
        </div>
        {canShowShare ? (
          <button type="button" className="ghost-btn" onClick={() => setShowShare((v) => !v)}>
            {showShare ? "Hide audience share" : "Show audience share"}
          </button>
        ) : null}
      </div>
      <div className="matrix-accounts">
        {series.map((item) => (
          <AccountAudienceRow
            key={item.accountId}
            series={item}
            shareTotal={shareTotal}
            showShare={showShare}
            onSelectAccount={onSelectAccount}
          />
        ))}
      </div>
    </section>
  );
}
