import { describe, expect, it } from "vitest";

import {
  consumeOAuthState,
  InMemoryOAuthStateStore,
} from "../../src/security/oauth-state.js";

describe("OAuth state", () => {
  it("allows a state to be consumed once", async () => {
    const store = new InMemoryOAuthStateStore();
    await store.save({
      state: "state",
      codeVerifier: "verifier",
      provider: "youtube",
      expiresAt: new Date(Date.now() + 60_000),
    });

    await expect(consumeOAuthState(store, "state")).resolves.toEqual({
      codeVerifier: "verifier",
      provider: "youtube",
    });
    await expect(consumeOAuthState(store, "state")).rejects.toThrow(
      "OAuth state is invalid or expired",
    );
  });

  it("rejects expired state without revealing stored values", async () => {
    const store = new InMemoryOAuthStateStore();
    await store.save({
      state: "expired-state",
      codeVerifier: "secret-verifier",
      provider: "youtube",
      expiresAt: new Date(Date.now() - 1),
    });

    await expect(consumeOAuthState(store, "expired-state")).rejects.toThrow(
      "OAuth state is invalid or expired",
    );
  });
});
