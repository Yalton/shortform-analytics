import { describe, expect, it, vi } from "vitest";

import {
  failInterruptedSyncRuns,
  INTERRUPTED_SYNC_RUN_AGE_MS,
  type InterruptedRunStore,
} from "../../src/services/sync.js";

const now = new Date("2026-01-01T12:00:00.000Z");
const cutoff = new Date(now.getTime() - INTERRUPTED_SYNC_RUN_AGE_MS);

function fakeStore(leasedAccounts: string[] = []) {
  const failRunningSyncRuns = vi.fn(async () => 1);
  const store: InterruptedRunStore = {
    listAccountIdsWithRunningSyncRuns: vi.fn(async () => ["account-a", "account-b"]),
    withAccountLease: async (accountId, operation) =>
      leasedAccounts.includes(accountId)
        ? { acquired: false }
        : { acquired: true, value: await operation({ failRunningSyncRuns }) },
  };
  return { store, failRunningSyncRuns };
}

describe("failInterruptedSyncRuns", () => {
  it("fails old running runs of every account whose sync lock is free", async () => {
    const { store, failRunningSyncRuns } = fakeStore();

    await expect(failInterruptedSyncRuns(store, () => now)).resolves.toBe(2);

    expect(store.listAccountIdsWithRunningSyncRuns).toHaveBeenCalledWith(cutoff);
    expect(failRunningSyncRuns).toHaveBeenCalledWith("account-a", cutoff, now);
    expect(failRunningSyncRuns).toHaveBeenCalledWith("account-b", cutoff, now);
  });

  it("leaves an account alone while a sync holds its lock", async () => {
    const { store, failRunningSyncRuns } = fakeStore(["account-a"]);

    await expect(failInterruptedSyncRuns(store, () => now)).resolves.toBe(1);

    expect(failRunningSyncRuns).toHaveBeenCalledTimes(1);
    expect(failRunningSyncRuns).toHaveBeenCalledWith("account-b", cutoff, now);
  });
});
