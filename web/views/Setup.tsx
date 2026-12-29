import { useEffect, useState } from "react";

import type { BackfillMode, BackfillSelection } from "../../src/domain/setup.js";
import type { ProviderName } from "../../src/providers/types.js";
import type {
  SaveProviderConfigInput,
  SetupAccountInfo,
  SetupContext,
  SetupInitialSyncResult,
  SetupProviderInfo,
} from "../../src/services/setup.js";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CopyIcon,
  ExternalLinkIcon,
  SetupIcon,
  SyncIcon,
} from "../components/Icons.js";
import { ProviderPip } from "../components/PlatformShareBar.js";
import { providerDisplayName } from "../format.js";

export type SetupViewProps = {
  context: SetupContext;
  onInitialSync: (selection: BackfillSelection) => Promise<SetupInitialSyncResult[]>;
  onRefresh: () => Promise<void>;
  onContinueToDashboard: () => void;
  onSaveProvider?: ((
    provider: ProviderName,
    input: SaveProviderConfigInput,
  ) => Promise<SetupProviderInfo>) | undefined;
  onDeleteProvider?: ((provider: ProviderName) => Promise<SetupProviderInfo>) | undefined;
};

type ProviderGuide = {
  label: string;
  consoleUrl: string;
  consoleLabel: string;
  instructions: string;
  clientIdLabel: string;
  clientIdPlaceholder: string;
  clientSecretLabel: string;
  clientSecretPlaceholder: string;
  supportsApiKey: boolean;
  apiKeyLabel?: string;
  apiKeyPlaceholder?: string;
};

const PROVIDER_GUIDES: Record<ProviderName, ProviderGuide> = {
  youtube: {
    label: "YouTube",
    consoleUrl: "https://console.cloud.google.com/apis/credentials",
    consoleLabel: "Google Cloud Console → Credentials",
    instructions:
      "Enable YouTube Data API v3 and YouTube Analytics API, create an OAuth 2.0 Web Client with the Callback URI above, and optionally add a YouTube Data API v3 key for reading Shorts comments.",
    clientIdLabel: "Client ID",
    clientIdPlaceholder: "1234567890-abc.apps.googleusercontent.com",
    clientSecretLabel: "Client Secret",
    clientSecretPlaceholder: "Paste Google OAuth Client Secret",
    supportsApiKey: true,
    apiKeyLabel: "YouTube Data API Key (for comments)",
    apiKeyPlaceholder: "Optional — enables public Shorts comment collection",
  },
  tiktok: {
    label: "TikTok",
    consoleUrl: "https://developers.tiktok.com/apps/",
    consoleLabel: "TikTok for Developers → Manage Apps",
    instructions:
      "Create a Web app, enable Login Kit and Display API (user.info.basic, video.list), and add the Callback URI above as a Redirect URI.",
    clientIdLabel: "Client Key",
    clientIdPlaceholder: "Paste TikTok Client Key",
    clientSecretLabel: "Client Secret",
    clientSecretPlaceholder: "Paste TikTok Client Secret",
    supportsApiKey: false,
  },
  instagram: {
    label: "Instagram Reels",
    consoleUrl: "https://developers.facebook.com/apps/",
    consoleLabel: "Meta for Developers → My Apps",
    instructions:
      "Create an app with Instagram API with Instagram Login (Business or Creator account required) and add the Callback URI above under OAuth Redirect URIs.",
    clientIdLabel: "Instagram App ID",
    clientIdPlaceholder: "Paste Instagram App ID",
    clientSecretLabel: "Instagram App Secret",
    clientSecretPlaceholder: "Paste Instagram App Secret",
    supportsApiKey: false,
  },
};

const MODES: Array<{ value: BackfillMode; label: string; description: string }> = [
  { value: "all", label: "All available content", description: "Import the provider history available now." },
  { value: "since", label: "Content since a date", description: "Import content published on or after a chosen date." },
  { value: "metadata_only", label: "Metadata now", description: "Save content metadata now; collect metrics on the normal schedule." },
];

const STEP_LABELS = ["Readiness", "Connect providers", "Import policy", "Initial sync"] as const;

function needsInitialSync(account: SetupAccountInfo): boolean {
  return account.backfillMode === null || account.lastSuccessfulSync === null;
}

