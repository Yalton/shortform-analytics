import { describe, expect, it } from "vitest";

import { hashPassword, verifyPassword } from "../../src/security/passwords.js";

describe("password hashing", () => {
  it("does not accept a different password", async () => {
    const encoded = await hashPassword("correct horse battery staple");

    await expect(verifyPassword("wrong", encoded)).resolves.toBe(false);
    await expect(
      verifyPassword("correct horse battery staple", encoded),
    ).resolves.toBe(true);
  });

  it("uses a different salt for each password hash", async () => {
    const first = await hashPassword("same password");
    const second = await hashPassword("same password");

    expect(first).not.toBe(second);
  });
});
