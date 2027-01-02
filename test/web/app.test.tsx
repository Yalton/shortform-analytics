// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { App } from "../../web/App.js";
import type { AccountAnalyticsResponse } from "../../src/services/account-analytics.js";

const initializedSetupContext = {
  encryptionKeyValid: true,
  providers: [],
  accounts: [
    {
      id: "account-1",
      provider: "youtube",
      displayName: "Studio Channel",
      backfillMode: "all",
      backfillSince: null,
      lastSuccessfulSync: "2026-08-29T00:00:00.000Z",
      status: "completed",
      latestSyncPagesProcessed: 1,
      latestSyncItemsProcessed: 1,
      errorMessage: null,
    },
  ],
};
const initializedSetupAccount = initializedSetupContext.accounts[0]!;

const platform = {
  provider: "youtube",
  accountCount: 1,
  shortFormCount: 1,
  rates: {},
  counts: { views: 100 },
  status: "healthy",
  lastSuccessfulSync: null,
  analyticsDegraded: false,
};

const overviewResponse = {
  platforms: [platform],
  summary: {
    accountCount: 1,
    shortFormCount: 1,
    providers: [{ provider: "youtube", accountCount: 1, shortFormCount: 1, nativeViews: 100 }],
  },
  audience: [{
    accountId: "account-1",
    provider: "youtube",
    displayName: "Studio Channel",
    current: 42,
    history: [{ capturedAt: "2026-08-31T00:00:00.000Z", value: 42 }],
    status: "healthy",
    lastSuccessfulSync: null,
    analyticsDegraded: false,
  }],
  topContent: [{
    id: "content-1",
    accountId: "account-1",
    accountName: "Studio Channel",
    provider: "youtube",
    title: "Test",
    thumbnailUrl: null,
    publishedAt: null,
    nativeViews: 1,
    percentileRank: 100,
    status: "healthy",
  }],
};

const content = {
  id: "content-1",
  accountId: "acc-1",
  title: "Test",
  provider: "youtube",
  contentType: "short",
  classificationStatus: "short",
  permalink: null,
  thumbnailUrl: null,
  publishedAt: null,
  metrics: { views: 1 },
  availability: { views: true },
  derived: {
    engagementRate: null,
    engagementRateInputs: [],
    engagementRateDenominator: null,
    viewsPerDay: null,
    likesPerThousandViews: null,
    percentileRank: null,
    growthSincePrevious: null,
  },
  status: "healthy",
  lastSyncedAt: null,
};

const contentDetail = {
  id: content.id,
  accountId: content.accountId,
  title: content.title,
  provider: content.provider,
  contentType: content.contentType,
  classificationStatus: content.classificationStatus,
  permalink: content.permalink,
  thumbnailUrl: content.thumbnailUrl,
  durationSeconds: 30,
  publishedAt: null,
  firstSeenAt: "2026-08-29T00:00:00.000Z",
  lastMetadataSyncAt: "2026-08-29T00:00:00.000Z",
  account: {
    id: content.accountId,
    provider: content.provider,
    displayName: "Studio Channel",
    status: "healthy",
    errorCategory: null,
    errorMessage: null,
    lastSuccessfulSync: "2026-08-29T00:00:00.000Z",
    lastAttemptedSync: "2026-08-29T00:00:00.000Z",
  },
  snapshots: [],
};

const dashboardStateWithAccount = {
  authenticated: true,
  accounts: [{ id: "account-1", provider: "youtube", displayName: "Studio Channel", status: "healthy" }],
  platforms: [platform],
  content: [content],
  nextCursor: null,
  capabilities: { youtube: { contentTypes: ["short"], metrics: {} } },
};

const accountAnalyticsFixture: AccountAnalyticsResponse = {
  account: {
    id: "account-1", provider: "youtube", displayName: "Studio Channel", status: "healthy", followerCount: 100,
    errorCategory: null, errorMessage: null, lastSuccessfulSync: null, lastAttemptedSync: null, analyticsDegraded: false,
  },
  range: { from: null, to: null },
  capabilities: {
    contentTypes: ["short"],
    metrics: {
      engagementRate: { label: "Engagement rate", available: true, semantics: "" },
      averageViewedPercentage: { label: "Average viewed", available: false, semantics: "" },
      viewsPerDay: { label: "Views per day", available: false, semantics: "" },
      likesPerThousandViews: { label: "Likes per thousand views", available: false, semantics: "" },
    },
    accountMetrics: { audience: { label: "Subscribers", available: true, semantics: "" } },
  },
  audience: { label: "Subscribers", current: 100, available: true, history: [], observationWindow: { from: null, to: null }, sampleSize: 0 },
  summary: {
    shortFormCount: 2,
    rates: { engagementRate: { median: 0.2, mean: 0.2, sampleSize: 1, observationWindow: { from: null, to: null } } },
  },
  engagementTimeline: { state: "ready", sampleSize: 0, observationWindow: { from: null, to: null }, points: [] },
  topContent: [],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
});

