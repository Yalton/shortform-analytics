import { describe, expect, it } from "vitest";

import { buildApp } from "../../src/app.js";
import { AuthService, type AuthStore } from "../../src/services/auth.js";

type User = { id: string; username: string; passwordHash: string };
type Session = { userId: string; digest: string; expiresAt: Date };
const bootstrapSecret = "bootstrap-secret-for-tests-32-characters";

class MemoryAuthStore implements AuthStore {
  readonly users: User[] = [];
  readonly sessions: Session[] = [];

  async countUsers(): Promise<number> {
    return this.users.length;
  }

  async createInitialUser(input: Omit<User, "id">): Promise<User | null> {
    if (this.users.length > 0) return null;
    return this.createUser(input);
  }

  async createUser(input: Omit<User, "id">): Promise<User> {
    const user = { id: `user-${this.users.length + 1}`, ...input };
    this.users.push(user);
    return user;
  }

  async findUserByUsername(username: string): Promise<User | null> {
    return this.users.find((user) => user.username === username) ?? null;
  }

  async createSession(session: Session): Promise<void> {
    this.sessions.push(session);
  }

  async findSessionByDigest(digest: string): Promise<Session | null> {
    return this.sessions.find((session) => session.digest === digest) ?? null;
  }

  async deleteSession(digest: string): Promise<void> {
    const index = this.sessions.findIndex((session) => session.digest === digest);
    if (index >= 0) this.sessions.splice(index, 1);
  }
}

function createApp(store = new MemoryAuthStore()) {
  const auth = new AuthService(store, { sessionTtlMs: 60_000, bootstrapSecret });
  return buildApp({
    health: { databaseReady: async () => true },
    auth: { service: auth, cookieSecure: false },
  });
}

describe("local authentication routes", () => {
  it("creates the only administrator and blocks public registration", async () => {
    const app = createApp();
    const first = await app.inject({
      method: "POST",
      url: "/api/setup",
      payload: { username: "admin", password: "long-enough-password", bootstrapSecret },
    });
    const second = await app.inject({
      method: "POST",
      url: "/api/setup",
      payload: { username: "other", password: "long-enough-password", bootstrapSecret },
    });

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(409);
    await app.close();
  });

  it("sets an HttpOnly session cookie on successful login", async () => {
    const app = createApp();
    await app.inject({
      method: "POST",
      url: "/api/setup",
      payload: { username: "admin", password: "long-enough-password", bootstrapSecret },
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "admin", password: "long-enough-password" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["set-cookie"]).toContain("HttpOnly");
    expect(response.headers["set-cookie"]).toContain("SameSite=Lax");
    await app.close();
  });

  it("rejects setup without the bootstrap secret", async () => {
    const app = createApp();
    const response = await app.inject({
      method: "POST",
      url: "/api/setup",
      payload: { username: "admin", password: "long-enough-password" },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "invalid_bootstrap_secret" });
    await app.close();
  });
});
