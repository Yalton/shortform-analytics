import { useCallback, useEffect, useRef, useState } from "react";

import type { AccountAnalyticsResponse } from "../src/services/account-analytics.js";
import type { ContentDetail } from "../src/services/leaderboard.js";
import type { DrawerState } from "./components/ContentDetailDrawer.js";
import type { InspectTarget } from "./components/ContentTable.js";

export type AccountAnalyticsRange = { from: string | null; to: string | null };
export type ThemeMode = "dark" | "light";

export const THEME_STORAGE_KEY = "sfa-theme";

function readInitialTheme(): ThemeMode {
  if (typeof window !== "undefined") {
    try {
      const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (stored === "light" || stored === "dark") return stored;
    } catch {
      // Ignore storage failures in restricted contexts.
    }
  }
  if (typeof document !== "undefined") {
    const attr = document.documentElement.dataset.theme;
    if (attr === "light" || attr === "dark") return attr;
  }
  return "dark";
}

function applyThemeToDocument(theme: ThemeMode): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", theme === "light" ? "#14171C" : "#0A0C0F");
  }
}

export function useTheme() {
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);

  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((current) => {
      const next: ThemeMode = current === "dark" ? "light" : "dark";
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Ignore storage failures in restricted contexts.
      }
      applyThemeToDocument(next);
      return next;
    });
  }, []);

  return { theme, toggleTheme };
}

function accountAnalyticsQueryKey(accountId: string, range: AccountAnalyticsRange): string {
  const params = new URLSearchParams();
  if (range.from) params.set("from", range.from);
  if (range.to) params.set("to", range.to);
  const query = params.toString();
  return query ? `${accountId}?${query}` : accountId;
}

export async function fetchContentDetail(contentId: string): Promise<ContentDetail> {
  const response = await fetch(`/api/content/${encodeURIComponent(contentId)}`);
  if (!response.ok) {
    if (response.status === 404) throw new Error("Content was not found.");
    throw new Error("Could not load content details.");
  }
  return (await response.json()) as ContentDetail;
}

export function useContentDrawer() {
  const [drawerState, setDrawerState] = useState<DrawerState>({ status: "closed" });
  const [drawerTarget, setDrawerTarget] = useState<InspectTarget | null>(null);
  const detailRequestId = useRef(0);

  const inspectContent = useCallback((target: InspectTarget) => {
    const reqId = detailRequestId.current + 1;
    detailRequestId.current = reqId;
    setDrawerTarget(target);
    setDrawerState({ status: "loading", contentId: target.id, title: target.title });
    void fetchContentDetail(target.id)
      .then((detail) => {
        if (reqId !== detailRequestId.current) return;
        setDrawerState({ status: "loaded", contentId: target.id, detail });
      })
      .catch((error: unknown) => {
        if (reqId !== detailRequestId.current) return;
        const msg = error instanceof Error && error.message.length > 0
          ? error.message
          : "Could not load content details.";
        setDrawerState({ status: "error", contentId: target.id, title: target.title, message: msg });
      });
  }, []);

  const closeDrawer = useCallback(() => {
    detailRequestId.current += 1;
    setDrawerState({ status: "closed" });
  }, []);

  const retryDrawer = useCallback(() => {
    if (drawerTarget) inspectContent(drawerTarget);
  }, [drawerTarget, inspectContent]);

  return { drawerState, inspectContent, closeDrawer, retryDrawer };
}

export const ACCOUNT_ANALYTICS_CLIENT_STALE_MS = 60_000;
export const ACCOUNT_ANALYTICS_CLIENT_MAX_ENTRIES = 64;

type ClientCacheEntry = {
  accountId: string;
  data: AccountAnalyticsResponse;
  fetchedAt: number;
};

type ClientInFlightEntry = {
  accountId: string;
  promise: Promise<AccountAnalyticsResponse>;
};

export type AccountAnalyticsLoaderOptions = {
  staleMs?: number;
  maxEntries?: number;
  now?: () => number;
};