describe("dashboard shell", () => {
  it("loads the overview response and renders its top-content title", async () => {
    const respond = (body: unknown): Response => ({ ok: true, json: async () => body }) as Response;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/auth/session") return respond({ authenticated: true });
      if (url === "/api/setup/status") return respond({ configured: true });
      if (url === "/api/setup/context") return respond(initializedSetupContext);
      if (url === "/api/accounts") return respond({ items: [] });
      if (url === "/api/overview") return respond(overviewResponse);
      if (url.startsWith("/api/content")) return respond({ items: [], nextCursor: null, capabilities: {} });
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);

    expect(await screen.findByText("Top content")).toBeInTheDocument();
    expect(screen.getByText("Test")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Leaderboard" })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/overview");
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/^\/api\/content\?/), expect.anything()),
    );
  });

  it("aborts in-flight content fetches on unmount and handles fetch rejections without unhandled errors", async () => {
    const respond = (body: unknown): Response => ({ ok: true, json: async () => body }) as Response;
    const pendingContent: { signal: AbortSignal | null; reject: ((reason?: unknown) => void) | null } = {
      signal: null,
      reject: null,
    };
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/auth/session") return Promise.resolve(respond({ authenticated: true }));
      if (url === "/api/setup/status") return Promise.resolve(respond({ configured: true }));
      if (url === "/api/setup/context") return Promise.resolve(respond(initializedSetupContext));
      if (url === "/api/accounts") return Promise.resolve(respond({ items: [] }));
      if (url === "/api/overview") return Promise.resolve(respond(overviewResponse));
      if (url.startsWith("/api/content")) {
        pendingContent.signal = init?.signal ?? null;
        return new Promise<Response>((_resolve, reject) => {
          pendingContent.reject = reject;
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { unmount } = render(<App />);

    expect(await screen.findByText("Top content")).toBeInTheDocument();
    await waitFor(() => expect(pendingContent.signal).not.toBeNull());
    expect(pendingContent.signal?.aborted).toBe(false);

    unmount();
    expect(pendingContent.signal?.aborted).toBe(true);

    pendingContent.reject?.(new TypeError("Failed to parse URL from /api/content"));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it("defaults to the overview view, showing connected platforms", () => {
    render(
      <App
        initialState={{
          authenticated: true,
          accounts: [],
          platforms: [platform],
          content: [content],
          nextCursor: null,
          capabilities: { youtube: { contentTypes: ["short"], metrics: {} } },
        }}
      />,
    );

    expect(screen.getByText("YouTube")).toBeInTheDocument();
    expect(screen.queryByText("Test")).not.toBeInTheDocument();
  });

  it("switches to the leaderboard view on nav click and updates URL hash", () => {
    render(
      <App
        initialState={{
          authenticated: true,
          accounts: [],
          platforms: [platform],
          content: [content],
          nextCursor: null,
          capabilities: { youtube: { contentTypes: ["short"], metrics: {} } },
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Leaderboard" }));

    expect(screen.getByText("Test")).toBeInTheDocument();
    expect(window.location.hash).toBe("#leaderboard");
  });

  it("exposes Add account & setup and Sign out in the left rail without hardcoding YouTube", () => {
    render(
      <App
        initialState={{
          authenticated: true,
          accounts: [],
          platforms: [],
          content: [],
          nextCursor: null,
          capabilities: {},
        }}
      />,
    );

    expect(screen.getByRole("button", { name: /add account & setup/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sign out/i })).toBeInTheDocument();
    expect(screen.queryByText(/studiochannel/i)).not.toBeInTheDocument();
  });

  it("shows a top alert banner with an inline Reconnect link for stale accounts", () => {
    render(
      <App
        initialState={{
          ...dashboardStateWithAccount,
          accounts: [{
            id: "account-stale",
            provider: "youtube",
            displayName: "Devlog",
            status: "stale",
            errorMessage: "OAuth refresh token expired.",
          }],
        }}
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Devlog");
    expect(alert).toHaveTextContent("OAuth refresh token expired.");
    expect(screen.getByRole("link", { name: /reconnect youtube/i })).toHaveAttribute(
      "href",
      "/api/providers/youtube/connect/start",
    );
  });
});

describe("account analytics navigation", () => {
  it("opens account analytics from the left rail and requests only the selected account", async () => {
    const accountAnalyticsUrls: string[] = [];
    const respond = (body: unknown): Response => ({ ok: true, json: async () => body }) as Response;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/accounts/account-1/analytics" || url.startsWith("/api/accounts/account-1/analytics?")) {
        accountAnalyticsUrls.push(url);
        return respond(accountAnalyticsFixture);
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App initialState={dashboardStateWithAccount} />);
    fireEvent.click(screen.getByRole("button", { name: "View analytics for Studio Channel" }));

    expect(await screen.findByRole("heading", { name: "Studio Channel analytics" })).toBeInTheDocument();
    expect(window.location.hash).toBe("#accounts/account-1");
    fireEvent.change(screen.getByLabelText("From date"), { target: { value: "2026-08-01" } });
    fireEvent.change(screen.getByLabelText("To date"), { target: { value: "2026-08-31" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply dates" }));

    await waitFor(() => expect(accountAnalyticsUrls).toContain(
      "/api/accounts/account-1/analytics?from=2026-08-01&to=2026-08-31",
    ));
  });

  it("keeps a stale account response from overwriting the current selection", async () => {
    let resolveFirst: ((response: Response) => void) | null = null;
    let resolveSecond: ((response: Response) => void) | null = null;
    let firstResponseBodyRead = false;
    const firstResponse = new Promise<Response>((resolve) => { resolveFirst = resolve; });
    const secondResponse = new Promise<Response>((resolve) => { resolveSecond = resolve; });
    const respond = (body: unknown): Response => ({ ok: true, json: async () => body }) as Response;
    const secondAccount = { id: "account-2", provider: "youtube", displayName: "Second channel", status: "healthy" };
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/accounts/account-1/analytics") return firstResponse;
      if (url === "/api/accounts/account-2/analytics") return secondResponse;
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App initialState={{ ...dashboardStateWithAccount, accounts: [...dashboardStateWithAccount.accounts, secondAccount] }} />);
    fireEvent.click(screen.getByRole("button", { name: "View analytics for Studio Channel" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Loading account analytics");
    // Direct 1-click switch in the persistent left rail without returning to overview
    fireEvent.click(screen.getByRole("button", { name: "View analytics for Second channel" }));

    const resolveAccountOne = resolveFirst as ((response: Response) => void) | null;
    const resolveAccountTwo = resolveSecond as ((response: Response) => void) | null;
    if (!resolveAccountOne || !resolveAccountTwo) throw new Error("Expected both account requests to be pending");
    resolveAccountOne({
      ok: true,
      json: async () => {
        firstResponseBodyRead = true;
        return { ...accountAnalyticsFixture, account: { ...accountAnalyticsFixture.account, displayName: "Studio Channel" }, summary: { ...accountAnalyticsFixture.summary, shortFormCount: 99 } };
      },
    } as Response);
    await waitFor(() => {
      expect(firstResponseBodyRead).toBe(true);
      expect(screen.getByRole("heading", { name: "Second channel analytics" })).toBeInTheDocument();
      expect(screen.queryByText(/99 shorts/)).not.toBeInTheDocument();
    });

    resolveAccountTwo(respond({ ...accountAnalyticsFixture, account: { ...accountAnalyticsFixture.account, id: "account-2", displayName: "Second channel" }, summary: { ...accountAnalyticsFixture.summary, shortFormCount: 2 } }));
    expect(await screen.findByText("2 shorts")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to overview" }));
    fireEvent.click(screen.getByRole("button", { name: "Leaderboard" }));
    expect(screen.getByText("Test")).toBeInTheDocument();
  });

  it.each([
    [404, "Account was not found."],
    [500, "Could not load account analytics."],
  ])("maps account analytics HTTP status %s to a user-safe error", async (status, message) => {
    const fetchMock = vi.fn(async () => ({ ok: false, status }) as Response);
    vi.stubGlobal("fetch", fetchMock);

    render(<App initialState={dashboardStateWithAccount} />);
    fireEvent.click(screen.getByRole("button", { name: "View analytics for Studio Channel" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(message);
  });

  it("renders cached account analytics immediately when switching accounts and invalidates on sync", async () => {
    let account1Loads = 0;
    let account2Loads = 0;
    const respond = (body: unknown): Response => ({ ok: true, json: async () => body }) as Response;
    const secondAccount = { id: "account-2", provider: "youtube", displayName: "Second channel", status: "healthy" };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/accounts/account-1/analytics") {
        account1Loads += 1;
        return respond({
          ...accountAnalyticsFixture,
          summary: { ...accountAnalyticsFixture.summary, shortFormCount: account1Loads === 1 ? 10 : 15 },
        });
      }
      if (url === "/api/accounts/account-2/analytics") {
        account2Loads += 1;
        return respond({
          ...accountAnalyticsFixture,
          account: { ...accountAnalyticsFixture.account, id: "account-2", displayName: "Second channel" },
          summary: { ...accountAnalyticsFixture.summary, shortFormCount: 4 },
        });
      }
      if (url === "/api/accounts/account-1/sync") return respond({ status: "completed", syncRunId: "run-sync" });
      if (url === "/api/accounts") return respond({ items: [...dashboardStateWithAccount.accounts, secondAccount] });
      if (url === "/api/overview") return respond(overviewResponse);
      if (url.startsWith("/api/content")) return respond({ items: [content], nextCursor: null, capabilities: {} });
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App initialState={{ ...dashboardStateWithAccount, accounts: [...dashboardStateWithAccount.accounts, secondAccount] }} />);

    // First click loads Studio Channel over network.
    fireEvent.click(screen.getByRole("button", { name: "View analytics for Studio Channel" }));
    expect(await screen.findByText("10 shorts")).toBeInTheDocument();
    expect(account1Loads).toBe(1);

    // Switch to Second channel.
    fireEvent.click(screen.getByRole("button", { name: "View analytics for Second channel" }));
    expect(await screen.findByText("4 shorts")).toBeInTheDocument();
    expect(account2Loads).toBe(1);

    // Switch back to Studio Channel -> renders immediately from cache without loading state or extra fetch.
    fireEvent.click(screen.getByRole("button", { name: "View analytics for Studio Channel" }));
    expect(screen.getByText("10 shorts")).toBeInTheDocument();
    expect(screen.queryByText(/Loading account analytics/)).not.toBeInTheDocument();
    expect(account1Loads).toBe(1);

    // Trigger Sync now -> invalidates cache and reloads fresh count (15 shorts).
    fireEvent.click(screen.getByRole("button", { name: /sync now for studio channel/i }));
    expect(await screen.findByText("15 shorts")).toBeInTheDocument();
    expect(account1Loads).toBe(2);
  });

  it("dedupes hover/focus prefetch on sidebar accounts so the first click renders immediately", async () => {
    let account1Loads = 0;
    const respond = (body: unknown): Response => ({ ok: true, json: async () => body }) as Response;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/accounts/account-1/analytics") {
        account1Loads += 1;
        return respond({
          ...accountAnalyticsFixture,
          summary: { ...accountAnalyticsFixture.summary, shortFormCount: 7 },
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App initialState={dashboardStateWithAccount} />);

    const accountButton = screen.getByRole("button", { name: "View analytics for Studio Channel" });
    fireEvent.mouseEnter(accountButton);
    fireEvent.focus(accountButton);
    fireEvent.mouseEnter(accountButton);

    await waitFor(() => expect(account1Loads).toBe(1));

    // Clicking after prefetch completes renders immediately from cache with no second fetch.
    fireEvent.click(accountButton);
    expect(screen.getByText("7 shorts")).toBeInTheDocument();
    expect(screen.queryByText(/Loading account analytics/)).not.toBeInTheDocument();
    expect(account1Loads).toBe(1);
  });

  it("revalidates stale cached analytics quietly in the background without blanking to loading", async () => {
    const nowSpy = vi.spyOn(Date, "now");
    let currentTime = 10_000;
    nowSpy.mockImplementation(() => currentTime);

    let account1Loads = 0;
    let resolveBackground: ((response: Response) => void) | null = null;
    const respond = (body: unknown): Response => ({ ok: true, json: async () => body }) as Response;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/accounts/account-1/analytics") {
        account1Loads += 1;
        if (account1Loads === 1) {
          return Promise.resolve(respond({
            ...accountAnalyticsFixture,
            summary: { ...accountAnalyticsFixture.summary, shortFormCount: 11 },
          }));
        }
        return new Promise<Response>((resolve) => {
          resolveBackground = resolve;
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    try {
      render(<App initialState={dashboardStateWithAccount} />);

      fireEvent.click(screen.getByRole("button", { name: "View analytics for Studio Channel" }));
      expect(await screen.findByText("11 shorts")).toBeInTheDocument();

      // Leave to Overview, advance past client stale window (60s), and return.
      fireEvent.click(screen.getByRole("button", { name: "Back to overview" }));
      currentTime += 65_000;

      fireEvent.click(screen.getByRole("button", { name: "View analytics for Studio Channel" }));
      // Immediately renders stale cached value with no loading placeholder!
      expect(screen.getByText("11 shorts")).toBeInTheDocument();
      expect(screen.queryByText(/Loading account analytics/)).not.toBeInTheDocument();
      expect(account1Loads).toBe(2);

      // Background revalidation updates the view seamlessly.
      resolveBackground!(respond({
        ...accountAnalyticsFixture,
        summary: { ...accountAnalyticsFixture.summary, shortFormCount: 14 },
      }));
      expect(await screen.findByText("14 shorts")).toBeInTheDocument();
    } finally {
      nowSpy.mockRestore();
    }
  });
});

describe("sync refreshes leaderboard content", () => {
  it("refetches /api/content after a sync completes, not just accounts and overview", async () => {
    const account = { id: "account-1", provider: "youtube", displayName: "Studio Channel", status: "healthy" };
    const contentBefore = { ...content, title: "Before sync" };
    const contentAfter = { ...content, title: "After sync" };

    let contentCallCount = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      const respond = (body: unknown): Response => ({ ok: true, json: async () => body }) as Response;

      if (url === "/api/auth/session") return respond({ authenticated: true });
      if (url === "/api/setup/status") return respond({ configured: true });
      if (url === "/api/setup/context") return respond(initializedSetupContext);
      if (url === "/api/accounts") return respond({ items: [account] });
      if (url === "/api/overview") return respond({ platforms: [platform] });
      if (url.startsWith("/api/content")) {
        contentCallCount += 1;
        const item = contentCallCount === 1 ? contentBefore : contentAfter;
        return respond({ items: [item], nextCursor: null, capabilities: {} });
      }
      if (url === "/api/accounts/account-1/sync") return respond({ status: "completed", syncRunId: "run-1" });

      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Leaderboard" }));
    await screen.findByText("Before sync");
    expect(contentCallCount).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: /sync now for studio channel/i }));

    await screen.findByText("After sync");
    expect(contentCallCount).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText("Before sync")).not.toBeInTheDocument();
  });
});

describe("account filtering", () => {
  it("serializes the selected account into the content request", async () => {
    const secondAccount = {
      id: "account-2",
      provider: "youtube",
      displayName: "Second channel",
      status: "healthy",
    };
    const setupContext = {
      ...initializedSetupContext,
      accounts: [
        initializedSetupAccount,
        { ...initializedSetupAccount, id: secondAccount.id, displayName: secondAccount.displayName },
      ],
    };
    const contentUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      const respond = (body: unknown): Response => ({ ok: true, json: async () => body }) as Response;

      if (url === "/api/auth/session") return respond({ authenticated: true });
      if (url === "/api/setup/status") return respond({ configured: true });
      if (url === "/api/setup/context") return respond(setupContext);
      if (url === "/api/accounts") return respond({
        items: [
          { id: initializedSetupAccount.id, provider: initializedSetupAccount.provider, displayName: initializedSetupAccount.displayName, status: "healthy" },
          secondAccount,
        ],
      });
      if (url === "/api/overview") return respond({ platforms: [platform] });
      if (url.startsWith("/api/content")) {
        contentUrls.push(url);
        return respond({ items: [content], nextCursor: null, capabilities: { youtube: { contentTypes: ["short"], metrics: {} } } });
      }

      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Leaderboard" }));
    await screen.findByText("Test");
    fireEvent.change(await screen.findByRole("combobox", { name: "Account" }), { target: { value: "account-2" } });

    await waitFor(() => expect(contentUrls.some((url) => url.includes("accountId=account-2"))).toBe(true));
  });

  it("disables CSV export while a new content query is loading", async () => {
    let contentCallCount = 0;
    let resolveSecondContent: ((response: Response) => void) | null = null;
    const secondContent = new Promise<Response>((resolve) => {
      resolveSecondContent = resolve;
    });
    const respond = (body: unknown): Response => ({ ok: true, json: async () => body }) as Response;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();

      if (url === "/api/auth/session") return respond({ authenticated: true });
      if (url === "/api/setup/status") return respond({ configured: true });
      if (url === "/api/setup/context") return respond(initializedSetupContext);
      if (url === "/api/accounts") return respond({
        items: [
          { id: "account-1", provider: "youtube", displayName: "Studio Channel", status: "healthy" },
          { id: "account-2", provider: "youtube", displayName: "Second channel", status: "healthy" },
        ],
      });
      if (url === "/api/overview") return respond({ platforms: [platform] });
      if (url.startsWith("/api/content")) {
        contentCallCount += 1;
        if (contentCallCount === 1) {
          return respond({ items: [content], nextCursor: "old-cursor", capabilities: { youtube: { contentTypes: ["short"], metrics: {} } } });
        }
        return secondContent;
      }

      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Leaderboard" }));
    await screen.findByText("Test");
    const exportButton = screen.getByRole("button", { name: /export csv/i });
    expect(exportButton).toBeEnabled();

    fireEvent.change(screen.getByRole("combobox", { name: "Account" }), { target: { value: "account-2" } });
    expect(exportButton).toBeDisabled();
    expect(screen.getByRole("button", { name: /load more/i })).toBeDisabled();

    const resolveContent = resolveSecondContent as ((response: Response) => void) | null;
    if (!resolveContent) throw new Error("Expected the second content request to be pending");
    resolveContent(respond({ items: [content], nextCursor: null, capabilities: { youtube: { contentTypes: ["short"], metrics: {} } } }));
    await waitFor(() => expect(exportButton).toBeEnabled());
  });
});

describe("content details slide-over drawer", () => {
  it("fetches detail data only after inspecting a row and closes on Escape", async () => {
    const detailUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      const respond = (body: unknown): Response => ({ ok: true, json: async () => body }) as Response;

      if (url === "/api/auth/session") return respond({ authenticated: true });
      if (url === "/api/setup/status") return respond({ configured: true });
      if (url === "/api/setup/context") return respond(initializedSetupContext);
      if (url === "/api/accounts") return respond({ items: [{ id: "account-1", provider: "youtube", displayName: "Studio Channel", status: "healthy" }] });
      if (url === "/api/overview") return respond({ platforms: [platform] });
      if (url.startsWith("/api/content/")) {
        detailUrls.push(url);
        return respond(contentDetail);
      }
      if (url.startsWith("/api/content")) {
        return respond({ items: [content], nextCursor: null, capabilities: { youtube: { contentTypes: ["short"], metrics: {} } } });
      }

      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Leaderboard" }));
    await screen.findByText("Test");
    expect(detailUrls).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: /view details for test/i }));

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(await screen.findByText("Recent snapshots")).toBeInTheDocument();
    expect(detailUrls).toEqual(["/api/content/content-1"]);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("setup routing", () => {
  it("shows setup for a newly connected account without a policy", () => {
    render(
      <App
        initialState={{
          authenticated: true,
          accounts: [],
          platforms: [],
          content: [],
          nextCursor: null,
          capabilities: {},
          setupContext: {
            ...initializedSetupContext,
            accounts: [{
              ...initializedSetupAccount,
              backfillMode: null,
              lastSuccessfulSync: null,
              status: "queued",
            }],
          },
        }}
      />,
    );

    expect(screen.getByText("Set up your workspace")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Leaderboard" })).not.toBeInTheDocument();
  });
});

describe("theme mode and persistence", () => {
  it("defaults to dark mode and persists toggling to light and back in localStorage", () => {
    render(<App initialState={dashboardStateWithAccount} />);

    expect(document.documentElement.dataset.theme).toBe("dark");
    const toLightBtn = screen.getByRole("button", { name: /switch to light mode/i });
    expect(toLightBtn).toHaveTextContent("Light mode");

    fireEvent.click(toLightBtn);

    expect(document.documentElement.dataset.theme).toBe("light");
    expect(window.localStorage.getItem("sfa-theme")).toBe("light");
    const toDarkBtn = screen.getByRole("button", { name: /switch to dark mode/i });
    expect(toDarkBtn).toHaveTextContent("Dark mode");

    fireEvent.click(toDarkBtn);

    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(window.localStorage.getItem("sfa-theme")).toBe("dark");
  });

  it("restores light mode when persisted in localStorage before mount", () => {
    window.localStorage.setItem("sfa-theme", "light");

    render(<App initialState={dashboardStateWithAccount} />);

    expect(document.documentElement.dataset.theme).toBe("light");
    expect(screen.getByRole("button", { name: /switch to dark mode/i })).toHaveTextContent("Dark mode");
  });
});
