import { isMetricId, metricDefinition } from "../../src/domain/metric-catalog.js";
import type { ContentDetail, ContentDetailSnapshot } from "../../src/services/leaderboard.js";
import {
  formatDate,
  formatDurationSeconds,
  formatMetricByKey,
  providerDisplayName,
} from "../format.js";
import { ExternalLinkIcon, PlayThumbIcon } from "./Icons.js";
import { ProviderPip } from "./PlatformShareBar.js";
import type { DashboardCapabilities } from "./ContentTable.js";

type ContentDetailPanelProps = {
  detail: ContentDetail;
  capabilities: DashboardCapabilities;
};

const METRIC_GROUPS: Array<{ title: string; keys: readonly string[] }> = [
  { title: "Reach & discovery", keys: ["views", "engagedViews", "stayShare", "reach"] },
  { title: "Engagement", keys: ["engagementRate", "likes", "comments", "shares", "saves", "likesPerThousandViews"] },
  { title: "Retention & growth", keys: ["averageViewedPercentage", "averageWatchTimeSeconds", "watchTimeMinutes", "followersGained", "viewsPerDay"] },
];

const SNAPSHOT_COLUMNS = ["views", "engagementRate", "averageViewedPercentage", "viewsPerDay"] as const;

function metricValue(snapshot: ContentDetailSnapshot | undefined, key: string): number | null {
  if (!snapshot) return null;
  if (key === "engagementRate") return snapshot.derived.engagementRate;
  if (key === "viewsPerDay") return snapshot.derived.viewsPerDay;
  if (key === "likesPerThousandViews") return snapshot.derived.likesPerThousandViews;
  if (key === "stayShare") {
    const views = snapshot.metrics.views;
    const engaged = snapshot.metrics.engagedViews;
    if (views === null || views === undefined || views <= 0 || engaged === null || engaged === undefined) return null;
    return engaged / views;
  }
  return snapshot.metrics[key] ?? null;
}

function metricCapability(detail: ContentDetail, capabilities: DashboardCapabilities, key: string) {
  return capabilities[detail.provider]?.metrics[key];
}

function cleanMetricLabel(detail: ContentDetail, capabilities: DashboardCapabilities, key: string): string {
  if (key === "followersGained" && detail.provider.toLowerCase() === "youtube") {
    return "Subscribers gained";
  }
  if (isMetricId(key)) return metricDefinition(key).label;
  return metricCapability(detail, capabilities, key)?.label ?? key;
}

function formatContentType(contentType: string): string {
  const normalized = contentType.trim().toLowerCase();
  if (normalized === "short") return "Short";
  if (normalized === "youtube_video") return "Video";
  if (normalized === "tiktok_video") return "TikTok";
  if (normalized === "instagram_media" || normalized === "reel") return "Reel";
  return contentType;
}

function metricSemantics(detail: ContentDetail, capabilities: DashboardCapabilities, key: string): string {
  const capability = metricCapability(detail, capabilities, key);
  return capability?.semantics ?? (isMetricId(key) ? metricDefinition(key).semantics : "Metric reported by the provider.");
}

function metricAvailability(
  detail: ContentDetail,
  capabilities: DashboardCapabilities,
  snapshot: ContentDetailSnapshot | undefined,
  key: string,
): "reported" | "unavailable" | "unsupported" {
  const capability = metricCapability(detail, capabilities, key);
  if (!capability || !capability.available) return "unsupported";
  if (metricValue(snapshot, key) === null) return "unavailable";
  if (key in (snapshot?.metrics ?? {}) && snapshot?.availability[key] !== true) return "unavailable";
  return "reported";
}

