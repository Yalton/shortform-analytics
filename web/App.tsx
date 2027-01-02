import { useCallback, useEffect, useRef, useState } from "react";

import type { BackfillSelection } from "../src/domain/setup.js";
import type { ProviderName } from "../src/providers/types.js";
import type { OverviewAudienceSeries, OverviewSummary, OverviewTopContent } from "../src/services/overview.js";
import type {
  SaveProviderConfigInput,
  SetupContext,
  SetupInitialSyncResult,
  SetupProviderInfo,
} from "../src/services/setup.js";
import { ContentDetailDrawer } from "./components/ContentDetailDrawer.js";
import type { DashboardCapabilities, LeaderboardItem } from "./components/ContentTable.js";
import type { LeaderboardQuery } from "./components/FilterBar.js";
import { AlertIcon, MenuIcon, SyncIcon } from "./components/Icons.js";
import { Sidebar, type DashboardAccount } from "./components/Sidebar.js";
import { providerDisplayName } from "./format.js";
import { useAccountAnalyticsLoader, useContentDrawer, useTheme } from "./hooks.js";
import { AccountAnalyticsView } from "./views/AccountAnalytics.js";
import { AuthView } from "./views/Auth.js";
import { LeaderboardView } from "./views/Leaderboard.js";
import { OverviewView, type PlatformOverview } from "./views/Overview.js";
import { SetupView } from "./views/Setup.js";

export type { DashboardAccount } from "./components/Sidebar.js";
export type { DashboardCapabilities, LeaderboardItem } from "./components/ContentTable.js";
export type { LeaderboardQuery } from "./components/FilterBar.js";

export type AppState = {
  authenticated: boolean;
  configured?: boolean;
  accounts: DashboardAccount[];
  platforms: PlatformOverview[];
  summary?: OverviewSummary;
  audience?: OverviewAudienceSeries[];
  topContent?: OverviewTopContent[];
  content: LeaderboardItem[];
  nextCursor: string | null;
  capabilities: DashboardCapabilities;
  setupContext?: SetupContext | null;
};

type AppProps = { initialState?: AppState };
type DashboardView = "overview" | "leaderboard" | "accountAnalytics" | "setup";

const DEFAULT_QUERY: LeaderboardQuery = {
  platform: null,
  accountId: null,
  contentType: "short",
  sort: "percentileRank",
  dir: "desc",
  search: null,
};

const emptyState: AppState = {
  authenticated: false,
  accounts: [],
  platforms: [],
  summary: { accountCount: 0, shortFormCount: 0, providers: [] },
  audience: [],
  topContent: [],
  content: [],
  nextCursor: null,
  capabilities: {},
};

function buildContentParams(query: LeaderboardQuery, cursor: string | null): URLSearchParams {
  const params = new URLSearchParams();
  if (query.platform) params.set("platform", query.platform);
  if (query.accountId) params.set("accountId", query.accountId);
  if (query.contentType) params.set("contentType", query.contentType);
  if (query.from) params.set("from", query.from);
  if (query.to) params.set("to", query.to);
  if (query.search) params.set("q", query.search);
  if (query.sort) params.set("sort", query.sort);
  if (query.dir) params.set("dir", query.dir);
  if (cursor) params.set("cursor", cursor);
  return params;
}

function contentQueryKey(query: LeaderboardQuery): string {
  return buildContentParams(query, null).toString();
}

function setupNeedsAttention(context: SetupContext): boolean {
  return context.accounts.length === 0 || context.accounts.some(
    (account) => account.backfillMode === null || account.lastSuccessfulSync === null,
  );
}

