// @vitest-environment jsdom

import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { ProviderName } from "../../src/providers/types.js";
import type {
  SaveProviderConfigInput,
  SetupContext,
  SetupInitialSyncResult,
  SetupProviderInfo,
} from "../../src/services/setup.js";
import { SetupView } from "../../web/views/Setup.js";

const context: SetupContext = {
  encryptionKeyValid: true,
  providers: [
    {
      provider: "youtube",
      name: "youtube",
      displayName: "YouTube",
      enabled: true,
      configured: true,
      source: "env",
      mock: false,
      clientId: "env-youtube-id",
      hasClientSecret: true,
      hasApiKey: false,
      callbackUri: "http://localhost:5010/api/youtube/connect/callback",
      redirectUri: "http://localhost:5010/api/youtube/connect/callback",
      connectPath: "/api/providers/youtube/connect/start",
      connectedAccounts: 1,
    },
    {
      provider: "tiktok",
      name: "tiktok",
      displayName: "TikTok",
      enabled: true,
      configured: true,
      source: "mock",
      mock: true,
      clientId: "",
      hasClientSecret: false,
      hasApiKey: false,
      callbackUri: "http://localhost:5010/api/providers/tiktok/connect/callback",
      redirectUri: "http://localhost:5010/api/providers/tiktok/connect/callback",
      connectPath: "/api/providers/tiktok/connect/start",
      connectedAccounts: 1,
    },
    {
      provider: "instagram",
      name: "instagram",
      displayName: "Instagram",
      enabled: true,
      configured: true,
      source: "mock",
      mock: true,
      clientId: "",
      hasClientSecret: false,
      hasApiKey: false,
      callbackUri: "http://localhost:5010/api/providers/instagram/connect/callback",
      redirectUri: "http://localhost:5010/api/providers/instagram/connect/callback",
      connectPath: "/api/providers/instagram/connect/start",
      connectedAccounts: 0,
    },
  ],
  accounts: [
    {
      id: "youtube-account",
      provider: "youtube",
      displayName: "YouTube channel",
      backfillMode: null,
      backfillSince: null,
      lastSuccessfulSync: null,
      status: "queued",
      latestSyncPagesProcessed: null,
      latestSyncItemsProcessed: null,
      errorMessage: null,
    },
    {
      id: "tiktok-account",
      provider: "tiktok",
      displayName: "TikTok account",
      backfillMode: null,
      backfillSince: null,
      lastSuccessfulSync: null,
      status: "syncing",
      latestSyncPagesProcessed: 1,
      latestSyncItemsProcessed: 3,
      errorMessage: null,
    },
  ],
};

const results: SetupInitialSyncResult[] = [
  {
    accountId: "youtube-account",
    provider: "youtube",
    displayName: "YouTube channel",
    status: "completed",
    syncRunId: "run-youtube",
    pagesProcessed: 2,
    itemsProcessed: 14,
    errorMessage: null,
  },
  {
    accountId: "tiktok-account",
    provider: "tiktok",
    displayName: "TikTok account",
    status: "failed",
    syncRunId: "run-tiktok",
    pagesProcessed: null,
    itemsProcessed: null,
    errorMessage: "TikTok import failed safely.",
  },
];

function renderSetup(overrides: Partial<React.ComponentProps<typeof SetupView>> = {}) {
  return render(
    <SetupView
      context={context}
      onInitialSync={vi.fn().mockResolvedValue(results)}
      onRefresh={vi.fn().mockResolvedValue(undefined)}
      onContinueToDashboard={vi.fn()}
      {...overrides}
    />,
  );
}

