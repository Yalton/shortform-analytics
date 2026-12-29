import { useState } from "react";

import type { ContentDetail } from "../../src/services/leaderboard.js";
import { ContentDetailDrawer, type DrawerState } from "../components/ContentDetailDrawer.js";
import {
  ContentTable,
  type DashboardCapabilities,
  type InspectTarget,
  type LeaderboardItem,
} from "../components/ContentTable.js";
import { FilterBar, type AccountFilterOption, type LeaderboardQuery } from "../components/FilterBar.js";
import { DownloadIcon } from "../components/Icons.js";
import { buildLeaderboardCsv, downloadCsv } from "../csv.js";

export type { LeaderboardQuery } from "../components/FilterBar.js";

type LeaderboardViewProps = {
  items: LeaderboardItem[];
  capabilities: DashboardCapabilities;
  accounts: AccountFilterOption[];
  contentIsCurrent: boolean;
  loadDetail?: ((contentId: string) => Promise<ContentDetail>) | undefined;
  onInspect?: ((target: InspectTarget) => void) | undefined;
  query: LeaderboardQuery;
  onQueryChange: (next: LeaderboardQuery) => void;
  nextCursor: string | null;
  onLoadMore: () => void;
};

export function LeaderboardView(props: LeaderboardViewProps) {
  const [localDrawer, setLocalDrawer] = useState<DrawerState>({ status: "closed" });
  const [lastTarget, setLastTarget] = useState<InspectTarget | null>(null);
  const providers = Object.keys(props.capabilities);

  const openLocalDetail = (target: InspectTarget) => {
    if (!props.loadDetail) return;
    setLastTarget(target);
    setLocalDrawer({ status: "loading", contentId: target.id, title: target.title });
    void props.loadDetail(target.id)
      .then((detail) => setLocalDrawer({ status: "loaded", contentId: target.id, detail }))
      .catch((error: unknown) => {
        const message = error instanceof Error && error.message.length > 0
          ? error.message
          : "Could not load content details.";
        setLocalDrawer({ status: "error", contentId: target.id, title: target.title, message });
      });
  };

  const inspectHandler = props.onInspect ?? openLocalDetail;

  const exportCsv = () => {
    downloadCsv(
      "shortform-leaderboard.csv",
      buildLeaderboardCsv(props.items, props.capabilities, props.accounts),
    );
  };

  return (
    <section className="panel leaderboard-panel">
      <div className="panel-head">
        <div>
          <h2>Short-form inventory</h2>
          <p className="panel-sub">
            Cross-posted rows show directional combined totals; expand any row for provider-specific metrics.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={props.items.length === 0 || !props.contentIsCurrent}
          title="Export loaded rows matching the current filters"
          onClick={exportCsv}
        >
          <DownloadIcon size={14} />
          <span>Export CSV</span>
        </button>
      </div>

      <FilterBar
        query={props.query}
        onQueryChange={props.onQueryChange}
        providers={providers}
        accounts={props.accounts}
      />

      {props.items.length === 0 ? (
        <p className="empty-inline">No content matches these filters.</p>
      ) : (
        <ContentTable
          items={props.items}
          capabilities={props.capabilities}
          activePlatform={props.query.platform}
          sort={props.query.sort}
          dir={props.query.dir}
          onSortChange={(sort, dir) => props.onQueryChange({ ...props.query, sort, dir })}
          onInspect={inspectHandler}
        />
      )}

      {props.nextCursor ? (
        <div className="panel-footer">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={!props.contentIsCurrent}
            onClick={props.onLoadMore}
          >
            Load more
          </button>
        </div>
      ) : null}

      {!props.onInspect ? (
        <ContentDetailDrawer
          state={localDrawer}
          capabilities={props.capabilities}
          onClose={() => setLocalDrawer({ status: "closed" })}
          onRetry={() => {
            if (lastTarget) openLocalDetail(lastTarget);
          }}
        />
      ) : null}
    </section>
  );
}
