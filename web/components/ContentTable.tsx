import { Fragment, useEffect, useState } from "react";

import type {
  PlatformBreakdownItem,
  SafeContentItem,
} from "../../src/services/leaderboard.js";
import {
  formatDate,
  formatMetricByKey,
  providerDisplayName,
} from "../format.js";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  ExternalLinkIcon,
  PlayThumbIcon,
  SortIcon,
} from "./Icons.js";
import { PlatformShareBar, ProviderPip } from "./PlatformShareBar.js";

/** The leaderboard row the API returns; defined once, in the server service. */
export type LeaderboardItem = SafeContentItem;

export type MetricCapability = { label: string; available: boolean; semantics: string };

export type DashboardCapabilities = Record<
  string,
  {
    contentTypes: string[];
    metrics: Record<string, MetricCapability>;
    accountMetrics?: Record<string, MetricCapability>;
  }
>;

export type InspectTarget = {
  id: string;
  title: string | null;
  status: string;
  lastSyncedAt?: string | null;
};

const METRIC_COLUMNS = ["views", "engagementRate", "averageViewedPercentage", "viewsPerDay"] as const;
type MetricColumnKey = (typeof METRIC_COLUMNS)[number];
type SortDirection = "asc" | "desc";

function visibleMetricColumns(capabilities: DashboardCapabilities): MetricColumnKey[] {
  return METRIC_COLUMNS.filter((key) =>
    Object.values(capabilities).some((provider) => provider.metrics[key]?.available === true),
  );
}

function columnMeta(
  capabilities: DashboardCapabilities,
  key: MetricColumnKey,
  activePlatform: string | null,
  items: LeaderboardItem[],
): { label: string; title: string | undefined } {
  const providerKeys = Object.keys(capabilities);
  if (key === "views") {
    const scopedProvider = activePlatform ?? (providerKeys.length === 1 ? providerKeys[0]! : null);
    if (scopedProvider) {
      const cap = capabilities[scopedProvider]?.metrics.views;
      return {
        label: cap?.label ?? `${providerDisplayName(scopedProvider)} views`,
        title: cap?.semantics ?? "Native platform view count.",
      };
    }
    return {
      label: "Views",
      title: "Native or combined cross-platform views (directional across platforms).",
    };
  }
  if (key === "engagementRate") {
    const withFormula = items.find(
      (item) => item.derived.engagementRateInputs.length > 0 && item.derived.engagementRateDenominator,
    );
    const title = withFormula
      ? `Interactions (${withFormula.derived.engagementRateInputs.join(", ")}) divided by ${withFormula.derived.engagementRateDenominator ?? "views"}.`
      : "Available interactions divided by views.";
    return { label: "Engagement rate", title };
  }
  for (const provider of Object.values(capabilities)) {
    const def = provider.metrics[key];
    if (def) return { label: def.label, title: def.semantics };
  }
  return { label: key, title: undefined };
}

function metricCellValue(
  item: Pick<SafeContentItem, "metrics" | "derived">,
  key: MetricColumnKey,
): number | null | undefined {
  if (key === "engagementRate") return item.derived.engagementRate;
  if (key === "viewsPerDay") return item.derived.viewsPerDay;
  return item.metrics[key];
}

function SortableHeader({
  label,
  sortKey,
  activeSort,
  direction,
  title,
  alignRight,
  onSortChange,
}: {
  label: string;
  sortKey: string;
  activeSort: string;
  direction: string;
  title?: string | undefined;
  alignRight?: boolean;
  onSortChange: (sort: string, direction: SortDirection) => void;
}) {
  const active = activeSort === sortKey;
  const nextDirection: SortDirection = active && direction === "desc" ? "asc" : "desc";
  const ariaSort = active ? (direction === "asc" ? "ascending" : "descending") : "none";
  const sortState = active
    ? `currently sorted ${direction === "asc" ? "ascending" : "descending"}`
    : "not currently sorted";

  return (
    <th aria-sort={ariaSort} title={title} className={alignRight ? "num" : undefined}>
      <button
        type="button"
        className={`table-sort${active ? " active" : ""}`}
        aria-label={`Sort by ${label}; ${sortState}; activate to sort ${nextDirection === "asc" ? "ascending" : "descending"}`}
        onClick={() => onSortChange(sortKey, nextDirection)}
      >
        <span>{label}</span>
        <SortIcon size={13} direction={active ? (direction === "asc" ? "asc" : "desc") : "none"} />
      </button>
    </th>
  );
}

