import { formatCompact, formatRelativeSync, providerColor, providerDisplayName } from "../format.js";
import type { ThemeMode } from "../hooks.js";
import {
  AlertIcon,
  CloseIcon,
  LeaderboardIcon,
  LogoutIcon,
  MoonIcon,
  OverviewIcon,
  PlusIcon,
  SetupIcon,
  SunIcon,
  SyncIcon,
} from "./Icons.js";

export type DashboardAccount = {
  id: string;
  provider: string;
  displayName: string;
  status: string;
  followerCount?: number | null;
  lastSuccessfulSync?: string | null;
  errorMessage?: string | null;
};

type SidebarProps = {
  activeView: "overview" | "leaderboard" | "accountAnalytics" | "setup";
  accounts: DashboardAccount[];
  selectedAccountId: string | null;
  syncingAccountIds: ReadonlySet<string>;
  mobileOpen: boolean;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onCloseMobile: () => void;
  onNavigate: (view: "overview" | "leaderboard" | "setup") => void;
  onSelectAccount: (accountId: string) => void;
  onPrefetchAccount?: (accountId: string) => void;
  onSyncAccount: (accountId: string) => void;
  onSignOut: () => void;
};

export function Sidebar({
  activeView,
  accounts,
  selectedAccountId,
  syncingAccountIds,
  mobileOpen,
  theme,
  onToggleTheme,
  onCloseMobile,
  onNavigate,
  onSelectAccount,
  onPrefetchAccount,
  onSyncAccount,
  onSignOut,
}: SidebarProps) {
  const navTo = (view: "overview" | "leaderboard" | "setup") => {
    onNavigate(view);
    onCloseMobile();
  };

  const selectAccount = (accountId: string) => {
    onSelectAccount(accountId);
    onCloseMobile();
  };

  return (
    <>
      {mobileOpen ? (
        <div
          className="rail-backdrop"
          aria-hidden="true"
          onClick={onCloseMobile}
        />
      ) : null}
      <aside
        className={`rail${mobileOpen ? " open" : ""}`}
        aria-label="Primary navigation"
      >
        <div className="rail-brand">
          <div className="rail-brand-mark">
            <span className="rail-brand-dot" aria-hidden="true" />
            <span className="rail-brand-title">Short-form Analytics</span>
          </div>
          <button
            type="button"
            className="rail-close"
            aria-label="Close navigation menu"
            onClick={onCloseMobile}
          >
            <CloseIcon size={16} />
          </button>
        </div>

        <nav className="rail-nav" aria-label="Dashboard views">
          <button
            type="button"
            className={`rail-link${activeView === "overview" ? " active" : ""}`}
            aria-current={activeView === "overview" ? "page" : undefined}
            onClick={() => navTo("overview")}
          >
            <OverviewIcon size={15} />
            <span>Overview</span>
          </button>
          <button
            type="button"
            className={`rail-link${activeView === "leaderboard" ? " active" : ""}`}
            aria-current={activeView === "leaderboard" ? "page" : undefined}
            onClick={() => navTo("leaderboard")}
          >
            <LeaderboardIcon size={15} />
            <span>Leaderboard</span>
          </button>
        </nav>

        <section className="rail-accounts" aria-label="Connected accounts">
          <div className="rail-section-head">
            <span>Accounts</span>
            <span className="rail-count">{accounts.length}</span>
          </div>

          {accounts.length === 0 ? (
            <div className="rail-empty">
              <p>No channel connected yet.</p>
              <button type="button" className="rail-add-inline" onClick={() => navTo("setup")}>
                <PlusIcon size={13} />
                <span>Connect provider</span>
              </button>
            </div>
          ) : (
            <ul className="rail-account-list">
              {accounts.map((account) => {
                const isSelected = activeView === "accountAnalytics" && selectedAccountId === account.id;
                const isSyncing = syncingAccountIds.has(account.id);
                const needsReconnect = account.status === "stale" || account.status === "error";
                const metaParts: string[] = [];
                if (account.followerCount !== undefined && account.followerCount !== null) {
                  metaParts.push(formatCompact(account.followerCount));
                }
                if (needsReconnect) {
                  metaParts.push(account.status);
                } else if (account.lastSuccessfulSync) {
                  metaParts.push(formatRelativeSync(account.lastSuccessfulSync));
                } else {
                  metaParts.push(providerDisplayName(account.provider));
                }

                return (
                  <li key={account.id} className={`rail-account-item${isSelected ? " active" : ""}`}>
                    <button
                      type="button"
                      className="rail-account-btn"
                      aria-current={isSelected ? "page" : undefined}
                      aria-label={`View analytics for ${account.displayName}`}
                      onMouseEnter={() => onPrefetchAccount?.(account.id)}
                      onFocus={() => onPrefetchAccount?.(account.id)}
                      onClick={() => selectAccount(account.id)}
                    >
                      <span
                        className="provider-dot"
                        style={{ backgroundColor: providerColor(account.provider) }}
                        aria-hidden="true"
                      />
                      <span className="rail-account-copy">
                        <span className="rail-account-name">{account.displayName}</span>
                        <span className={`rail-account-meta${needsReconnect ? " warn" : ""}`}>
                          {metaParts.join(" · ")}
                        </span>
                      </span>
                    </button>
                    <div className="rail-account-actions">
                      {needsReconnect ? (
                        <a
                          className="rail-icon-btn warn"
                          href={`/api/providers/${encodeURIComponent(account.provider)}/connect/start`}
                          title={account.errorMessage ?? `Reconnect ${providerDisplayName(account.provider)}`}
                          aria-label={`Reconnect ${account.displayName}`}
                        >
                          <AlertIcon size={14} />
                        </a>
                      ) : null}
                      <button
                        type="button"
                        className={`rail-icon-btn${isSyncing ? " spinning" : ""}`}
                        disabled={isSyncing}
                        title={isSyncing ? "Syncing…" : `Sync ${account.displayName}`}
                        aria-label={`Sync now for ${account.displayName}`}
                        onClick={() => onSyncAccount(account.id)}
                      >
                        <SyncIcon size={14} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <div className="rail-footer">
          <button
            type="button"
            className="rail-link muted-action"
            aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            onClick={onToggleTheme}
          >
            {theme === "dark" ? <SunIcon size={15} /> : <MoonIcon size={15} />}
            <span>{theme === "dark" ? "Light mode" : "Dark mode"}</span>
          </button>
          <button
            type="button"
            className={`rail-link${activeView === "setup" ? " active" : ""}`}
            aria-current={activeView === "setup" ? "page" : undefined}
            onClick={() => navTo("setup")}
          >
            <SetupIcon size={15} />
            <span>Add account & setup</span>
          </button>
          <button type="button" className="rail-link muted-action" onClick={onSignOut}>
            <LogoutIcon size={15} />
            <span>Sign out</span>
          </button>
        </div>
      </aside>
    </>
  );
}