export function ContentDetailPanel({ detail, capabilities }: ContentDetailPanelProps) {
  const current = detail.snapshots[0];
  const unsupportedLabels: string[] = [];

  for (const group of METRIC_GROUPS) {
    for (const key of group.keys) {
      if (metricAvailability(detail, capabilities, current, key) === "unsupported") {
        unsupportedLabels.push(cleanMetricLabel(detail, capabilities, key));
      }
    }
  }

  return (
    <section className="detail-panel" aria-label={`Details for ${detail.title ?? "Untitled"}`}>
      <header className="detail-head">
        {detail.thumbnailUrl ? (
          <img className="detail-thumb" src={detail.thumbnailUrl} alt="" />
        ) : (
          <span className="detail-thumb thumb-fallback" aria-hidden="true">
            <PlayThumbIcon size={18} />
          </span>
        )}
        <div className="detail-head-copy">
          <h3>{detail.title ?? "Untitled"}</h3>
          <div className="detail-head-meta">
            <ProviderPip provider={detail.provider} compact />
            <span className="meta-sep" aria-hidden="true">·</span>
            <span>{detail.account.displayName}</span>
            <span className="meta-sep" aria-hidden="true">·</span>
            <span>{formatContentType(detail.contentType)}</span>
            {detail.durationSeconds !== null ? (
              <>
                <span className="meta-sep" aria-hidden="true">·</span>
                <span>{formatDurationSeconds(detail.durationSeconds)}</span>
              </>
            ) : null}
            <span className="meta-sep" aria-hidden="true">·</span>
            <span>Published {formatDate(detail.publishedAt)}</span>
            {detail.account.status !== "healthy" ? (
              <span className={`status-tag ${detail.account.status}`}>{detail.account.status}</span>
            ) : null}
          </div>
          {detail.permalink ? (
            <a className="detail-ext-link" href={detail.permalink} target="_blank" rel="noreferrer">
              <span>Open on {providerDisplayName(detail.provider)}</span>
              <ExternalLinkIcon size={13} />
            </a>
          ) : null}
        </div>
      </header>

      {detail.account.errorMessage ? (
        <div className="detail-alert" role="alert">
          <p>{detail.account.errorMessage}</p>
          <a
            className="btn btn-secondary btn-sm"
            href={`/api/providers/${encodeURIComponent(detail.provider)}/connect/start`}
          >
            Reconnect {providerDisplayName(detail.provider)}
          </a>
        </div>
      ) : null}

      <div className="detail-groups">
        {METRIC_GROUPS.map((group) => {
          const supportedKeys = group.keys.filter(
            (key) => metricAvailability(detail, capabilities, current, key) !== "unsupported",
          );
          if (supportedKeys.length === 0) return null;
          return (
            <div className="detail-group" key={group.title}>
              <h4>{group.title}</h4>
              <dl className="detail-ledger">
                {supportedKeys.map((key) => {
                  const state = metricAvailability(detail, capabilities, current, key);
                  const val = metricValue(current, key);
                  return (
                    <div className={`detail-ledger-row ${state}`} key={key} title={metricSemantics(detail, capabilities, key)}>
                      <dt>{cleanMetricLabel(detail, capabilities, key)}</dt>
                      <dd className="tabular">
                        <span>{formatMetricByKey(key, val)}</span>
                        {state === "unavailable" ? (
                          <span className="status-tag warn">Unavailable</span>
                        ) : null}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </div>
          );
        })}

        {unsupportedLabels.length > 0 ? (
          <p className="detail-unsupported-note">
            Not reported by {providerDisplayName(detail.provider)}: {unsupportedLabels.join(", ")}.
          </p>
        ) : null}
      </div>

      <section className="detail-section">
        <h4>Recent snapshots</h4>
        {detail.snapshots.length === 0 ? (
          <p className="muted-note">No metric snapshots have been captured yet.</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table compact-table" aria-label="Recent snapshots">
              <thead>
                <tr>
                  <th>Captured</th>
                  {SNAPSHOT_COLUMNS.map((key) => (
                    <th key={key} className="num">
                      {isMetricId(key) ? metricDefinition(key).label : key}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {detail.snapshots.map((snapshot, index) => (
                  <tr key={`${snapshot.capturedAt}-${index}`}>
                    <td className="tabular">{formatDate(snapshot.capturedAt)}</td>
                    {SNAPSHOT_COLUMNS.map((key) => {
                      const state = metricAvailability(detail, capabilities, snapshot, key);
                      const val = state === "unsupported" ? null : metricValue(snapshot, key);
                      return (
                        <td key={key} className="num tabular" title={metricSemantics(detail, capabilities, key)}>
                          <span>{formatMetricByKey(key, val)}</span>
                          {state === "unavailable" ? (
                            <span className="cell-unavail">Unavailable in this snapshot</span>
                          ) : null}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <details className="detail-sync-meta">
        <summary>Sync & classification metadata</summary>
        <dl className="detail-meta-list">
          <div><dt>Classification</dt><dd>{detail.classificationStatus}</dd></div>
          <div><dt>First seen</dt><dd>{formatDate(detail.firstSeenAt)}</dd></div>
          <div><dt>Metadata sync</dt><dd>{formatDate(detail.lastMetadataSyncAt)}</dd></div>
          <div><dt>Last successful sync</dt><dd>{formatDate(detail.account.lastSuccessfulSync)}</dd></div>
          <div><dt>Last attempted sync</dt><dd>{formatDate(detail.account.lastAttemptedSync)}</dd></div>
          <div><dt>Last metric capture</dt><dd>{formatDate(current?.capturedAt)}</dd></div>
        </dl>
      </details>
    </section>
  );
}