function dateValue(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
}

function statusLabel(status: SetupAccountInfo["status"] | SetupInitialSyncResult["status"]): string {
  return status.replace("_", " ");
}

function resultSummary(result: SetupInitialSyncResult): string | null {
  if (result.pagesProcessed === null || result.itemsProcessed === null) return null;
  return `${result.itemsProcessed} items across ${result.pagesProcessed} pages`;
}

function activeStepIndex(context: SetupContext, hasResults: boolean, pendingCount: number): number {
  if (!context.encryptionKeyValid) return 0;
  if (context.accounts.length === 0) return 1;
  const hasSyncActivity = hasResults || context.accounts.some(
    (account) => account.status === "syncing" || account.status === "failed" || account.status === "completed",
  );
  if (pendingCount > 0 && !hasSyncActivity) return 2;
  return 3;
}

function providerStatusBadge(provider: SetupProviderInfo): { text: string; tone: string } {
  if (provider.source === "mock" || provider.mock) return { text: "mock data", tone: "" };
  if (provider.source === "ui") return { text: "Configured", tone: "healthy" };
  if (provider.source === "env") return { text: "Via .env", tone: "healthy" };
  return { text: "Not configured", tone: "warn" };
}

function ProviderConfigPanel({
  provider,
  guide,
  onSave,
  onDelete,
  onCancel,
}: {
  provider: SetupProviderInfo;
  guide: ProviderGuide;
  onSave: (input: SaveProviderConfigInput) => Promise<void>;
  onDelete: () => Promise<void>;
  onCancel: () => void;
}) {
  const [clientId, setClientId] = useState(provider.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setClientId(provider.clientId ?? "");
    setClientSecret("");
    setApiKey("");
    setClearApiKey(false);
  }, [provider.clientId, provider.source, provider.hasClientSecret, provider.hasApiKey]);

  const hasSavedUiSecret = provider.source === "ui" && provider.hasClientSecret;
  const hasSavedUiApiKey = provider.source === "ui" && provider.hasApiKey;

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setNotice(null);

    const trimmedClientId = clientId.trim();
    const trimmedSecret = clientSecret.trim();
    if (!trimmedClientId) {
      setError(`${guide.clientIdLabel} is required.`);
      return;
    }
    if (!hasSavedUiSecret && !trimmedSecret) {
      setError(`${guide.clientSecretLabel} is required.`);
      return;
    }

    setSaving(true);
    try {
      const payload: SaveProviderConfigInput = {
        clientId: trimmedClientId,
        ...(trimmedSecret ? { clientSecret: trimmedSecret } : {}),
        ...(guide.supportsApiKey && !clearApiKey && apiKey.trim()
          ? { apiKey: apiKey.trim() }
          : {}),
        ...(guide.supportsApiKey && clearApiKey ? { clearApiKey: true } : {}),
      };
      await onSave(payload);
      setClientSecret("");
      setApiKey("");
      setClearApiKey(false);
      setNotice(`${guide.label} credentials saved.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save credentials.");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    setError(null);
    setNotice(null);
    setSaving(true);
    try {
      await onDelete();
      setClientSecret("");
      setApiKey("");
      setClearApiKey(false);
      setNotice(`Cleared saved ${guide.label} credentials.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not clear credentials.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="provider-config-panel" id={`provider-config-${provider.name}`}>
      <div className="provider-guide-bar">
        <a
          className="provider-console-link"
          href={guide.consoleUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          <span>{guide.consoleLabel}</span>
          <ExternalLinkIcon size={13} />
        </a>
        <p className="provider-guide-copy">{guide.instructions}</p>
      </div>

      <form className="provider-config-form" onSubmit={(e) => void handleSubmit(e)}>
        <div className="provider-config-grid">
          <label className="form-field">
            <span>{guide.clientIdLabel}</span>
            <input
              type="text"
              value={clientId}
              placeholder={guide.clientIdPlaceholder}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setClientId(e.target.value)}
            />
          </label>
          <label className="form-field">
            <span>{guide.clientSecretLabel}</span>
            <input
              type="password"
              value={clientSecret}
              placeholder={hasSavedUiSecret ? "Saved — leave blank to keep" : guide.clientSecretPlaceholder}
              autoComplete="new-password"
              onChange={(e) => setClientSecret(e.target.value)}
            />
          </label>
          {guide.supportsApiKey ? (
            <label className="form-field provider-config-span">
              <span>{guide.apiKeyLabel}</span>
              <input
                type="password"
                value={apiKey}
                disabled={clearApiKey}
                placeholder={hasSavedUiApiKey ? "Saved — leave blank to keep" : guide.apiKeyPlaceholder}
                autoComplete="new-password"
                onChange={(e) => setApiKey(e.target.value)}
              />
            </label>
          ) : null}
        </div>

        {guide.supportsApiKey && hasSavedUiApiKey ? (
          <label className="provider-clear-key-check">
            <input
              type="checkbox"
              checked={clearApiKey}
              onChange={(e) => {
                setClearApiKey(e.target.checked);
                if (e.target.checked) setApiKey("");
              }}
            />
            <span>Remove saved API key on save</span>
          </label>
        ) : null}

        {error ? <p className="inline-error" role="alert">{error}</p> : null}
        {notice ? <p className="inline-success" role="status">{notice}</p> : null}

        <div className="provider-config-actions">
          <div className="provider-config-actions-left">
            <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
              {saving ? "Saving…" : "Save credentials"}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={saving} onClick={onCancel}>
              Cancel
            </button>
          </div>
          {provider.source === "ui" ? (
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={saving}
              onClick={() => void handleDelete()}
            >
              Clear saved credentials
            </button>
          ) : null}
        </div>
      </form>
    </div>
  );
}