function PlatformSubRow({
  parent,
  entry,
  columns,
  onInspect,
}: {
  parent: LeaderboardItem;
  entry: PlatformBreakdownItem;
  columns: MetricColumnKey[];
  onInspect: (target: InspectTarget) => void;
}) {
  return (
    <tr className="platform-subrow">
      <td className="subrow-content-cell">
        <div className="subrow-header">
          <ProviderPip provider={entry.provider} showLabel={false} />
          {entry.permalink ? (
            <a className="subrow-link" href={entry.permalink} target="_blank" rel="noreferrer">
              <span>{providerDisplayName(entry.provider)} post</span>
              <ExternalLinkIcon size={12} />
            </a>
          ) : (
            <span>{providerDisplayName(entry.provider)} post</span>
          )}
          {entry.status !== "healthy" ? <span className={`status-tag ${entry.status}`}>{entry.status}</span> : null}
        </div>
      </td>
      <td className="cell-muted">{providerDisplayName(entry.provider)}</td>
      <td className="cell-muted tabular">{formatDate(entry.publishedAt)}</td>
      {columns.map((key) => (
        <td key={key} className="num tabular">{formatMetricByKey(key, metricCellValue(entry, key))}</td>
      ))}
      <td className="num tabular">{formatMetricByKey("percentileRank", entry.derived.percentileRank)}</td>
      <td className="action-col">
        <button
          type="button"
          className="row-inspect-btn"
          aria-label={`Details for ${parent.title ?? "Untitled"} on ${providerDisplayName(entry.provider)}`}
          onClick={() => onInspect({
            id: entry.id,
            title: parent.title,
            status: entry.status,
            lastSyncedAt: entry.lastSyncedAt,
          })}
        >
          <span>Details</span>
          <ChevronRightIcon size={14} />
        </button>
      </td>
    </tr>
  );
}

