import { describe, expect, it } from "vitest";

import {
  createSessionToken,
  digestSessionToken,
} from "../../src/security/sessions.js";

describe("session tokens", () => {
  it("stores only a digest for a session token", () => {
    const session = createSessionToken();

    expect(session.token).not.toBe(session.digest);
    expect(session.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(digestSessionToken(session.token)).toBe(session.digest);
  });
});
