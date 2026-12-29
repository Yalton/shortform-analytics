import { useState } from "react";

import type {
  Delta,
  OverviewAudienceSeries,
  OverviewSummary,
  OverviewTopContent,
  PlatformOverview,
  RateSummary,
} from "../../src/services/overview.js";
import type { ContentDetail } from "../../src/services/leaderboard.js";
import { ContentDetailDrawer, type DrawerState } from "../components/ContentDetailDrawer.js";
import type { DashboardCapabilities, InspectTarget } from "../components/ContentTable.js";
import { OverviewSummaryStrip } from "../components/OverviewSummaryStrip.js";
import { PlatformMatrix } from "../components/PlatformMatrix.js";
import { TopContentList } from "../components/TopContentList.js";

export type { Delta, PlatformOverview, RateSummary };

type OverviewViewProps = {
  platforms: PlatformOverview[];
  summary?: OverviewSummary | undefined;
  audience?: OverviewAudienceSeries[] | undefined;
  topContent?: OverviewTopContent[] | undefined;
  capabilities?: DashboardCapabilities | undefined;
  loadDetail?: ((contentId: string) => Promise<ContentDetail>) | undefined;
  onInspect?: ((target: InspectTarget) => void) | undefined;
  onSelectAccount?: ((accountId: string) => void) | undefined;
};

export function OverviewView({
  platforms,
  summary = { accountCount: 0, shortFormCount: 0, providers: [] },
  audience = [],
  topContent = [],
  capabilities = {},
  loadDetail,
  onInspect,
  onSelectAccount,
}: OverviewViewProps) {
  const [localDrawer, setLocalDrawer] = useState<DrawerState>({ status: "closed" });
  const [lastTarget, setLastTarget] = useState<InspectTarget | null>(null);

  const openLocalDetail = (target: InspectTarget) => {
    if (!loadDetail) return;
    setLastTarget(target);
    setLocalDrawer({ status: "loading", contentId: target.id, title: target.title });
    void loadDetail(target.id)
      .then((detail) => setLocalDrawer({ status: "loaded", contentId: target.id, detail }))
      .catch((error: unknown) => {
        const message = error instanceof Error && error.message.length > 0
          ? error.message
          : "Could not load content details.";
        setLocalDrawer({ status: "error", contentId: target.id, title: target.title, message });
      });
  };

  const inspectHandler = onInspect ?? (loadDetail ? openLocalDetail : undefined);
  const latestSync = platforms
    .map((p) => p.lastSuccessfulSync)
    .filter((v): v is string => Boolean(v))
    .sort()
    .at(-1) ?? null;
  const staleCount = audience.filter((a) => a.status === "stale" || a.status === "error").length
    || platforms.filter((p) => p.status === "stale" || p.status === "error").length;

  return (
    <div className="view-stack">
      <OverviewSummaryStrip summary={summary} latestSync={latestSync} staleCount={staleCount} />
      <PlatformMatrix platforms={platforms} audience={audience} onSelectAccount={onSelectAccount} />
      <TopContentList items={topContent} onInspect={inspectHandler} />
      {!onInspect ? (
        <ContentDetailDrawer
          state={localDrawer}
          capabilities={capabilities}
          onClose={() => setLocalDrawer({ status: "closed" })}
          onRetry={() => {
            if (lastTarget) openLocalDetail(lastTarget);
          }}
        />
      ) : null}
    </div>
  );
}