export function useAccountAnalyticsLoader(options: AccountAnalyticsLoaderOptions = {}) {
  const staleMs = options.staleMs ?? ACCOUNT_ANALYTICS_CLIENT_STALE_MS;
  const maxEntries = Math.max(1, options.maxEntries ?? ACCOUNT_ANALYTICS_CLIENT_MAX_ENTRIES);
  const nowRef = useRef(options.now ?? (() => Date.now()));
  nowRef.current = options.now ?? (() => Date.now());

  const [data, setData] = useState<AccountAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);
  const activeKeyRef = useRef<string | null>(null);
  const activeRangeRef = useRef<AccountAnalyticsRange>({ from: null, to: null });
  const cacheRef = useRef<Map<string, ClientCacheEntry>>(new Map());
  const inFlightRef = useRef<Map<string, ClientInFlightEntry>>(new Map());
  const accountGenerationsRef = useRef<Map<string, number>>(new Map());
  const globalGenerationRef = useRef(0);

  const writeCache = useCallback((key: string, accountId: string, payload: AccountAnalyticsResponse) => {
    const cache = cacheRef.current;
    if (cache.has(key)) {
      cache.delete(key);
    } else if (cache.size >= maxEntries) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) cache.delete(oldestKey);
    }
    cache.set(key, { accountId, data: payload, fetchedAt: nowRef.current() });
  }, [maxEntries]);

  const fetchAndCache = useCallback((
    accountId: string,
    range: AccountAnalyticsRange,
    key: string,
  ): Promise<AccountAnalyticsResponse> => {
    const existing = inFlightRef.current.get(key);
    if (existing) return existing.promise;

    const startGlobalGen = globalGenerationRef.current;
    const startAccountGen = accountGenerationsRef.current.get(accountId) ?? 0;

    const params = new URLSearchParams();
    if (range.from) params.set("from", range.from);
    if (range.to) params.set("to", range.to);
    const qs = params.toString();

    const promise = fetch(`/api/accounts/${encodeURIComponent(accountId)}/analytics${qs ? `?${qs}` : ""}`)
      .then(async (response) => {
        if (!response.ok) {
          if (response.status === 404) throw new Error("Account was not found.");
          throw new Error("Could not load account analytics.");
        }
        const payload = (await response.json()) as AccountAnalyticsResponse;
        if (
          globalGenerationRef.current === startGlobalGen &&
          (accountGenerationsRef.current.get(accountId) ?? 0) === startAccountGen
        ) {
          writeCache(key, accountId, payload);
        }
        return payload;
      })
      .finally(() => {
        if (inFlightRef.current.get(key)?.promise === promise) {
          inFlightRef.current.delete(key);
        }
      });

    inFlightRef.current.set(key, { accountId, promise });
    return promise;
  }, [writeCache]);

  const load = useCallback(async (
    accountId: string,
    range: AccountAnalyticsRange,
    loadOptions?: { force?: boolean },
  ) => {
    const key = accountAnalyticsQueryKey(accountId, range);
    activeKeyRef.current = key;
    activeRangeRef.current = range;
    const reqId = requestIdRef.current + 1;
    requestIdRef.current = reqId;

    const cached = cacheRef.current.get(key);
    if (cached && !loadOptions?.force) {
      // Refresh LRU position and render cached data immediately.
      cacheRef.current.delete(key);
      cacheRef.current.set(key, cached);
      setData(cached.data);
      setError(null);
      setLoading(false);

      const isStale = nowRef.current() - cached.fetchedAt >= staleMs;
      if (!isStale) return;

      // Stale-while-revalidate: refresh quietly in the background without blanking out.
      try {
        const fresh = await fetchAndCache(accountId, range, key);
        if (reqId !== requestIdRef.current || key !== activeKeyRef.current) return;
        setData(fresh);
      } catch {
        // Keep displaying the cached snapshot if background revalidation fails.
      }
      return;
    }

    if (!cached) {
      setData(null);
      setLoading(true);
    }
    setError(null);

    try {
      const payload = await fetchAndCache(accountId, range, key);
      if (reqId !== requestIdRef.current || key !== activeKeyRef.current) return;
      setData(payload);
      setLoading(false);
    } catch (err) {
      if (reqId !== requestIdRef.current || key !== activeKeyRef.current) return;
      setError(err instanceof Error ? err.message : "Could not load account analytics.");
      setLoading(false);
    }
  }, [fetchAndCache, staleMs]);

  const prefetch = useCallback((accountId: string, range: AccountAnalyticsRange = { from: null, to: null }) => {
    const key = accountAnalyticsQueryKey(accountId, range);
    if (inFlightRef.current.has(key)) return;
    const cached = cacheRef.current.get(key);
    if (cached && nowRef.current() - cached.fetchedAt < staleMs) return;
    void fetchAndCache(accountId, range, key).catch(() => undefined);
  }, [fetchAndCache, staleMs]);

  const invalidate = useCallback((accountId?: string) => {
    if (accountId) {
      accountGenerationsRef.current.set(accountId, (accountGenerationsRef.current.get(accountId) ?? 0) + 1);
      for (const [key, entry] of cacheRef.current) {
        if (entry.accountId === accountId) cacheRef.current.delete(key);
      }
      for (const [key, entry] of inFlightRef.current) {
        if (entry.accountId === accountId) inFlightRef.current.delete(key);
      }
      return;
    }
    globalGenerationRef.current += 1;
    cacheRef.current.clear();
    inFlightRef.current.clear();
    accountGenerationsRef.current.clear();
  }, []);

  const reset = useCallback(() => {
    requestIdRef.current += 1;
    activeKeyRef.current = null;
    activeRangeRef.current = { from: null, to: null };
    setData(null);
    setError(null);
    setLoading(false);
  }, []);

  const getActiveRange = useCallback(() => activeRangeRef.current, []);

  return { data, loading, error, load, prefetch, invalidate, reset, getActiveRange };
}
