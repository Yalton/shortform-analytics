import { timingSafeEqual } from "node:crypto";

import { hashPassword, verifyPassword } from "../security/passwords.js";
import {
  createSessionToken,
  digestSessionToken,
} from "../security/sessions.js";

export type AuthUser = {
  id: string;
  username: string;
  passwordHash: string;
};

export type StoredSession = {
  userId: string;
  digest: string;
  expiresAt: Date;
};

export interface AuthStore {
  countUsers(): Promise<number>;
  createInitialUser(input: { username: string; passwordHash: string }): Promise<AuthUser | null>;
  createUser(input: { username: string; passwordHash: string }): Promise<AuthUser>;
  findUserByUsername(username: string): Promise<AuthUser | null>;
  createSession(session: StoredSession): Promise<void>;
  findSessionByDigest(digest: string): Promise<StoredSession | null>;
  deleteSession(digest: string): Promise<void>;
}

export type AuthIdentity = { userId: string };

export class AuthError extends Error {
  readonly code: "setup_complete" | "invalid_bootstrap_secret" | "invalid_credentials" | "invalid_input";

  constructor(
    code: "setup_complete" | "invalid_bootstrap_secret" | "invalid_credentials" | "invalid_input",
    message: string,
  ) {
    super(message);
    this.name = "AuthError";
    this.code = code;
  }
}

export class AuthService {
  private readonly sessionTtlMs: number;
  private readonly now: () => Date;
  private readonly bootstrapSecret: Buffer;

  constructor(
    private readonly store: AuthStore,
    options: { bootstrapSecret: string; sessionTtlMs?: number; now?: () => Date },
  ) {
    this.sessionTtlMs = options.sessionTtlMs ?? 8 * 60 * 60 * 1000;
    this.now = options.now ?? (() => new Date());
    this.bootstrapSecret = Buffer.from(options.bootstrapSecret, "utf8");
  }

  async setup(input: { username: string; password: string; bootstrapSecret: string }): Promise<void> {
    if (!secretsMatch(input.bootstrapSecret, this.bootstrapSecret)) {
      throw new AuthError("invalid_bootstrap_secret", "Bootstrap secret is invalid");
    }
    const username = input.username.trim();
    if (!username || input.password.length < 12) {
      throw new AuthError(
        "invalid_input",
        "Username and a password of at least 12 characters are required",
      );
    }
    const user = await this.store.createInitialUser({
      username,
      passwordHash: await hashPassword(input.password),
    });
    if (!user) {
      throw new AuthError("setup_complete", "Initial setup has already been completed");
    }
  }

  async login(input: {
    username: string;
    password: string;
  }): Promise<{ sessionToken: string; identity: AuthIdentity }> {
    const user = await this.store.findUserByUsername(input.username.trim());
    if (!user || !(await verifyPassword(input.password, user.passwordHash))) {
      throw new AuthError("invalid_credentials", "Invalid username or password");
    }

    const session = createSessionToken();
    await this.store.createSession({
      userId: user.id,
      digest: session.digest,
      expiresAt: new Date(this.now().getTime() + this.sessionTtlMs),
    });
    return { sessionToken: session.token, identity: { userId: user.id } };
  }

  async authenticate(token: string | undefined): Promise<AuthIdentity | null> {
    if (!token) return null;
    const session = await this.store.findSessionByDigest(digestSessionToken(token));
    if (!session || session.expiresAt.getTime() <= this.now().getTime()) {
      return null;
    }
    return { userId: session.userId };
  }

  async logout(token: string | undefined): Promise<void> {
    if (token) await this.store.deleteSession(digestSessionToken(token));
  }

  async isSetupComplete(): Promise<boolean> {
    return (await this.store.countUsers()) > 0;
  }
}

function secretsMatch(candidate: string, expected: Buffer): boolean {
  const candidateBuffer = Buffer.from(candidate, "utf8");
  return candidateBuffer.length === expected.length && timingSafeEqual(candidateBuffer, expected);
}
