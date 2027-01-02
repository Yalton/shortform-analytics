import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { loadConfig } from "./config.js";
import { createRuntime } from "./runtime.js";

export type WorkerTimer = (
  callback: () => void,
  intervalMs: number,
) => NodeJS.Timeout;

export type WorkerHandle = {
  ready: Promise<void>;
  stop: () => void;
};

export function startWorker(input: {
  intervalMs: number;
  syncAllAccounts: () => Promise<void>;
  /** Runs once, before the first sync. */
  failInterruptedSyncRuns?: () => Promise<number>;
  setIntervalFn?: WorkerTimer;
  clearIntervalFn?: (timer: NodeJS.Timeout) => void;
  logger: {
    info: (message: string) => void;
    error: (message: string) => void;
  };
}): WorkerHandle {
  const setIntervalFn = input.setIntervalFn ?? ((callback, intervalMs) => setInterval(callback, intervalMs));
  const clearIntervalFn = input.clearIntervalFn ?? ((timer) => clearInterval(timer));
  const run = async (): Promise<void> => {
    try {
      await input.syncAllAccounts();
      input.logger.info("scheduled analytics sync completed");
    } catch {
      input.logger.error("scheduled analytics sync failed");
    }
  };
  const recover = async (): Promise<void> => {
    try {
      const failed = (await input.failInterruptedSyncRuns?.()) ?? 0;
      if (failed > 0) input.logger.info(`marked ${failed} interrupted sync run(s) as failed`);
    } catch {
      input.logger.error("could not check for interrupted sync runs");
    }
  };
  const ready = recover().then(run);
  const timer = setIntervalFn(() => {
    void run();
  }, input.intervalMs);

  return { ready, stop: () => clearIntervalFn(timer) };
}

export async function startProductionWorker(): Promise<WorkerHandle & { close: () => Promise<void> }> {
  const config = loadConfig();
  const runtime = await createRuntime(config);
  const worker = startWorker({
    intervalMs: config.syncIntervalMs,
    syncAllAccounts: runtime.syncAllAccounts,
    failInterruptedSyncRuns: runtime.failInterruptedSyncRuns,
    logger: {
      info: (message) => console.info(message),
      error: (message) => console.error(message),
    },
  });
  return { ...worker, close: runtime.close };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const worker = await startProductionWorker();
  const shutdown = async () => {
    worker.stop();
    await worker.close();
  };
  process.once("SIGTERM", () => void shutdown());
  process.once("SIGINT", () => void shutdown());
}
