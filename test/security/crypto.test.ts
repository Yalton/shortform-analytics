import { describe, expect, it } from "vitest";

import { decryptSecret, encryptSecret } from "../../src/security/crypto.js";

describe("token encryption", () => {
  it("round-trips an encrypted token and rejects tampering", () => {
    const key = Buffer.alloc(32, 7);
    const encrypted = encryptSecret("refresh-token", key);

    expect(encrypted.startsWith("v1:")).toBe(true);
    expect(decryptSecret(encrypted, key)).toBe("refresh-token");

    const parts = encrypted.split(":");
    const firstCiphertextCharacter = parts[3] === "A" ? "B" : "A";
    const tampered = [
      parts[0],
      parts[1],
      parts[2],
      `${firstCiphertextCharacter}${parts[3]!.slice(1)}`,
    ].join(":");
    expect(() => decryptSecret(tampered, key)).toThrow();
  });

  it("rejects encryption keys that are not exactly 32 bytes", () => {
    expect(() => encryptSecret("token", Buffer.alloc(31))).toThrow(
      "Encryption key must be 32 bytes",
    );
  });
});