function ProviderConnectSection({
  providers,
  accounts,
  isPrimary,
  onSaveProvider,
  onDeleteProvider,
}: {
  providers: SetupProviderInfo[];
  accounts: SetupAccountInfo[];
  isPrimary: boolean;
  onSaveProvider?: ((
    provider: ProviderName,
    input: SaveProviderConfigInput,
  ) => Promise<SetupProviderInfo>) | undefined;
  onDeleteProvider?: ((provider: ProviderName) => Promise<SetupProviderInfo>) | undefined;
}) {
  const [copiedProvider, setCopiedProvider] = useState<string | null>(null);
  const [expandedProvider, setExpandedProvider] = useState<ProviderName | null>(null);

  const copyUri = (providerName: string, uri: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(uri);
    }
    setCopiedProvider(providerName);
    window.setTimeout(() => setCopiedProvider((cur) => (cur === providerName ? null : cur)), 2000);
  };

  return (
    <section className="panel setup-block" aria-labelledby="connect-heading">
      <div className="panel-head">
        <div>
          <h2 id="connect-heading">Connect providers</h2>
          <p className="panel-sub">
            Configure OAuth credentials and register each callback URI in its developer console before authorizing.
          </p>
        </div>
      </div>
      <div className="provider-list">
        {providers.map((provider) => {
          const guide = PROVIDER_GUIDES[provider.name] ?? PROVIDER_GUIDES.youtube;
          const connectedCount =
            provider.connectedAccounts > 0
              ? provider.connectedAccounts
              : accounts.filter((account) => account.provider === provider.name).length;
          const callbackUri = provider.callbackUri || provider.redirectUri;
          const badge = providerStatusBadge(provider);
          const isExpanded = expandedProvider === provider.name;
          const isConfigured = provider.configured ?? provider.enabled;

          return (
            <article className={`provider-row${isExpanded ? " expanded" : ""}`} key={provider.name}>
              <div className="provider-row-top">
                <div className="provider-row-title">
                  <ProviderPip provider={provider.name} label={guide.label} />
                  <span className={`status-tag literal${badge.tone ? ` ${badge.tone}` : ""}`}>
                    {badge.text}
                  </span>
                  {connectedCount > 0 ? (
                    <span className="status-tag literal healthy">{connectedCount} connected</span>
                  ) : null}
                </div>
                <div className="provider-row-actions">
                  <button
                    type="button"
                    className={`btn btn-secondary btn-sm${isExpanded ? " active-toggle" : ""}`}
                    aria-expanded={isExpanded}
                    aria-controls={`provider-config-${provider.name}`}
                    onClick={() => setExpandedProvider(isExpanded ? null : provider.name)}
                  >
                    <SetupIcon size={13} />
                    <span>Configure</span>
                    {isExpanded ? <ChevronUpIcon size={13} /> : <ChevronDownIcon size={13} />}
                  </button>
                  {isConfigured ? (
                    <a className={`btn ${isPrimary ? "btn-primary" : "btn-secondary"}`} href={provider.connectPath}>
                      Connect {guide.label}
                    </a>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled
                      title={`Save ${guide.label} credentials under Configure first`}
                    >
                      Connect {guide.label}
                    </button>
                  )}
                </div>
              </div>
              <div className="uri-copy-row">
                <code className="redirect-uri">{callbackUri}</code>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => copyUri(provider.name, callbackUri)}
                >
                  {copiedProvider === provider.name ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                  <span>{copiedProvider === provider.name ? "Copied" : "Copy URI"}</span>
                </button>
              </div>
              {!isConfigured ? (
                <p className="provider-hint">
                  Save {guide.label} credentials under Configure to enable OAuth.
                </p>
              ) : null}

              {isExpanded ? (
                <ProviderConfigPanel
                  provider={provider}
                  guide={guide}
                  onSave={async (input) => {
                    if (!onSaveProvider) throw new Error("Provider configuration endpoint is unavailable.");
                    await onSaveProvider(provider.name, input);
                  }}
                  onDelete={async () => {
                    if (!onDeleteProvider) throw new Error("Provider configuration endpoint is unavailable.");
                    await onDeleteProvider(provider.name);
                  }}
                  onCancel={() => setExpandedProvider(null)}
                />
              ) : null}
            </article>
          );
        })}
      </div>
    </section>
  );
}

