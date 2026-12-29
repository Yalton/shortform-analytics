import { describe, expect, it } from "vitest";

import { createProviderRegistry, isProviderName } from "../../src/providers/registry.js";
import { PROVIDER_NAMES } from "../../src/providers/types.js";
import type { ProviderAdapter } from "../../src/providers/types.js";
import type { ProviderEntry } from "../../src/providers/registry.js";

function fakeAdapter(provider: "youtube" | "tiktok"): ProviderAdapter {
  return {
    provider,
    describeCapabilities: () => ({ contentTypes: [], metrics: {} }),
    listAccounts: async () => [],
    syncAccount: async () => {
      throw new Error("not used in this test");
    },
  } as unknown as ProviderAdapter;
}

const fakeOAuth = {
  start: async () => "https://example.test/authorize",
  complete: async () => undefined,
  refreshAccessToken: async () => ({ accessToken: "token", tokenExpiresAt: null }),
};

const youtubeEntry = {
  name: "youtube" as const,
  displayName: "YouTube",
  adapter: fakeAdapter("youtube"),
  oauth: fakeOAuth,
};

const tiktokEntry = {
  name: "tiktok" as const,
  displayName: "TikTok",
  adapter: fakeAdapter("tiktok"),
  oauth: fakeOAuth,
};

describe("provider registry", () => {
  it("finds a registered provider by name", () => {
    const registry = createProviderRegistry([youtubeEntry]);

    expect(registry.get("youtube")?.displayName).toBe("YouTube");
  });

  it("returns undefined for a provider that was never registered", () => {
    const registry = createProviderRegistry([youtubeEntry]);

    expect(registry.get("tiktok")).toBeUndefined();
  });

  it("returns undefined for a name that is not a provider at all", () => {
    const registry = createProviderRegistry([youtubeEntry]);

    expect(registry.get("myspace")).toBeUndefined();
  });

  it("lists entries in the order they were registered", () => {
    const registry = createProviderRegistry([youtubeEntry, tiktokEntry]);

    expect(registry.list().map((entry) => entry.name)).toEqual(["youtube", "tiktok"]);
  });

  it("builds an adapter map keyed by provider name", () => {
    const registry = createProviderRegistry([youtubeEntry, tiktokEntry]);
    const adapters = registry.adapters();

    expect(adapters.youtube).toBe(youtubeEntry.adapter);
    expect(adapters.tiktok).toBe(tiktokEntry.adapter);
  });

  it("omits an unregistered provider from the adapter map rather than storing undefined", () => {
    const registry = createProviderRegistry([youtubeEntry]);
    const adapters = registry.adapters();

    expect("tiktok" in adapters).toBe(false);
  });

  it("supports an empty registry, which is what an unconfigured deployment has", () => {
    const registry = createProviderRegistry([]);

    expect(registry.list()).toEqual([]);
    expect(registry.get("youtube")).toBeUndefined();
    expect(registry.adapters()).toEqual({});
  });

  it("recognises both provider names and rejects anything else", () => {
    expect(isProviderName("youtube")).toBe(true);
    expect(isProviderName("tiktok")).toBe(true);
    expect(isProviderName("myspace")).toBe(false);
    expect(isProviderName("")).toBe(false);
  });

  it("throws when two entries share the same provider name, naming the duplicate", () => {
    const secondYoutubeEntry = {
      name: "youtube" as const,
      displayName: "YouTube (duplicate)",
      adapter: fakeAdapter("youtube"),
      oauth: fakeOAuth,
    };

    expect(() => createProviderRegistry([youtubeEntry, secondYoutubeEntry])).toThrow(
      /youtube/,
    );
  });

  it("is unaffected by later mutation of the array passed to the constructor", () => {
    const entries: ProviderEntry[] = [youtubeEntry];
    const registry = createProviderRegistry(entries);

    entries.push(tiktokEntry);

    expect(registry.list().map((entry) => entry.name)).toEqual(["youtube"]);
    expect("tiktok" in registry.adapters()).toBe(false);
    expect(registry.get("tiktok")).toBeUndefined();
  });
});

describe("provider name list", () => {
  it("accepts every name in the canonical list", () => {
    for (const name of PROVIDER_NAMES) {
      expect(isProviderName(name)).toBe(true);
    }
  });

  it("rejects a name that is not registered", () => {
    expect(isProviderName("snapchat")).toBe(false);
  });
});
