import { describe, expect, it, vi } from "vitest";

import {
  alertOnAuthFailure,
  createNtfyNotifier,
  type AuthAlertStore,
  type Notifier,
  type PendingAuthAlert,
} from "../../src/services/alerts.js";

const pending: PendingAuthAlert = {
  accountId: "account-1",
  provider: "youtube",
  displayName: "Main Devlog",
  lastSuccessfulSync: new Date("2026-11-30T17:01:58Z"),
};

class MemoryAlertStore implements AuthAlertStore {
  sentAt: Date | null = null;
  constructor(public stale: boolean) {}
  async pendingAuthAlert(accountId: string) {
    return this.stale && this.sentAt === null ? { ...pending, accountId } : null;
  }
  async markAuthAlertSent(_accountId: string, sentAt: Date) {
    this.sentAt = sentAt;
  }
}

function notifier(delivered: boolean): Notifier & { send: ReturnType<typeof vi.fn> } {
  return { send: vi.fn(async () => delivered) };
}

describe("alertOnAuthFailure", () => {
  const now = () => new Date("2026-11-30T23:02:03Z");

  it("sends one alert per outage and records the delivery", async () => {
    const store = new MemoryAlertStore(true);
    const push = notifier(true);
    const input = { accountId: "account-1", store, notifier: push, appBaseUrl: "https://shorts.example/", now };

    await expect(alertOnAuthFailure(input)).resolves.toBe("sent");
    await expect(alertOnAuthFailure(input)).resolves.toBe("not_needed");

    expect(push.send).toHaveBeenCalledOnce();
    expect(store.sentAt).toEqual(now());
    const message = push.send.mock.calls[0]![0];
    expect(message.title).toBe("Shorts analytics: reconnect Main Devlog");
    expect(message.message).toContain('YouTube account "Main Devlog"');
    expect(message.message).toContain("Last successful sync: Nov 30, 11:01 AM CST.");
    expect(message.click).toBe("https://shorts.example/");
    expect(message.priority).toBe("high");
  });

  it("does not record a delivery that ntfy rejected, so the next sync retries", async () => {
    const store = new MemoryAlertStore(true);
    const input = { accountId: "account-1", store, notifier: notifier(false), appBaseUrl: "https://s", now };

    await expect(alertOnAuthFailure(input)).resolves.toBe("delivery_failed");
    expect(store.sentAt).toBeNull();
    await expect(alertOnAuthFailure({ ...input, notifier: notifier(true) })).resolves.toBe("sent");
  });

  it("sends nothing when the account is not stale with an authentication error", async () => {
    const push = notifier(true);
    await expect(
      alertOnAuthFailure({ accountId: "account-1", store: new MemoryAlertStore(false), notifier: push, appBaseUrl: "https://s", now }),
    ).resolves.toBe("not_needed");
    expect(push.send).not.toHaveBeenCalled();
  });
});

describe("createNtfyNotifier", () => {
  it("posts to the topic with bearer auth and ntfy headers", async () => {
    const fetcher = vi.fn(async () => new Response("{}", { status: 200 }));
    const push = createNtfyNotifier(
      { url: "http://ntfy.example/", topic: "shorts analytics", token: "tk_secret" },
      { fetcher },
    );

    await expect(
      push.send({ title: "Reconnect Café", message: "body", priority: "high", tags: ["warning"], click: "https://s/" }),
    ).resolves.toBe(true);

    const [url, init] = fetcher.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe("http://ntfy.example/shorts%20analytics");
    expect(init.method).toBe("POST");
    expect(init.body).toBe("body");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer tk_secret");
    expect(headers.Priority).toBe("high");
    expect(headers.Tags).toBe("warning");
    expect(headers.Click).toBe("https://s/");
    expect(headers.Title).toBe(`=?UTF-8?B?${Buffer.from("Reconnect Café").toString("base64")}?=`);
  });

  it("omits the Authorization header when no token is configured", async () => {
    const fetcher = vi.fn(async () => new Response("{}", { status: 200 }));
    await createNtfyNotifier({ url: "http://ntfy.example", topic: "t", token: "" }, { fetcher }).send({
      title: "t",
      message: "m",
      priority: "default",
    });
    const init = (fetcher.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it("returns false without throwing on a rejected or failed request", async () => {
    const logger = { warn: vi.fn() };
    const rejected = createNtfyNotifier(
      { url: "http://ntfy.example", topic: "t", token: "tk_secret" },
      { fetcher: async () => new Response("forbidden", { status: 403 }), logger },
    );
    await expect(rejected.send({ title: "t", message: "m", priority: "high" })).resolves.toBe(false);

    const unreachable = createNtfyNotifier(
      { url: "http://ntfy.example", topic: "t", token: "tk_secret" },
      { fetcher: async () => { throw new TypeError("fetch failed"); }, logger },
    );
    await expect(unreachable.send({ title: "t", message: "m", priority: "high" })).resolves.toBe(false);
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(logger.warn.mock.calls.flat().join(" ")).not.toContain("tk_secret");
  });
});