function MobileContentList({
  items,
  expandedId,
  sort,
  dir,
  onSortChange,
  onToggleExpand,
  onInspect,
}: {
  items: LeaderboardItem[];
  expandedId: string | null;
  sort: string;
  dir: string;
  onSortChange: (sort: string, direction: SortDirection) => void;
  onToggleExpand: (id: string) => void;
  onInspect: (target: InspectTarget) => void;
}) {
  return (
    <div className="mobile-content-list" aria-label="Leaderboard mobile list">
      <div className="mobile-sort-bar">
        <label className="mobile-sort-field">
          <span>Sort by</span>
          <select
            value={`${sort}:${dir}`}
            onChange={(event) => {
              const [nextSort, nextDir] = event.target.value.split(":");
              if (nextSort && (nextDir === "asc" || nextDir === "desc")) {
                onSortChange(nextSort, nextDir);
              }
            }}
          >
            <option value="percentileRank:desc">Global rank (high to low)</option>
            <option value="views:desc">Views (high to low)</option>
            <option value="engagementRate:desc">Engagement rate (high to low)</option>
            <option value="viewsPerDay:desc">Views / day (high to low)</option>
            <option value="publishedAt:desc">Published (newest first)</option>
            <option value="publishedAt:asc">Published (oldest first)</option>
          </select>
        </label>
      </div>
      {items.map((item) => {
        const isMerged = Array.isArray(item.platforms) && item.platforms.length > 1;
        const expanded = expandedId === item.id;
        return (
          <article className="mobile-content-item" key={item.id}>
            <div className="mobile-content-top">
              {item.thumbnailUrl ? (
                <img className="thumb" src={item.thumbnailUrl} alt="" />
              ) : (
                <span className="thumb thumb-fallback" aria-hidden="true"><PlayThumbIcon size={14} /></span>
              )}
              <div className="mobile-content-copy">
                <button
                  type="button"
                  className="mobile-title-btn"
                  onClick={() => (isMerged ? onToggleExpand(item.id) : onInspect({
                    id: item.id, title: item.title, status: item.status, lastSyncedAt: item.lastSyncedAt,
                  }))}
                >
                  {item.title ?? "Untitled"}
                </button>
                <div className="content-meta-line">
                  {isMerged ? (
                    item.platforms!.map((entry) => <ProviderPip key={entry.id} provider={entry.provider} compact />)
                  ) : (
                    <ProviderPip provider={item.provider} compact />
                  )}
                  <span className="cell-muted">{formatDate(item.publishedAt)}</span>
                  {item.status !== "healthy" ? <span className={`status-tag ${item.status}`}>{item.status}</span> : null}
                </div>
              </div>
            </div>

            <div className="mobile-content-stats">
              <div>
                <span className="mobile-stat-label">{isMerged ? "Combined views" : "Views"}</span>
                <strong className="tabular">{formatMetricByKey("views", item.metrics.views)}</strong>
              </div>
              <div>
                <span className="mobile-stat-label">Engagement</span>
                <strong className="tabular">{formatMetricByKey("engagementRate", item.derived.engagementRate)}</strong>
              </div>
              <div>
                <span className="mobile-stat-label">Rank</span>
                <strong className="tabular">{formatMetricByKey("percentileRank", item.derived.percentileRank)}</strong>
              </div>
              <button
                type="button"
                className="row-inspect-btn"
                onClick={() => (isMerged ? onToggleExpand(item.id) : onInspect({
                  id: item.id, title: item.title, status: item.status, lastSyncedAt: item.lastSyncedAt,
                }))}
              >
                <span>{isMerged ? (expanded ? "Collapse" : "Platforms") : "Details"}</span>
                {isMerged && expanded ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
              </button>
            </div>

            {isMerged && expanded ? (
              <div className="mobile-subrows">
                {item.platforms!.map((entry) => (
                  <div className="mobile-subrow" key={entry.id}>
                    <ProviderPip provider={entry.provider} compact />
                    <span className="tabular">{formatMetricByKey("views", entry.metrics.views)}</span>
                    <span className="tabular">{formatMetricByKey("engagementRate", entry.derived.engagementRate)}</span>
                    <button
                      type="button"
                      className="row-inspect-btn"
                      onClick={() => onInspect({
                        id: entry.id, title: item.title, status: entry.status, lastSyncedAt: entry.lastSyncedAt,
                      })}
                    >
                      Details
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
          </article>
        );
      })}
    </div>
  );
}

type ContentTableProps = {
  items: LeaderboardItem[];
  capabilities: DashboardCapabilities;
  activePlatform?: string | null;
  sort: string;
  dir: string;
  onSortChange: (sort: string, direction: SortDirection) => void;
  onInspect: (target: InspectTarget) => void;
};

function useIsMobileViewport(): boolean {
  const [mobile, setMobile] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 768px)").matches
      : false,
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(max-width: 768px)");
    const onChange = (event: MediaQueryListEvent) => setMobile(event.matches);
    setMobile(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return mobile;
}

export function ContentTable({
  items,
  capabilities,
  activePlatform = null,
  sort,
  dir,
  onSortChange,
  onInspect,
}: ContentTableProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const isMobile = useIsMobileViewport();
  const columns = visibleMetricColumns(capabilities);
  const hasAnyMerged = items.some((entry) => Array.isArray(entry.platforms) && entry.platforms.length > 1);

  const toggleExpand = (id: string) => setExpandedId((current) => (current === id ? null : id));

  if (isMobile) {
    return (
      <MobileContentList
        items={items}
        expandedId={expandedId}
        sort={sort}
        dir={dir}
        onSortChange={onSortChange}
        onToggleExpand={toggleExpand}
        onInspect={onInspect}
      />
    );
  }

  return (
    <div className="table-scroll desktop-table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Content</th>
              <th>Platform</th>
              <SortableHeader label="Published" sortKey="publishedAt" activeSort={sort} direction={dir} onSortChange={onSortChange} />
              {columns.map((key) => {
                const meta = columnMeta(capabilities, key, activePlatform, items);
                return (
                  <SortableHeader
                    key={key}
                    label={meta.label}
                    sortKey={key}
                    activeSort={sort}
                    direction={dir}
                    title={meta.title}
                    alignRight
                    onSortChange={onSortChange}
                  />
                );
              })}
              <SortableHeader
                label="Global rank"
                sortKey="percentileRank"
                activeSort={sort}
                direction={dir}
                title="Global view percentile across all short-form content; native view counts are directional across platforms."
                alignRight
                onSortChange={onSortChange}
              />
              <th className="action-col"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const isMerged = Array.isArray(item.platforms) && item.platforms.length > 1;
              const expanded = expandedId === item.id;
              return (
                <Fragment key={item.id}>
                  <tr
                    className={isMerged ? "merged-row" : "clickable-row"}
                    onClick={() => (isMerged ? toggleExpand(item.id) : onInspect({
                      id: item.id, title: item.title, status: item.status, lastSyncedAt: item.lastSyncedAt,
                    }))}
                  >
                    <td>
                      <div className="content-title-cell">
                        {isMerged ? (
                          <button
                            type="button"
                            className="expand-chevron"
                            aria-expanded={expanded}
                            aria-label={`${expanded ? "Collapse" : "Expand"} ${item.title ?? "Untitled"}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              toggleExpand(item.id);
                            }}
                          >
                            {expanded ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
                          </button>
                        ) : hasAnyMerged ? (
                          <span className="expand-chevron-spacer" aria-hidden="true" />
                        ) : null}
                        {item.thumbnailUrl ? (
                          <img className="thumb" src={item.thumbnailUrl} alt="" />
                        ) : (
                          <span className="thumb thumb-fallback" aria-hidden="true"><PlayThumbIcon size={14} /></span>
                        )}
                        <div className="content-title-stack">
                          {isMerged ? (
                            <span className="content-title-text">{item.title ?? "Untitled"}</span>
                          ) : item.permalink ? (
                            <a
                              className="content-title-link"
                              href={item.permalink}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(event) => event.stopPropagation()}
                            >
                              {item.title ?? "Untitled"}
                            </a>
                          ) : (
                            <span className="content-title-text">{item.title ?? "Untitled"}</span>
                          )}
                          {item.status !== "healthy" ? (
                            <span className={`status-tag ${item.status}`}>{item.status}</span>
                          ) : null}
                        </div>
                      </div>
                    </td>
                    <td>
                      {isMerged ? (
                        <div className="platform-pip-stack">
                          {item.platforms!.map((entry) => (
                            <ProviderPip key={entry.id} provider={entry.provider} compact />
                          ))}
                        </div>
                      ) : (
                        <ProviderPip provider={item.provider} compact />
                      )}
                    </td>
                    <td className="cell-muted tabular">{formatDate(item.publishedAt)}</td>
                    {columns.map((key) => {
                      const partialAvgProviders = key === "averageViewedPercentage" && isMerged
                        ? item.platforms!.filter((entry) => entry.metrics.averageViewedPercentage !== null)
                        : [];
                      const isPartialAvg = partialAvgProviders.length > 0 && partialAvgProviders.length < (item.platforms?.length ?? 0);
                      return (
                        <td key={key} className="num tabular">
                          {key === "views" && isMerged ? (
                            <div className="views-cell-stack">
                              <strong>{formatMetricByKey(key, metricCellValue(item, key))}</strong>
                              <PlatformShareBar
                                entries={item.platforms!.map((entry) => ({
                                  id: entry.id,
                                  provider: entry.provider,
                                  views: entry.metrics.views ?? null,
                                }))}
                              />
                            </div>
                          ) : isPartialAvg ? (
                            <div className="views-cell-stack">
                              <span>{formatMetricByKey(key, metricCellValue(item, key))}</span>
                              <span className="views-caption">
                                {partialAvgProviders.map((p) => providerDisplayName(p.provider)).join(", ")} only
                              </span>
                            </div>
                          ) : (
                            formatMetricByKey(key, metricCellValue(item, key))
                          )}
                        </td>
                      );
                    })}
                    <td className="num tabular">{formatMetricByKey("percentileRank", item.derived.percentileRank)}</td>
                    <td className="action-col">
                      {isMerged ? (
                        <button
                          type="button"
                          className="row-inspect-btn"
                          aria-expanded={expanded}
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleExpand(item.id);
                          }}
                        >
                          <span>{expanded ? "Collapse" : "Expand"}</span>
                          {expanded ? <ChevronUpIcon size={14} /> : <ChevronRightIcon size={14} />}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="row-inspect-btn"
                          aria-label={`View details for ${item.title ?? "Untitled"}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            onInspect({
                              id: item.id, title: item.title, status: item.status, lastSyncedAt: item.lastSyncedAt,
                            });
                          }}
                        >
                          <span>Details</span>
                          <ChevronRightIcon size={14} />
                        </button>
                      )}
                    </td>
                  </tr>
                  {expanded && isMerged
                    ? item.platforms!.map((entry) => (
                        <PlatformSubRow
                          key={`${item.id}-${entry.id}`}
                          parent={item}
                          entry={entry}
                          columns={columns}
                          onInspect={onInspect}
                        />
                      ))
                    : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
  );
}
