import { createHash, randomBytes } from "node:crypto";

export type SessionToken = {
  token: string;
  digest: string;
};

export function digestSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createSessionToken(): SessionToken {
  const token = randomBytes(32).toString("base64url");
  return { token, digest: digestSessionToken(token) };
}
