import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const accountId = "123e4567-e89b-12d3-a456-426614174000";
const token = "test-read-api-token";
let api: Server;
let client: Client;
let tokenDirectory: string;

describe("MCP tool schemas and freshness descriptions", () => {
  beforeAll(async () => {
    tokenDirectory = await mkdtemp(join(tmpdir(), "shortform-analytics-mcp-"));
    const tokenFile = join(tokenDirectory, "token");
    await writeFile(tokenFile, token);

    api = createServer((request, response) => {
      if (request.headers.authorization !== `Bearer ${token}`) {
        response.writeHead(401).end();
        return;
      }
      response.setHeader("content-type", "application/json");
      if (request.url === "/api/accounts") {
        response.end(JSON.stringify({
          items: [{
            id: accountId,
            provider: "youtube",
            displayName: "Studio Channel",
            status: "healthy",
            lastSuccessfulSync: null,
            latestSyncStatus: null,
            testData: false,
          }],
        }));
        return;
      }
      if (request.url === "/api/overview") {
        response.end(JSON.stringify({ summary: { accountCount: 1 } }));
        return;
      }
      if (request.url === `/api/accounts/${accountId}/analytics`) {
        response.end(JSON.stringify({ account: { id: accountId, provider: "youtube" } }));
        return;
      }
      response.writeHead(404).end();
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

  it("exposes expected parameter names and accurate freshness placement in tool descriptions", async () => {
    const { tools } = await client.listTools();
    const byName = new Map(tools.map((tool) => [tool.name, tool]));

    expect(Object.keys(byName.get("list_content")?.inputSchema.properties ?? {}).sort()).toEqual([
      "account_id",
      "content_type",
      "limit",
      "platform",
      "title",
      "video_id",
    ]);
    expect(Object.keys(byName.get("get_content")?.inputSchema.properties ?? {}).sort()).toEqual([
      "id",
      "platform",
    ]);
    expect(Object.keys(byName.get("list_comments")?.inputSchema.properties ?? {}).sort()).toEqual([
      "account_id",
      "limit",
      "since_days",
    ]);
    expect(Object.keys(byName.get("account_analytics")?.inputSchema.properties ?? {}).sort()).toEqual([
      "account_id",
      "from",
      "platform",
      "to",
    ]);

    for (const tool of tools) {
      expect(tool.description).not.toMatch(/Every answer carries an accounts list/i);
      expect(tool.description).toMatch(/accounts/);
      expect(tool.description).toMatch(/account_analytics omits account_id.*items/);
    }
  });

  it("returns freshness fields on items when account_analytics omits account_id and in accounts when specified", async () => {
    const listedResult: any = await client.callTool({ name: "account_analytics", arguments: {} });
    const listed = JSON.parse(listedResult.content[0].text);
    expect(listed.accounts).toBeUndefined();
    expect(listed.items).toEqual([expect.objectContaining({
      id: accountId,
      stale: true,
      staleReason: "never synced",
      testData: false,
    })]);

    const detailResult: any = await client.callTool({ name: "account_analytics", arguments: { account_id: accountId } });
    const detail = JSON.parse(detailResult.content[0].text);
    expect(detail.accounts).toEqual([expect.objectContaining({
      id: accountId,
      stale: true,
      staleReason: "never synced",
      testData: false,
    })]);
  });
});
