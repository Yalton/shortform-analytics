import { describe, expect, it } from "vitest";

import { providerApiVersion } from "../../src/providers/api-versions.js";
import { PROVIDER_NAMES } from "../../src/providers/types.js";

describe("provider API versions", () => {
  it("names the API version each provider is read through", () => {
    expect(providerApiVersion("youtube")).toBe("youtube-data-api-v3");
    expect(providerApiVersion("tiktok")).toBe("tiktok-open-api-v2");
  });

  it("covers every registered provider with a distinct, non-empty value", () => {
    const seen = new Set<string>();
    for (const name of PROVIDER_NAMES) {
      const version = providerApiVersion(name);
      expect(version.length).toBeGreaterThan(0);
      expect(seen.has(version)).toBe(false);
      seen.add(version);
    }
    expect(seen.size).toBe(PROVIDER_NAMES.length);
  });
});