function parseRouteHash(hash: string): { view: DashboardView; accountId: string | null } {
  const cleaned = hash.replace(/^#\/?/, "");
  if (cleaned === "leaderboard") return { view: "leaderboard", accountId: null };
  if (cleaned === "setup") return { view: "setup", accountId: null };
  if (cleaned.startsWith("accounts/")) {
    const id = decodeURIComponent(cleaned.slice("accounts/".length));
    if (id) return { view: "accountAnalytics", accountId: id };
  }
  return { view: "overview", accountId: null };
}

function writeRouteHash(view: DashboardView, accountId: string | null): void {
  if (typeof window === "undefined") return;
  const target = view === "leaderboard"
    ? "#leaderboard"
    : view === "setup"
      ? "#setup"
      : view === "accountAnalytics" && accountId
        ? `#accounts/${encodeURIComponent(accountId)}`
        : "#overview";
  if (window.location.hash !== target) {
    window.history.pushState(null, "", target);
  }
}

function GlobalAlertBanner({ accounts }: { accounts: DashboardAccount[] }) {
  const attention = accounts.filter((a) => a.status === "stale" || a.status === "error" || Boolean(a.errorMessage));
  if (attention.length === 0) return null;
  const primary = attention[0]!;
  return (
    <div className="global-alert" role="alert">
      <div className="global-alert-copy">
        <AlertIcon size={15} />
        <span>
          <strong>{primary.displayName}</strong>
          {primary.errorMessage ? `: ${primary.errorMessage}` : ` is ${primary.status}.`}
          {attention.length > 1 ? ` (+${attention.length - 1} more needing attention)` : ""}
        </span>
      </div>
      <a
        className="btn btn-secondary btn-sm"
        href={`/api/providers/${encodeURIComponent(primary.provider)}/connect/start`}
      >
        Reconnect {providerDisplayName(primary.provider)}
      </a>
    </div>
  );
}

function useDashboardData(initialState?: AppState) {
  const [state, setState] = useState<AppState>(initialState ?? emptyState);
  const [query, setQuery] = useState<LeaderboardQuery>(DEFAULT_QUERY);
  const [contentLoadedQueryKey, setContentLoadedQueryKey] = useState<string | null>(
    initialState ? contentQueryKey(DEFAULT_QUERY) : null,
  );
  const contentRequestId = useRef(0);
  const contentAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const activeKey = contentQueryKey(query);
  const activeKeyRef = useRef(activeKey);
  activeKeyRef.current = activeKey;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      contentRequestId.current += 1;
      contentAbortRef.current?.abort();
      contentAbortRef.current = null;
    };
  }, []);

  const loadAccountsAndOverview = useCallback(async () => {
    const [accountsRes, overviewRes] = await Promise.all([fetch("/api/accounts"), fetch("/api/overview")]);
    if (!accountsRes.ok || !overviewRes.ok) return;
    const accounts = (await accountsRes.json()) as { items: DashboardAccount[] };
    const overview = (await overviewRes.json()) as {
      platforms: PlatformOverview[];
      summary?: OverviewSummary;
      audience?: OverviewAudienceSeries[];
      topContent?: OverviewTopContent[];
    };
    if (!mountedRef.current) return;
    setState((current) => ({
      ...current,
      authenticated: true,
      configured: true,
      accounts: accounts.items,
      platforms: overview.platforms,
      summary: overview.summary ?? { accountCount: 0, shortFormCount: 0, providers: [] },
      audience: overview.audience ?? [],
      topContent: overview.topContent ?? [],
    }));
  }, []);

  const loadContent = useCallback(async (nextQuery: LeaderboardQuery, cursor: string | null = null) => {
    const requestedKey = contentQueryKey(nextQuery);
    if (!mountedRef.current || requestedKey !== activeKeyRef.current) return;
    const reqId = contentRequestId.current + 1;
    contentRequestId.current = reqId;
    contentAbortRef.current?.abort();
    const controller = new AbortController();
    contentAbortRef.current = controller;
    if (!cursor) setContentLoadedQueryKey(null);

    try {
      const response = await fetch(`/api/content?${buildContentParams(nextQuery, cursor).toString()}`, {
        signal: controller.signal,
      });
      if (!response.ok) return;
      const data = (await response.json()) as {
        items: LeaderboardItem[];
        nextCursor: string | null;
        capabilities?: DashboardCapabilities;
      };
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        reqId !== contentRequestId.current ||
        requestedKey !== activeKeyRef.current
      ) {
        return;
      }
      setState((current) => ({
        ...current,
        content: cursor ? [...current.content, ...data.items] : data.items,
        nextCursor: data.nextCursor,
        capabilities: data.capabilities ?? current.capabilities,
      }));
      if (!cursor) setContentLoadedQueryKey(requestedKey);
    } catch {
      // Ignore aborted or failed content fetches instead of emitting unhandled rejections.
    } finally {
      if (contentAbortRef.current === controller) {
        contentAbortRef.current = null;
      }
    }
  }, []);

  const loadSetupContext = useCallback(async () => {
    try {
      const response = await fetch("/api/setup/context");
      if (!response.ok) throw new Error("setup context unavailable");
      const setupContext = (await response.json()) as SetupContext;
      if (!mountedRef.current) return null;
      setState((current) => ({ ...current, setupContext }));
      return setupContext;
    } catch {
      if (mountedRef.current) setState((current) => ({ ...current, setupContext: null }));
      return null;
    }
  }, []);

  const loadDashboard = useCallback(async (isCancelled?: () => boolean) => {
    const cancelled = () => !mountedRef.current || Boolean(isCancelled?.());
    try {
      const [sessionRes, setupRes] = await Promise.all([fetch("/api/auth/session"), fetch("/api/setup/status")]);
      if (cancelled() || !sessionRes.ok || !setupRes.ok) return;
      const session = (await sessionRes.json()) as { authenticated: boolean };
      const setup = (await setupRes.json()) as { configured: boolean };
      if (cancelled()) return;
      if (!session.authenticated) {
        setState({ ...emptyState, configured: setup.configured });
        return;
      }
      await Promise.all([loadAccountsAndOverview(), loadSetupContext()]);
    } catch {
      // Ignore aborted or failed dashboard bootstrap fetches.
    }
  }, [loadAccountsAndOverview, loadSetupContext]);

  useEffect(() => {
    if (initialState) return;
    let cancelled = false;
    void loadDashboard(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [initialState, loadDashboard]);

  useEffect(() => {
    if (initialState || !state.authenticated) return;
    void loadContent(query);
    return () => {
      contentRequestId.current += 1;
      contentAbortRef.current?.abort();
      contentAbortRef.current = null;
    };
  }, [initialState, state.authenticated, query, loadContent]);

  return {
    state,
    setState,
    query,
    setQuery,
    contentIsCurrent: contentLoadedQueryKey === activeKey,
    loadAccountsAndOverview,
    loadContent,
    loadSetupContext,
    loadDashboard,
  };
}

export function App({ initialState }: AppProps) {
  const initialRoute = typeof window !== "undefined" && window.location.hash
    ? parseRouteHash(window.location.hash)
    : { view: "overview" as DashboardView, accountId: null };

  const data = useDashboardData(initialState);
  const analytics = useAccountAnalyticsLoader();
  const drawer = useContentDrawer();
  const { theme, toggleTheme } = useTheme();

  const [view, setView] = useState<DashboardView>(initialRoute.view);
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(initialRoute.accountId);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [bootstrapSecret, setBootstrapSecret] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [setupResults, setSetupResults] = useState<SetupInitialSyncResult[] | null>(null);
  const [setupDismissed, setSetupDismissed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [syncingAccountIds, setSyncingAccountIds] = useState<Set<string>>(() => new Set());

  const flashNotice = (text: string) => {
    setMessage(text);
    window.setTimeout(() => setMessage((cur) => (cur === text ? null : cur)), 5000);
  };

  const loadAccountAnalytics = analytics.load;
  useEffect(() => {
    const syncFromHash = () => {
      const parsed = parseRouteHash(window.location.hash);
      setView(parsed.view);
      setSelectedAccountId(parsed.accountId);
      if (parsed.view === "accountAnalytics" && parsed.accountId) {
        void loadAccountAnalytics(parsed.accountId, { from: null, to: null });
      }
    };
    window.addEventListener("popstate", syncFromHash);
    window.addEventListener("hashchange", syncFromHash);
    return () => {
      window.removeEventListener("popstate", syncFromHash);
      window.removeEventListener("hashchange", syncFromHash);
    };
  }, [loadAccountAnalytics]);

  const navigate = (nextView: "overview" | "leaderboard" | "setup") => {
    setView(nextView);
    if (nextView !== "setup") setSetupDismissed(true);
    if (nextView === "overview" || nextView === "leaderboard") {
      analytics.reset();
      setSelectedAccountId(null);
    }
    writeRouteHash(nextView, null);
  };

  const openAccountAnalytics = (accountId: string) => {
    setSelectedAccountId(accountId);
    setView("accountAnalytics");
    setSetupDismissed(true);
    writeRouteHash("accountAnalytics", accountId);
    void analytics.load(accountId, { from: null, to: null });
  };

  const syncAccount = async (accountId: string) => {
    if (syncingAccountIds.has(accountId)) return;
    setSyncingAccountIds((prev) => new Set(prev).add(accountId));
    flashNotice("Sync started.");
    try {
      await fetch(`/api/accounts/${accountId}/sync`, { method: "POST" });
      analytics.invalidate(accountId);
      await Promise.all([data.loadAccountsAndOverview(), data.loadContent(data.query)]);
      if (view === "accountAnalytics" && selectedAccountId === accountId) {
        await analytics.load(accountId, analytics.getActiveRange(), { force: true });
      }
      flashNotice("Sync completed.");
    } finally {
      setSyncingAccountIds((prev) => {
        const next = new Set(prev);
        next.delete(accountId);
        return next;
      });
    }
  };

  const submitAuth = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const isSetup = data.state.configured === false;
    const response = await fetch(isSetup ? "/api/setup" : "/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(isSetup ? { username, password, bootstrapSecret } : { username, password }),
    });
    if (!response.ok) {
      setMessage(isSetup ? "Setup could not be completed." : "Invalid username or password.");
      return;
    }
    if (isSetup) {
      setMessage("Administrator created. Log in to continue.");
      setBootstrapSecret("");
      data.setState((cur) => ({ ...cur, configured: true }));
      return;
    }
    setMessage(null);
    await data.loadDashboard();
  };

  const submitInitialSync = async (selection: BackfillSelection): Promise<SetupInitialSyncResult[]> => {
    const payload: { mode: BackfillSelection["mode"]; since?: string } = { mode: selection.mode };
    if (selection.since) payload.since = selection.since.toISOString().slice(0, 10);
    const response = await fetch("/api/setup/initial-sync", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!response.ok) throw new Error("initial sync failed");
    const body = (await response.json()) as { items: SetupInitialSyncResult[] };
    setSetupResults(body.items);
    return body.items;
  };

  const saveProviderConfig = async (
    provider: ProviderName,
    input: SaveProviderConfigInput,
  ): Promise<SetupProviderInfo> => {
    const response = await fetch(`/api/setup/providers/${encodeURIComponent(provider)}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    const body = (await response.json()) as { provider?: SetupProviderInfo; message?: string };
    if (!response.ok || !body.provider) {
      throw new Error(body.message ?? "Could not save provider credentials.");
    }
    const saved = body.provider;
    data.setState((current) => {
      if (!current.setupContext) return current;
      return {
        ...current,
        setupContext: {
          ...current.setupContext,
          providers: current.setupContext.providers.map((item) =>
            item.name === saved.name ? saved : item,
          ),
        },
      };
    });
    await data.loadSetupContext();
    return saved;
  };

  const deleteProviderConfig = async (provider: ProviderName): Promise<SetupProviderInfo> => {
    const response = await fetch(`/api/setup/providers/${encodeURIComponent(provider)}`, {
      method: "DELETE",
    });
    const body = (await response.json()) as { provider?: SetupProviderInfo; message?: string };
    if (!response.ok || !body.provider) {
      throw new Error(body.message ?? "Could not clear provider credentials.");
    }
    const updated = body.provider;
    data.setState((current) => {
      if (!current.setupContext) return current;
      return {
        ...current,
        setupContext: {
          ...current.setupContext,
          providers: current.setupContext.providers.map((item) =>
            item.name === updated.name ? updated : item,
          ),
        },
      };
    });
    await data.loadSetupContext();
    return updated;
  };

  if (!data.state.authenticated) {
    return (
      <AuthView
        configured={data.state.configured}
        message={message}
        username={username}
        password={password}
        bootstrapSecret={bootstrapSecret}
        onUsernameChange={setUsername}
        onPasswordChange={setPassword}
        onBootstrapSecretChange={setBootstrapSecret}
        onSubmit={submitAuth}
      />
    );
  }

  const setupContext = data.state.setupContext;
  const showSetup = Boolean(
    setupContext && (view === "setup" || (!setupDismissed && (setupNeedsAttention(setupContext) || setupResults !== null))),
  );
  if (showSetup && setupContext) {
    return (
      <SetupView
        context={setupContext}
        onInitialSync={submitInitialSync}
        onSaveProvider={saveProviderConfig}
        onDeleteProvider={deleteProviderConfig}
        onRefresh={async () => {
          await Promise.all([data.loadAccountsAndOverview(), data.loadContent(data.query), data.loadSetupContext()]);
        }}
        onContinueToDashboard={() => {
          setSetupDismissed(true);
          navigate("overview");
        }}
      />
    );
  }

  const selectedAccount = selectedAccountId
    ? data.state.accounts.find((account) => account.id === selectedAccountId) ?? null
    : null;

  return (
    <div className="workbench">
      <Sidebar
        activeView={view}
        accounts={data.state.accounts}
        selectedAccountId={selectedAccountId}
        syncingAccountIds={syncingAccountIds}
        mobileOpen={mobileMenuOpen}
        theme={theme}
        onToggleTheme={toggleTheme}
        onCloseMobile={() => setMobileMenuOpen(false)}
        onNavigate={navigate}
        onSelectAccount={openAccountAnalytics}
        onPrefetchAccount={analytics.prefetch}
        onSyncAccount={(id) => void syncAccount(id)}
        onSignOut={() => {
          void fetch("/api/auth/logout", { method: "POST" }).catch(() => undefined);
          analytics.invalidate();
          analytics.reset();
          data.setState({ ...emptyState, configured: true });
          setMessage(null);
          drawer.closeDrawer();
        }}
      />

      <div className="workspace">
        <header className="context-bar">
          <div className="context-bar-left">
            <button type="button" className="menu-toggle" aria-label="Open navigation menu" onClick={() => setMobileMenuOpen(true)}>
              <MenuIcon size={18} />
            </button>
            {view === "accountAnalytics" && selectedAccount ? (
              <nav className="breadcrumb" aria-label="Breadcrumb">
                <button type="button" className="breadcrumb-link" onClick={() => navigate("overview")}>Overview</button>
                <span aria-hidden="true">/</span>
                <span>{selectedAccount.displayName}</span>
              </nav>
            ) : (
              <h1 className="page-title">{view === "leaderboard" ? "Leaderboard" : "Overview"}</h1>
            )}
          </div>
          <div className="context-bar-right">
            {message ? <span className="status-toast" role="status" aria-live="polite">{message}</span> : null}
            {data.state.accounts.length > 0 && view === "overview" ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={syncingAccountIds.size > 0}
                onClick={async () => {
                  for (const account of data.state.accounts) await syncAccount(account.id);
                }}
              >
                <SyncIcon size={14} />
                <span>{syncingAccountIds.size > 0 ? "Syncing…" : "Sync all"}</span>
              </button>
            ) : null}
          </div>
        </header>

        <main className="workspace-main">
          <GlobalAlertBanner accounts={data.state.accounts} />
          {view === "accountAnalytics" && selectedAccount ? (
            <AccountAnalyticsView
              key={selectedAccountId}
              account={selectedAccount}
              data={analytics.data}
              loading={analytics.loading}
              error={analytics.error}
              onBack={() => navigate("overview")}
              onApplyRange={(range) => void analytics.load(selectedAccount.id, range)}
              onInspect={drawer.inspectContent}
            />
          ) : view === "leaderboard" ? (
            <LeaderboardView
              items={data.state.content}
              capabilities={data.state.capabilities}
              accounts={data.state.accounts}
              contentIsCurrent={data.contentIsCurrent}
              onInspect={drawer.inspectContent}
              query={data.query}
              onQueryChange={data.setQuery}
              nextCursor={data.state.nextCursor}
              onLoadMore={() => {
                if (data.contentIsCurrent && data.state.nextCursor) {
                  void data.loadContent(data.query, data.state.nextCursor);
                }
              }}
            />
          ) : (
            <OverviewView
              platforms={data.state.platforms}
              summary={data.state.summary}
              audience={data.state.audience}
              topContent={data.state.topContent}
              capabilities={data.state.capabilities}
              onInspect={drawer.inspectContent}
              onSelectAccount={openAccountAnalytics}
            />
          )}
        </main>
      </div>

      <ContentDetailDrawer
        state={drawer.drawerState}
        capabilities={data.state.capabilities}
        onClose={drawer.closeDrawer}
        onRetry={drawer.retryDrawer}
      />
    </div>
  );
}
