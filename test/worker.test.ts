import { describe, expect, it, vi } from "vitest";

import { startWorker, type WorkerTimer } from "../src/worker.js";

describe("worker scheduler", () => {
  it("runs the sync immediately and on its interval", async () => {
    let fire: (() => void) | undefined;
    const setIntervalFn: WorkerTimer = (callback) => {
      fire = callback;
      return 1 as unknown as NodeJS.Timeout;
    };
    const syncAllAccounts = vi.fn().mockResolvedValue(undefined);
    const worker = startWorker({
      intervalMs: 6 * 60 * 60 * 1000,
      syncAllAccounts,
      setIntervalFn,
      logger: { info: vi.fn(), error: vi.fn() },
    });

    await worker.ready;
    expect(syncAllAccounts).toHaveBeenCalledTimes(1);
    fire!();
    await Promise.resolve();
    expect(syncAllAccounts).toHaveBeenCalledTimes(2);
    worker.stop();
  });

  it("fails interrupted runs before the first sync", async () => {
    const calls: string[] = [];
    const info = vi.fn();
    const worker = startWorker({
      intervalMs: 1000,
      failInterruptedSyncRuns: async () => {
        calls.push("recover");
        return 2;
      },
      syncAllAccounts: async () => {
        calls.push("sync");
      },
      setIntervalFn: () => 1 as unknown as NodeJS.Timeout,
      clearIntervalFn: vi.fn(),
      logger: { info, error: vi.fn() },
    });

    await worker.ready;
    expect(calls).toEqual(["recover", "sync"]);
    expect(info).toHaveBeenCalledWith("marked 2 interrupted sync run(s) as failed");
    worker.stop();
  });

  it("still syncs when failing interrupted runs throws", async () => {
    const syncAllAccounts = vi.fn().mockResolvedValue(undefined);
    const error = vi.fn();
    const worker = startWorker({
      intervalMs: 1000,
      failInterruptedSyncRuns: async () => {
        throw new Error("database unavailable");
      },
      syncAllAccounts,
      setIntervalFn: () => 1 as unknown as NodeJS.Timeout,
      clearIntervalFn: vi.fn(),
      logger: { info: vi.fn(), error },
    });

    await worker.ready;
    expect(syncAllAccounts).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith("could not check for interrupted sync runs");
    worker.stop();
  });
});
