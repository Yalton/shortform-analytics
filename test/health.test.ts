import { describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

describe("health routes", () => {
  it("returns process health without checking the database", async () => {
    const app = buildApp({ health: { databaseReady: async () => false } });
    const response = await app.inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
    await app.close();
  });

  it("returns 503 when the database is not ready", async () => {
    const app = buildApp({ health: { databaseReady: async () => false } });
    const response = await app.inject({ method: "GET", url: "/ready" });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: "not_ready" });
    await app.close();
  });

  it("requires a 32-byte token encryption key", () => {
    expect(() => loadConfig({ TOKEN_ENCRYPTION_KEY: "short" })).toThrow(
      "TOKEN_ENCRYPTION_KEY must decode to 32 bytes",
    );
  });

  it("requires a long bootstrap secret", () => {
    const tokenEncryptionKey = Buffer.alloc(32, 1).toString("base64");
    expect(() => loadConfig({ TOKEN_ENCRYPTION_KEY: tokenEncryptionKey, BOOTSTRAP_SECRET: "short" })).toThrow(
      "BOOTSTRAP_SECRET must be at least 32 bytes",
    );
  });

  it("only enables tiktokMock on the exact string \"true\"", () => {
    const tokenEncryptionKey = Buffer.alloc(32, 1).toString("base64");
    const bootstrapSecret = "a".repeat(32);
    const base = { TOKEN_ENCRYPTION_KEY: tokenEncryptionKey, BOOTSTRAP_SECRET: bootstrapSecret };

    expect(loadConfig(base).tiktokMock).toBe(false);
    expect(loadConfig({ ...base, TIKTOK_MOCK: "true" }).tiktokMock).toBe(true);
    expect(loadConfig({ ...base, TIKTOK_MOCK: "TRUE" }).tiktokMock).toBe(false);
    expect(loadConfig({ ...base, TIKTOK_MOCK: "1" }).tiktokMock).toBe(false);
  });
  it("reads an optional YOUTUBE_API_KEY and trims it; blank means the API-key path is off", () => {
    const base = { TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"), BOOTSTRAP_SECRET: "a".repeat(32) };

    expect(loadConfig(base).youtubeApiKey).toBe("");
    expect(loadConfig({ ...base, YOUTUBE_API_KEY: "  " }).youtubeApiKey).toBe("");
    expect(loadConfig({ ...base, YOUTUBE_API_KEY: " test-key \n" }).youtubeApiKey).toBe("test-key");
  });
});
