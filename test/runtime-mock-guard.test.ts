import { describe, expect, it, vi } from "vitest";

import type { ProviderName } from "../src/providers/types.js";
import {
  MOCK_GUARDS,
  assertNoRealInstagramConnection,
  assertNoRealTikTokConnection,
} from "../src/runtime.js";

const REAL_TIKTOK_USER_ID = "7261994512345678901";
const REAL_INSTAGRAM_USER_ID = "17841400000000000";

function connections(stored: Partial<Record<ProviderName, string[]>>) {
  return {
    listProviderUserIds: vi.fn(async (provider: ProviderName) => stored[provider] ?? []),
  };
}

// createRuntime's guardMockProvider dispatches through MOCK_GUARDS, so these
// are the functions the running application calls -- not lookalike wrappers
// beside it. The identity assertions below pin that down.
const cases = [
  {
    provider: "tiktok" as const,
    guard: assertNoRealTikTokConnection,
    envVar: "TIKTOK_MOCK",
    realUserId: REAL_TIKTOK_USER_ID,
    mockUserId: "mock-tiktok-account",
    otherProvider: "instagram" as const,
  },
  {
    provider: "instagram" as const,
    guard: assertNoRealInstagramConnection,
    envVar: "INSTAGRAM_MOCK",
    realUserId: REAL_INSTAGRAM_USER_ID,
    mockUserId: "mock-instagram-account",
    otherProvider: "tiktok" as const,
  },
];

describe("the boot guard the runtime actually runs", () => {
  it("covers every provider that has a mock, and no other", () => {
    expect(Object.keys(MOCK_GUARDS).sort()).toEqual(["instagram", "tiktok"]);
  });

  it("dispatches to the exported wrappers these tests exercise", () => {
    expect(MOCK_GUARDS.tiktok.assertNoRealConnection).toBe(assertNoRealTikTokConnection);
    expect(MOCK_GUARDS.instagram.assertNoRealConnection).toBe(assertNoRealInstagramConnection);
  });

  it("names the env var the runtime reports in each entry", () => {
    expect(MOCK_GUARDS.tiktok.mockEnvVar).toBe("TIKTOK_MOCK");
    expect(MOCK_GUARDS.instagram.mockEnvVar).toBe("INSTAGRAM_MOCK");
  });
});

for (const testCase of cases) {
  describe(`mock mode refuses to start over a real ${testCase.provider} connection`, () => {
    it("rejects when a stored connection is not mock-tagged", async () => {
      await expect(
        testCase.guard(connections({ [testCase.provider]: [testCase.realUserId] })),
      ).rejects.toThrow(testCase.envVar);
    });

    it("names both ways out", async () => {
      const error = await testCase
        .guard(connections({ [testCase.provider]: [testCase.realUserId] }))
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(Error);
      const message = (error as Error).message;
      expect(message).toMatch(/[Dd]isconnect/);
      expect(message).toContain(`unset ${testCase.envVar}`);
    });

    it("keeps the stored account identifier out of the error", async () => {
      const error = await testCase
        .guard(connections({ [testCase.provider]: [testCase.realUserId] }))
        .catch((caught: unknown) => caught);

      expect((error as Error).message).not.toContain(testCase.realUserId);
    });

    it("rejects when a real connection sits alongside a mock one", async () => {
      await expect(
        testCase.guard(
          connections({ [testCase.provider]: [testCase.mockUserId, testCase.realUserId] }),
        ),
      ).rejects.toThrow(testCase.envVar);
    });

    it("allows a database holding only mock-tagged connections", async () => {
      await expect(
        testCase.guard(connections({ [testCase.provider]: [testCase.mockUserId] })),
      ).resolves.toBeUndefined();
    });

    it("allows a database with no connection for the provider at all", async () => {
      await expect(testCase.guard(connections({}))).resolves.toBeUndefined();
    });

    it("ignores connections belonging to other providers", async () => {
      const stored = connections({
        youtube: ["UC-real-channel"],
        [testCase.otherProvider]: [testCase.realUserId],
      });

      await expect(testCase.guard(stored)).resolves.toBeUndefined();
      expect(stored.listProviderUserIds).toHaveBeenCalledWith(testCase.provider);
    });
  });
}
