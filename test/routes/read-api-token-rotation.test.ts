import { describe, expect, it } from "vitest";

import { buildApp } from "../../src/app.js";
import type { ReadTokenAuthEvent } from "../../src/routes/auth.js";
import { loadConfig } from "../../src/config.js";
import { AuthService } from "../../src/services/auth.js";

const oldToken = "old-read-token-for-tests-0123456789abcdef";
const newToken = "new-read-token-for-tests-fedcba9876543210";

function appWith(readApiToken: string, readApiTokenNext?: string) {
  const events: ReadTokenAuthEvent[] = [];
  const app = buildApp({
    health: { databaseReady: async () => true },
    auth: {
      service: new AuthService({} as never, { bootstrapSecret: "bootstrap-secret-for-tests-32-characters" }),
      cookieSecure: false,
      readApiToken,
      ...(readApiTokenNext === undefined ? {} : { readApiTokenNext }),
      onReadTokenAuth: (event) => events.push(event),
    },
    analytics: { listAccounts: async () => [] } as never,
  });
  return { app, events };
}

// /api/accounts answers 200 once admitted; /mcp answers 400 without a session.
async function statuses(app: ReturnType<typeof appWith>["app"], token: string) {
  const headers = { authorization: `Bearer ${token}` };
  const api = await app.inject({ method: "GET", url: "/api/accounts?x=1", headers });
  const mcp = await app.inject({ method: "GET", url: "/mcp", headers });
  return [api.statusCode, mcp.statusCode];
}

describe("read API token rotation", () => {
  it("accepts both tokens while the next one is set, logging the slot only", async () => {
    const { app, events } = appWith(oldToken, newToken);
    expect(await statuses(app, oldToken)).toEqual([200, 400]);
    expect(await statuses(app, newToken)).toEqual([200, 400]);
    expect(events.map(({ slot, route }) => [slot, route])).toEqual([
      ["primary", "/api/accounts"],
      ["primary", "/mcp"],
      ["next", "/api/accounts"],
      ["next", "/mcp"],
    ]);
    const logged = JSON.stringify(events);
    expect(logged).not.toContain(oldToken.slice(0, 8));
    expect(logged).not.toContain(newToken.slice(0, 8));
    await app.close();
  });

  it("refuses the old token once the new one is promoted", async () => {
    const { app } = appWith(newToken, "");
    expect(await statuses(app, oldToken)).toEqual([401, 401]);
    expect(await statuses(app, newToken)).toEqual([200, 400]);
    await app.close();
  });

  it.each([undefined, "", newToken])("refuses a wrong token when next is %j", async (next) => {
    const { app, events } = appWith(oldToken, next);
    expect(await statuses(app, `${oldToken}x`)).toEqual([401, 401]);
    expect(events).toEqual([]);
    await app.close();
  });

  it.each([undefined, ""])("keeps single-token behavior when next is %j", async (next) => {
    const { app } = appWith(oldToken, next);
    expect(await statuses(app, oldToken)).toEqual([200, 400]);
    expect(await statuses(app, newToken)).toEqual([401, 401]);
    await app.close();
  });

  it("reads READ_API_TOKEN_NEXT, which is optional but at least 32 bytes when set", () => {
    const base = { TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"), BOOTSTRAP_SECRET: "a".repeat(32) };
    expect(loadConfig(base).readApiTokenNext).toBe("");
    expect(loadConfig({ ...base, READ_API_TOKEN_NEXT: "" }).readApiTokenNext).toBe("");
    expect(loadConfig({ ...base, READ_API_TOKEN_NEXT: newToken }).readApiTokenNext).toBe(newToken);
    expect(() => loadConfig({ ...base, READ_API_TOKEN_NEXT: "short" })).toThrow(
      "READ_API_TOKEN_NEXT must be at least 32 bytes when set",
    );
  });
});
