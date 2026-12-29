import { useEffect, useState } from "react";

import type { OverviewTopContent } from "../../src/services/overview.js";
import { formatDate, formatInteger, providerDisplayName } from "../format.js";
import { ChevronRightIcon, PlayThumbIcon } from "./Icons.js";
import { PlatformShareBar, ProviderPip } from "./PlatformShareBar.js";

function useIsNarrow(): boolean {
  const [narrow, setNarrow] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 768px)").matches
      : false,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(max-width: 768px)");
    const onChange = (event: MediaQueryListEvent) => setNarrow(event.matches);
    setNarrow(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return narrow;
}

type TopContentListProps = {
  items: OverviewTopContent[];
  onInspect?: ((target: { id: string; title: string | null; status: string; lastSyncedAt?: string | null }) => void) | undefined;
  description?: string | undefined;
  emptyMessage?: string | undefined;
};

export function TopContentList({
  items,
  onInspect,
  description = "Top five short-form items ranked by native or combined views.",
  emptyMessage = "No short-form content reported.",
}: TopContentListProps) {
  const visibleItems = items.slice(0, 5);
  const isNarrow = useIsNarrow();

  return (
    <section className="panel" aria-labelledby="top-content-heading">
      <div className="panel-head">
        <div>
          <h2 id="top-content-heading">Top content</h2>
          <p className="panel-sub">{description}</p>
        </div>
      </div>

      {visibleItems.length === 0 ? (
        <p className="empty-inline">{emptyMessage}</p>
      ) : isNarrow ? (
        <div className="mobile-content-list">
          {visibleItems.map((item) => {
            const isMerged = Array.isArray(item.platforms) && item.platforms.length > 1;
            return (
              <article className="mobile-content-item" key={item.id}>
                <div className="mobile-content-top">
                  {item.thumbnailUrl ? (
                    <img className="thumb" src={item.thumbnailUrl} alt="" />
                  ) : (
                    <span className="thumb thumb-fallback" aria-hidden="true"><PlayThumbIcon size={14} /></span>
                  )}
                  <div className="mobile-content-copy">
                    <span className="mobile-title-btn">{item.title ?? "Untitled"}</span>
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
                    <span className="mobile-stat-label">{isMerged ? "Combined views" : `${providerDisplayName(item.provider)} views`}</span>
                    <strong className="tabular">{formatInteger(item.nativeViews)}</strong>
                  </div>
                  <div style={{ gridColumn: "span 2" }}>
                    <span className="mobile-stat-label">Account</span>
                    <span className="cell-muted" style={{ fontSize: "0.8rem" }}>{item.accountName}</span>
                  </div>
                  {onInspect ? (
                    <button
                      type="button"
                      className="row-inspect-btn"
                      aria-label={`View details for ${item.title ?? "Untitled"}`}
                      onClick={() => onInspect({ id: item.id, title: item.title, status: item.status })}
                    >
                      <span>Details</span>
                      <ChevronRightIcon size={14} />
                    </button>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="table-scroll">
          <table className="data-table top-content-table">
            <thead>
              <tr>
                <th>Content</th>
                <th>Account</th>
                <th>Published</th>
                <th className="num">Views</th>
                {onInspect ? <th className="action-col"><span className="sr-only">Inspect</span></th> : null}
              </tr>
            </thead>
            <tbody>
              {visibleItems.map((item) => {
                const isMerged = Array.isArray(item.platforms) && item.platforms.length > 1;
                return (
                  <tr
                    key={item.id}
                    className={onInspect ? "clickable-row" : undefined}
                    onClick={onInspect ? () => onInspect({ id: item.id, title: item.title, status: item.status }) : undefined}
                  >
                    <td>
                      <div className="content-title-cell">
                        {item.thumbnailUrl ? (
                          <img className="thumb" src={item.thumbnailUrl} alt="" />
                        ) : (
                          <span className="thumb thumb-fallback" aria-hidden="true">
                            <PlayThumbIcon size={14} />
                          </span>
                        )}
                        <div className="content-title-stack">
                          <span className="content-title-text">{item.title ?? "Untitled"}</span>
                          <div className="content-meta-line">
                            {isMerged ? (
                              item.platforms!.map((entry) => (
                                <ProviderPip key={entry.id} provider={entry.provider} compact />
                              ))
                            ) : (
                              <ProviderPip provider={item.provider} compact />
                            )}
                            {item.status !== "healthy" ? (
                              <span className={`status-tag ${item.status}`}>{item.status}</span>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="cell-muted">{item.accountName}</td>
                    <td className="cell-muted tabular">{formatDate(item.publishedAt)}</td>
                    <td className="num">
                      <div className="views-cell-stack">
                        <strong className="tabular">{formatInteger(item.nativeViews)}</strong>
                        {isMerged ? (
                          <PlatformShareBar
                            entries={item.platforms!.map((entry) => ({
                              id: entry.id,
                              provider: entry.provider,
                              views: entry.nativeViews,
                            }))}
                          />
                        ) : (
                          <span className="views-caption">{providerDisplayName(item.provider)} views</span>
                        )}
                      </div>
                    </td>
                    {onInspect ? (
                      <td className="action-col">
                        <button
                          type="button"
                          className="row-inspect-btn"
                          aria-label={`View details for ${item.title ?? "Untitled"}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            onInspect({ id: item.id, title: item.title, status: item.status });
                          }}
                        >
                          <span>Details</span>
                          <ChevronRightIcon size={14} />
                        </button>
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