function SyncStatusSection({
  accounts,
  results,
  submitting,
  onRetry,
}: {
  accounts: SetupAccountInfo[];
  results: SetupInitialSyncResult[];
  submitting: boolean;
  onRetry: () => void;
}) {
  const resultByAccount = new Map(results.map((r) => [r.accountId, r]));
  return (
    <section className="panel setup-block" aria-labelledby="sync-heading">
      <div className="panel-head">
        <div>
          <h2 id="sync-heading">Initial sync status</h2>
          <p className="panel-sub">Track backfill progress or retry failed provider imports.</p>
        </div>
      </div>
      {accounts.length === 0 ? (
        <p className="empty-inline">No accounts connected yet. Connect a provider above to begin.</p>
      ) : (
        <div className="sync-list" aria-live="polite">
          {accounts.map((account) => {
            const result = resultByAccount.get(account.id);
            const errorMessage = result?.errorMessage ?? account.errorMessage;
            const status = submitting && needsInitialSync(account) && result?.status !== "completed"
              ? "syncing"
              : result
                ? statusLabel(result.status)
                : statusLabel(account.status);
            const isFailed = status === "failed";
            return (
              <article className="sync-row" key={account.id}>
                <div className="sync-row-main">
                  <ProviderPip provider={account.provider} showLabel={false} />
                  <div>
                    <strong>{account.displayName}</strong>
                    <span className="cell-muted">{providerDisplayName(account.provider)}</span>
                  </div>
                </div>
                <div className="sync-row-right">
                  {result && resultSummary(result) ? <span className="tabular cell-muted">{resultSummary(result)}</span> : null}
                  <span className={`status-tag ${status === "completed" ? "healthy" : isFailed ? "error" : ""}`}>
                    {status}
                  </span>
                  {isFailed ? (
                    <button type="button" className="btn btn-secondary btn-sm" disabled={submitting} onClick={onRetry}>
                      <SyncIcon size={13} />
                      <span>Retry</span>
                    </button>
                  ) : null}
                </div>
                {errorMessage ? <p className="inline-error sync-row-error">{errorMessage}</p> : null}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function SetupView({
  context,
  onInitialSync,
  onRefresh,
  onContinueToDashboard,
  onSaveProvider,
  onDeleteProvider,
}: SetupViewProps) {
  const [mode, setMode] = useState<BackfillMode>("all");
  const [since, setSince] = useState("");
  const [results, setResults] = useState<SetupInitialSyncResult[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  const pendingAccounts = context.accounts.filter(needsInitialSync);
  const currentStep = activeStepIndex(context, results.length > 0, pendingAccounts.length);

  const runSync = async () => {
    setValidationError(null);
    setRequestError(null);
    setRefreshError(null);
    const selectedSince = mode === "since" ? dateValue(since) : null;
    if (mode === "since" && !selectedSince) {
      setValidationError("Choose a start date.");
      return;
    }
    setSubmitting(true);
    let nextResults: SetupInitialSyncResult[];
    try {
      nextResults = await onInitialSync({ mode, since: selectedSince });
    } catch {
      setRequestError("Initial sync could not be completed. Try again.");
      setSubmitting(false);
      return;
    }
    setResults((current) => {
      const byAccount = new Map(current.map((r) => [r.accountId, r]));
      for (const r of nextResults) byAccount.set(r.accountId, r);
      return [...byAccount.values()];
    });
    try {
      await onRefresh();
    } catch {
      setRefreshError("Dashboard data could not be refreshed. Results are preserved.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="setup-shell">
      <header className="setup-head">
        <div>
          <h1>Set up your workspace</h1>
          <p className="panel-sub">Connect official OAuth providers, choose a backfill policy, and run your initial sync.</p>
        </div>
        <button type="button" className="btn btn-secondary" onClick={onContinueToDashboard}>
          Continue to dashboard
        </button>
      </header>

      <ol className="setup-stepper" aria-label="Setup progress">
        {STEP_LABELS.map((label, index) => {
          const done = index < currentStep;
          const active = index === currentStep;
          return (
            <li key={label} className={done ? "done" : active ? "active" : undefined}>
              <span className="step-num" aria-hidden="true">
                {done ? <CheckIcon size={12} /> : index + 1}
              </span>
              <span>{label}</span>
            </li>
          );
        })}
      </ol>

      <section className="panel setup-block" aria-labelledby="readiness-heading">
        <div className="panel-head">
          <div className="setup-inline-summary">
            <h2 id="readiness-heading">Readiness</h2>
            <p className="panel-sub">
              {context.encryptionKeyValid
                ? "Encryption key ready"
                : "Encryption key is not valid. Contact the administrator."}
            </p>
          </div>
          <span className={`status-tag ${context.encryptionKeyValid ? "healthy" : "error"}`}>
            {context.encryptionKeyValid ? "ready" : "blocked"}
          </span>
        </div>
      </section>

      <ProviderConnectSection
        providers={context.providers}
        accounts={context.accounts}
        isPrimary={currentStep === 1}
        onSaveProvider={onSaveProvider}
        onDeleteProvider={onDeleteProvider}
      />

      <section className="panel setup-block" aria-labelledby="import-heading">
        <div className="panel-head">
          <div>
            <h2 id="import-heading">Choose an initial import</h2>
            <p className="panel-sub">Applies to connected accounts that have not completed an initial sync.</p>
          </div>
        </div>
        <form className="setup-form" onSubmit={(event) => { event.preventDefault(); void runSync(); }}>
          <fieldset className="choice-grid">
            <legend className="sr-only">Import choice</legend>
            {MODES.map((option) => (
              <label className={`choice-option${mode === option.value ? " selected" : ""}`} key={option.value}>
                <input
                  type="radio"
                  name="backfill-mode"
                  value={option.value}
                  checked={mode === option.value}
                  onChange={() => setMode(option.value)}
                />
                <span>
                  <strong>{option.label}</strong>
                  <small>{option.description}</small>
                </span>
              </label>
            ))}
          </fieldset>
          {mode === "since" ? (
            <label className="filter-field setup-since-field">
              <span>Start date</span>
              <input type="date" aria-invalid={validationError ? "true" : "false"} value={since} onChange={(e) => setSince(e.target.value)} />
            </label>
          ) : null}
          {validationError ? <p className="inline-error" role="alert">{validationError}</p> : null}
          {requestError ? <p className="inline-error" role="alert">{requestError}</p> : null}
          {refreshError ? <p className="inline-error" role="alert">{refreshError}</p> : null}
          <div className="setup-form-actions">
            <button type="submit" className="btn btn-primary" disabled={submitting || pendingAccounts.length === 0}>
              {submitting ? "Syncing…" : "Start initial sync"}
            </button>
          </div>
        </form>
      </section>

      <SyncStatusSection
        accounts={context.accounts}
        results={results}
        submitting={submitting}
        onRetry={() => void runSync()}
      />
    </main>
  );
}
