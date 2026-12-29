import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const contentId = "123e4567-e89b-12d3-a456-426614174001";
const accountId = "123e4567-e89b-12d3-a456-426614174000";
const token = "test-read-api-token";
let api: Server;
let client: Client;
let tokenDirectory: string;

describe("get_content", () => {
  beforeAll(async () => {
    tokenDirectory = await mkdtemp(join(tmpdir(), "shortform-analytics-mcp-"));
    const tokenFile = join(tokenDirectory, "token");
    await writeFile(tokenFile, token);

    api = createServer((request, response) => {
      if (request.headers.authorization === `Bearer ${token}` && request.url === "/api/accounts") {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ items: [{ id: accountId, provider: "youtube", displayName: "Studio Channel", status: "healthy", lastSuccessfulSync: null, latestSyncStatus: null, testData: false }] }));
        return;
      }
      if (request.headers.authorization !== `Bearer ${token}` || request.url !== `/api/content/${contentId}`) {
        response.writeHead(404).end();
        return;
      }
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        id: contentId,
        accountId,
        title: "Snapshot ordering test",
        provider: "youtube",
        permalink: "https://youtube.com/watch?v=detail",
        durationSeconds: 20,
        snapshots: [
          {
            capturedAt: "2026-08-29T00:00:00.000Z",
            metrics: { views: 200, engagedViews: 150, likes: 20, comments: 5 },
            derived: { percentileRank: 0.9 },
          },
          {
            capturedAt: "2026-08-28T00:00:00.000Z",
            metrics: { views: 100, engagedViews: 10, likes: 1, comments: 0 },
            derived: { percentileRank: 0.1 },
          },
        ],
      }));
    });
    await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
    const address = api.address();
    if (!address || typeof address === "string") throw new Error("test API did not bind a TCP port");

    client = new Client({ name: "test", version: "0" });
    await client.connect(new StdioClientTransport({
      command: "node",
      args: ["dist/src/server.js"],
      env: {
        ...process.env,
        ANALYTICS_URL: `http://127.0.0.1:${address.port}`,
        ANALYTICS_TOKEN_FILE: tokenFile,
      },
    }));
  });

  afterAll(async () => {
    await client?.close();
    await new Promise<void>((resolve, reject) => api?.close((error) => error ? reject(error) : resolve()));
    await rm(tokenDirectory, { recursive: true, force: true });
  });

  it("summarizes the newest snapshot while retaining the full history", async () => {
    const result: any = await client.callTool({ name: "get_content", arguments: { id: contentId } });
    const data = JSON.parse(result.content[0].text);

    expect(data).toMatchObject({
      views: 200,
      likes: 20,
      comments: 5,
      stayShare: 0.75,
      percentile: 0.9,
      accountId,
    });
    // An account that never synced is stale: no last good sync to vouch for the numbers.
    expect(data.accounts).toEqual([expect.objectContaining({ id: accountId, stale: true, staleReason: "never synced" })]);
    expect(data.snapshots.map((snapshot: { capturedAt: string }) => snapshot.capturedAt)).toEqual([
      "2026-08-29T00:00:00.000Z",
      "2026-08-28T00:00:00.000Z",
    ]);
  });
});
