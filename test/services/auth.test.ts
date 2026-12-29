import { describe, expect, it } from "vitest";

import { AuthError, AuthService, type AuthStore } from "../../src/services/auth.js";

const bootstrapSecret = "bootstrap-secret-for-tests-32-characters";

class RacingAuthStore implements AuthStore {
  readonly users: Array<{ id: string; username: string; passwordHash: string }> = [];

  async countUsers(): Promise<number> {
    return 0;
  }

  async createInitialUser(input: { username: string; passwordHash: string }) {
    await Promise.resolve();
    if (this.users.length > 0) return null;
    const user = { id: "user-1", ...input };
    this.users.push(user);
    return user;
  }

  async createUser(input: { username: string; passwordHash: string }) {
    const user = { id: `user-${this.users.length + 1}`, ...input };
    this.users.push(user);
    return user;
  }

  async findUserByUsername() { return null; }
  async createSession() {}
  async findSessionByDigest() { return null; }
  async deleteSession() {}
}

describe("initial authentication setup", () => {
  it("allows only one administrator when setup requests race", async () => {
    const store = new RacingAuthStore();
    const auth = new AuthService(store, { bootstrapSecret });

    const results = await Promise.allSettled([
      auth.setup({ username: "first", password: "long-enough-password", bootstrapSecret }),
      auth.setup({ username: "second", password: "long-enough-password", bootstrapSecret }),
    ]);

    expect(store.users).toHaveLength(1);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected?.status === "rejected" && rejected.reason).toBeInstanceOf(AuthError);
    expect(rejected?.status === "rejected" && rejected.reason.code).toBe("setup_complete");
  });

  it("leaves legacy users untouched when setup is already populated", async () => {
    const store = new RacingAuthStore();
    store.users.push(
      { id: "user-1", username: "first", passwordHash: "hash-1" },
      { id: "user-2", username: "second", passwordHash: "hash-2" },
    );
    const auth = new AuthService(store, { bootstrapSecret });

    await expect(auth.setup({ username: "third", password: "long-enough-password", bootstrapSecret })).rejects.toMatchObject({
      code: "setup_complete",
    });
    expect(store.users.map((user) => user.username)).toEqual(["first", "second"]);
  });
});
