/**
 * Push alerts for account sync failures that need the owner.
 *
 * An authentication failure (a provider grant that expired or was revoked)
 * never fixes itself: every later sync fails the same way until somebody
 * reconnects the account. Without a push, the only sign is a stale badge on
 * the dashboard, which went unseen for five days in sfa-2vs. This module sends
 * one ntfy message per outage. The account row remembers that the message was
 * delivered, so restarts and the six-hourly sweep do not repeat it, and the
 * next successful sync clears the mark so a later outage alerts again.
 */

export type AlertMessage = {
  title: string;
  message: string;
  priority: "min" | "low" | "default" | "high" | "urgent";
  tags?: string[];
  click?: string;
};

export interface Notifier {
  /** Resolves true only when the message was accepted (HTTP 2xx). Never throws. */
  send(message: AlertMessage): Promise<boolean>;
}

export type NtfyConfig = {
  url: string;
  topic: string;
  token: string;
};

const NTFY_TIMEOUT_MS = 10_000;

export function createNtfyNotifier(
  config: NtfyConfig,
  options: {
    fetcher?: (input: string | URL, init?: RequestInit) => Promise<Response>;
    timeoutMs?: number;
    logger?: { warn: (message: string) => void };
  } = {},
): Notifier {
  const fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
  const timeoutMs = options.timeoutMs ?? NTFY_TIMEOUT_MS;
  const logger = options.logger ?? { warn: (message: string) => console.warn(message) };
  const endpoint = `${config.url.replace(/\/+$/, "")}/${encodeURIComponent(config.topic)}`;

  return {
    async send(message) {
      const headers: Record<string, string> = {
        // HTTP headers must be ASCII; ntfy decodes RFC 2047 encoded words.
        Title: encodeHeader(message.title),
        Priority: message.priority,
      };
      if (message.tags && message.tags.length > 0) headers.Tags = message.tags.join(",");
      if (message.click) headers.Click = message.click;
      if (config.token !== "") headers.Authorization = `Bearer ${config.token}`;
      try {
        const response = await fetcher(endpoint, {
          method: "POST",
          headers,
          body: message.message,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (response.ok) return true;
        logger.warn(`ntfy alert was rejected: HTTP ${response.status}`);
        return false;
      } catch (error) {
        logger.warn(`ntfy alert could not be sent: ${error instanceof Error ? error.name : "unknown error"}`);
        return false;
      }
    },
  };
}

function encodeHeader(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

export type PendingAuthAlert = {
  accountId: string;
  provider: string;
  displayName: string;
  lastSuccessfulSync: Date | null;
};

export interface AuthAlertStore {
  /**
   * The account, if it is currently stale with an authentication error and
   * no alert has been delivered for this outage yet; otherwise null.
   */
  pendingAuthAlert(accountId: string): Promise<PendingAuthAlert | null>;
  /** Records that the alert for the current outage was delivered. */
  markAuthAlertSent(accountId: string, sentAt: Date): Promise<void>;
}

export type AuthAlertOutcome = "sent" | "not_needed" | "delivery_failed";

export async function alertOnAuthFailure(input: {
  accountId: string;
  store: AuthAlertStore;
  notifier: Notifier;
  appBaseUrl: string;
  now?: () => Date;
}): Promise<AuthAlertOutcome> {
  const now = input.now ?? (() => new Date());
  const pending = await input.store.pendingAuthAlert(input.accountId);
  if (!pending) return "not_needed";

  const lastGood = pending.lastSuccessfulSync
    ? `Last successful sync: ${formatOwnerTime(pending.lastSuccessfulSync)}.`
    : "It has never synced successfully.";
  const accountsUrl = `${input.appBaseUrl.replace(/\/+$/, "")}/`;
  const delivered = await input.notifier.send({
    title: `Shorts analytics: reconnect ${pending.displayName}`,
    message:
      `The ${providerLabel(pending.provider)} account "${pending.displayName}" lost its authorization ` +
      `and stopped syncing. ${lastGood} Reconnect it at ${accountsUrl}`,
    priority: "high",
    tags: ["warning"],
    click: accountsUrl,
  });
  if (!delivered) return "delivery_failed";
  await input.store.markAuthAlertSent(input.accountId, now());
  return "sent";
}

/** The owner reads alerts in US Central time, e.g. "Nov 30, 11:01 AM CST". */
function formatOwnerTime(value: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(value);
}

function providerLabel(provider: string): string {
  switch (provider) {
    case "youtube":
      return "YouTube";
    case "tiktok":
      return "TikTok";
    case "instagram":
      return "Instagram";
    default:
      return provider;
  }
}
