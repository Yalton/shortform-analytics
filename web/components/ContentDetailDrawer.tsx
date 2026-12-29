import { useEffect } from "react";

import type { ContentDetail } from "../../src/services/leaderboard.js";
import { CloseIcon } from "./Icons.js";
import { ContentDetailPanel } from "./ContentDetailPanel.js";
import type { DashboardCapabilities } from "./ContentTable.js";

export type DrawerState =
  | { status: "closed" }
  | { status: "loading"; contentId: string; title: string | null }
  | { status: "error"; contentId: string; title: string | null; message: string }
  | { status: "loaded"; contentId: string; detail: ContentDetail };

type ContentDetailDrawerProps = {
  state: DrawerState;
  capabilities: DashboardCapabilities;
  onClose: () => void;
  onRetry: () => void;
};

export function ContentDetailDrawer({
  state,
  capabilities,
  onClose,
  onRetry,
}: ContentDetailDrawerProps) {
  const isOpen = state.status !== "closed";

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const headingTitle = state.status === "loaded"
    ? (state.detail.title ?? "Content details")
    : (state.title ?? "Content details");

  return (
    <div className="drawer-layer">
      <div className="drawer-backdrop" aria-hidden="true" onClick={onClose} />
      <aside
        className="drawer-panel"
        role="dialog"
        aria-modal="true"
        aria-label={headingTitle}
      >
        <div className="drawer-topbar">
          <span className="drawer-topbar-title">Content inspector</span>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close content inspector"
            onClick={onClose}
          >
            <CloseIcon size={16} />
          </button>
        </div>

        <div className="drawer-body">
          {state.status === "loading" ? (
            <div className="drawer-skeleton" role="status">
              <p>Loading details…</p>
            </div>
          ) : null}

          {state.status === "error" ? (
            <div className="drawer-error" role="alert">
              <p>{state.message}</p>
              <button type="button" className="btn btn-secondary" onClick={onRetry}>
                Retry
              </button>
            </div>
          ) : null}

          {state.status === "loaded" ? (
            <ContentDetailPanel detail={state.detail} capabilities={capabilities} />
          ) : null}
        </div>
      </aside>
    </div>
  );
}
