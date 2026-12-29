import { useEffect, useState } from "react";

import { providerDisplayName } from "../format.js";

export type LeaderboardQuery = {
  platform: string | null;
  accountId: string | null;
  contentType: string;
  sort: string;
  dir: string;
  search: string | null;
  from?: string | null;
  to?: string | null;
};

export type AccountFilterOption = {
  id: string;
  provider: string;
  displayName: string;
};

type FilterBarProps = {
  query: LeaderboardQuery;
  onQueryChange: (next: LeaderboardQuery) => void;
  providers: string[];
  accounts: AccountFilterOption[];
};

const DEFAULT_FILTER_RESET: Partial<LeaderboardQuery> = {
  platform: null,
  accountId: null,
  contentType: "short",
  search: null,
  from: null,
  to: null,
};

export function FilterBar({ query, onQueryChange, providers, accounts }: FilterBarProps) {
  const [searchDraft, setSearchDraft] = useState(query.search ?? "");
  const [dateError, setDateError] = useState<string | null>(null);

  useEffect(() => {
    setSearchDraft(query.search ?? "");
  }, [query.search]);

  useEffect(() => {
    const trimmed = searchDraft.trim();
    const normalized = trimmed.length > 0 ? trimmed : null;
    if (normalized === (query.search ?? null)) return;
    const timer = window.setTimeout(() => {
      onQueryChange({ ...query, search: normalized });
    }, 250);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchDraft]);

  const update = (patch: Partial<LeaderboardQuery>) => onQueryChange({ ...query, ...patch });

  const updateDate = (field: "from" | "to", value: string) => {
    const nextValue = value.length > 0 ? value : null;
    const nextFrom = field === "from" ? nextValue : (query.from ?? null);
    const nextTo = field === "to" ? nextValue : (query.to ?? null);
    if (nextFrom && nextTo && nextFrom > nextTo) {
      setDateError("Start date must be on or before end date.");
      return;
    }
    setDateError(null);
    update({ [field]: nextValue });
  };

  const hasActiveFilters = Boolean(
    query.platform ||
    query.accountId ||
    query.contentType !== "short" ||
    query.search ||
    query.from ||
    query.to,
  );

  return (
    <div className="filter-section">
      <div className="filter-bar">
        <label className="filter-field filter-search">
          <span>Search title</span>
          <input
            type="search"
            value={searchDraft}
            placeholder="Filter by title…"
            onChange={(event) => setSearchDraft(event.target.value)}
          />
        </label>

        <label className="filter-field">
          <span>Platform</span>
          <select
            value={query.platform ?? "all"}
            onChange={(event) => update({ platform: event.target.value === "all" ? null : event.target.value })}
          >
            <option value="all">All platforms</option>
            {providers.map((provider) => (
              <option key={provider} value={provider}>{providerDisplayName(provider)}</option>
            ))}
          </select>
        </label>

        <label className="filter-field">
          <span>Account</span>
          <select
            value={query.accountId ?? "all"}
            onChange={(event) => update({ accountId: event.target.value === "all" ? null : event.target.value })}
          >
            <option value="all">All accounts</option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.displayName} ({providerDisplayName(account.provider)})
              </option>
            ))}
          </select>
        </label>

        <label className="filter-field">
          <span>Content type</span>
          <select value={query.contentType} onChange={(event) => update({ contentType: event.target.value })}>
            <option value="short">Short-form</option>
            <option value="long">Long-form</option>
            <option value="unknown">Unknown</option>
            <option value="all">All</option>
          </select>
        </label>

        <label className="filter-field">
          <span>From date</span>
          <input
            type="date"
            value={query.from ?? ""}
            onChange={(event) => updateDate("from", event.target.value)}
          />
        </label>

        <label className="filter-field">
          <span>To date</span>
          <input
            type="date"
            value={query.to ?? ""}
            onChange={(event) => updateDate("to", event.target.value)}
          />
        </label>

        {hasActiveFilters ? (
          <button
            type="button"
            className="ghost-btn filter-reset"
            onClick={() => {
              setDateError(null);
              setSearchDraft("");
              update(DEFAULT_FILTER_RESET);
            }}
          >
            Reset filters
          </button>
        ) : null}
      </div>

      {dateError ? <p className="inline-error" role="alert">{dateError}</p> : null}
    </div>
  );
}
