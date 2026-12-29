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
});