describe("setup view", () => {
  it("shows readiness, provider callback URIs, mock labels, and all import choices", () => {
    renderSetup();

    expect(screen.getByRole("list", { name: "Setup progress" })).toHaveTextContent("Readiness");
    expect(screen.getByText("Encryption key ready")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /connect youtube/i })).toHaveAttribute(
      "href",
      "/api/providers/youtube/connect/start",
    );
    expect(screen.getByText("http://localhost:5010/api/youtube/connect/callback")).toBeInTheDocument();
    expect(screen.getByText("http://localhost:5010/api/providers/tiktok/connect/callback")).toBeInTheDocument();
    expect(screen.getByText("http://localhost:5010/api/providers/instagram/connect/callback")).toBeInTheDocument();
    expect(screen.getAllByText("mock data")).toHaveLength(2);
    expect(screen.getByRole("radio", { name: /all available content/i })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /content since/i })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /metadata now/i })).toBeInTheDocument();
  });

  it("blocks a since import without a date and sends a UTC date when valid", async () => {
    const onInitialSync = vi.fn().mockResolvedValue(results);
    renderSetup({ onInitialSync });

    fireEvent.click(screen.getByRole("radio", { name: /content since/i }));
    fireEvent.click(screen.getByRole("button", { name: /start initial sync/i }));

    expect(onInitialSync).not.toHaveBeenCalled();
    expect(screen.getByText("Choose a start date.")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/start date/i), { target: { value: "2026-08-01" } });
    fireEvent.click(screen.getByRole("button", { name: /start initial sync/i }));

    await waitFor(() => expect(onInitialSync).toHaveBeenCalledWith({
      mode: "since",
      since: new Date("2026-08-01T00:00:00.000Z"),
    }));
  });

  it("shows queued and syncing rows, then preserves a completed row beside a failed result", async () => {
    let resolveSync!: (value: SetupInitialSyncResult[]) => void;
    const onInitialSync = vi.fn(() => new Promise<SetupInitialSyncResult[]>((resolve) => {
      resolveSync = resolve;
    }));
    renderSetup({ onInitialSync });

    expect(screen.getByText("queued")).toBeInTheDocument();
    expect(screen.getByText("syncing")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /start initial sync/i }));
    await waitFor(() => expect(screen.getAllByText("syncing")).toHaveLength(2));

    resolveSync(results);

    await waitFor(() => {
      expect(screen.getByText("completed")).toBeInTheDocument();
      expect(screen.getByText("failed")).toBeInTheDocument();
    });
    expect(screen.getByText("14 items across 2 pages")).toBeInTheDocument();
    expect(screen.getByText("TikTok import failed safely.")).toBeInTheDocument();
  });

  it("preserves returned results when the post-sync refresh fails", async () => {
    const onRefresh = vi.fn().mockRejectedValue(new Error("dashboard refresh failed"));
    renderSetup({ onRefresh });

    fireEvent.click(screen.getByRole("button", { name: /start initial sync/i }));

    await waitFor(() => expect(screen.getByText("14 items across 2 pages")).toBeInTheDocument());
    expect(screen.getByText("TikTok import failed safely.")).toBeInTheDocument();
    expect(screen.getByText("Dashboard data could not be refreshed. Results are preserved.")).toBeInTheDocument();
    expect(screen.queryByText("Initial sync could not be completed. Try again.")).not.toBeInTheDocument();
  });

  it("shows a persisted account error when there is no current result error", () => {
    const contextWithPersistedError: SetupContext = {
      ...context,
      accounts: context.accounts.map((account) => account.id === "tiktok-account"
        ? { ...account, errorMessage: "Persisted account error." }
        : account),
    };

    renderSetup({ context: contextWithPersistedError });

    expect(screen.getByText("Persisted account error.")).toBeInTheDocument();
  });

  it("calls the dashboard escape after results are visible", async () => {
    const onContinueToDashboard = vi.fn();
    renderSetup({ onContinueToDashboard });

    fireEvent.click(screen.getByRole("button", { name: /start initial sync/i }));
    fireEvent.click(await screen.findByRole("button", { name: /continue to dashboard/i }));

    expect(onContinueToDashboard).toHaveBeenCalledOnce();
  });

  it("renders all 3 providers with console links, saves credentials, enables Connect, and clears saved credentials", async () => {
    const initialProviders: SetupProviderInfo[] = [
      {
        provider: "youtube",
        name: "youtube",
        displayName: "YouTube",
        enabled: true,
        configured: true,
        source: "env",
        mock: false,
        clientId: "env-yt-id",
        hasClientSecret: true,
        hasApiKey: false,
        callbackUri: "https://shorts.example.test/api/youtube/connect/callback",
        redirectUri: "https://shorts.example.test/api/youtube/connect/callback",
        connectPath: "/api/providers/youtube/connect/start",
        connectedAccounts: 1,
      },
      {
        provider: "tiktok",
        name: "tiktok",
        displayName: "TikTok",
        enabled: true,
        configured: false,
        source: "none",
        mock: false,
        clientId: "",
        hasClientSecret: false,
        hasApiKey: false,
        callbackUri: "https://shorts.example.test/api/providers/tiktok/connect/callback",
        redirectUri: "https://shorts.example.test/api/providers/tiktok/connect/callback",
        connectPath: "/api/providers/tiktok/connect/start",
        connectedAccounts: 0,
      },
      {
        provider: "instagram",
        name: "instagram",
        displayName: "Instagram",
        enabled: true,
        configured: false,
        source: "none",
        mock: false,
        clientId: "",
        hasClientSecret: false,
        hasApiKey: false,
        callbackUri: "https://shorts.example.test/api/providers/instagram/connect/callback",
        redirectUri: "https://shorts.example.test/api/providers/instagram/connect/callback",
        connectPath: "/api/providers/instagram/connect/start",
        connectedAccounts: 0,
      },
    ];

    const savedInputs: Array<{ provider: ProviderName; input: SaveProviderConfigInput }> = [];
    const deletedProviders: ProviderName[] = [];

    function Harness() {
      const [providers, setProviders] = useState(initialProviders);
      return (
        <SetupView
          context={{ encryptionKeyValid: true, providers, accounts: [] }}
          onInitialSync={vi.fn().mockResolvedValue([])}
          onRefresh={vi.fn().mockResolvedValue(undefined)}
          onContinueToDashboard={vi.fn()}
          onSaveProvider={async (provider, input) => {
            savedInputs.push({ provider, input });
            const next: SetupProviderInfo = {
              ...providers.find((p) => p.name === provider)!,
              configured: true,
              source: "ui",
              clientId: input.clientId,
              hasClientSecret: true,
            };
            setProviders((current) => current.map((p) => (p.name === provider ? next : p)));
            return next;
          }}
          onDeleteProvider={async (provider) => {
            deletedProviders.push(provider);
            const next: SetupProviderInfo = {
              ...providers.find((p) => p.name === provider)!,
              configured: false,
              source: "none",
              clientId: "",
              hasClientSecret: false,
            };
            setProviders((current) => current.map((p) => (p.name === provider ? next : p)));
            return next;
          }}
        />
      );
    }

    render(<Harness />);

    expect(screen.getByText("Via .env")).toBeInTheDocument();
    expect(screen.getAllByText("Not configured")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Connect TikTok" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Connect Instagram Reels" })).toBeDisabled();

    const configureButtons = screen.getAllByRole("button", { name: /configure/i });
    expect(configureButtons).toHaveLength(3);

    // Open TikTok Configure panel
    fireEvent.click(configureButtons[1]!);

    const consoleLink = screen.getByRole("link", { name: /tiktok for developers/i });
    expect(consoleLink).toHaveAttribute("href", "https://developers.tiktok.com/apps/");
    expect(consoleLink).toHaveAttribute("target", "_blank");
    expect(consoleLink).toHaveAttribute("rel", "noopener noreferrer");

    fireEvent.change(screen.getByLabelText("Client Key"), { target: { value: "tt-app-key" } });
    fireEvent.change(screen.getByLabelText("Client Secret"), { target: { value: "tt-app-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Save credentials" }));

    await waitFor(() => expect(screen.getByRole("link", { name: "Connect TikTok" })).toHaveAttribute(
      "href",
      "/api/providers/tiktok/connect/start",
    ));
    expect(savedInputs).toEqual([
      { provider: "tiktok", input: { clientId: "tt-app-key", clientSecret: "tt-app-secret" } },
    ]);
    expect(screen.getByText("Configured")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Saved — leave blank to keep")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear saved credentials" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Connect TikTok" })).toBeDisabled());
    expect(deletedProviders).toEqual(["tiktok"]);

    // Open Instagram Reels Configure panel and verify Meta console link
    fireEvent.click(configureButtons[2]!);
    const metaLink = screen.getByRole("link", { name: /meta for developers/i });
    expect(metaLink).toHaveAttribute("href", "https://developers.facebook.com/apps/");

    // Open YouTube Configure panel and verify Google Cloud console link & API key field
    fireEvent.click(configureButtons[0]!);
    const googleLink = screen.getByRole("link", { name: /google cloud console/i });
    expect(googleLink).toHaveAttribute("href", "https://console.cloud.google.com/apis/credentials");
    expect(screen.getByLabelText(/youtube data api key/i)).toBeInTheDocument();
  });
});
