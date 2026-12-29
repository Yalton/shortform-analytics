import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const token = "test-read-api-token";
let api: Server;
let client: Client;
let tokenDirectory: string;
const requests: URL[] = [];
const accountId = "123e4567-e89b-12d3-a456-426614174000";
const account = {
  id: accountId,
  provider: "youtube",
  displayName: "Studio Channel",
  status: "healthy",
  lastSuccessfulSync: "2026-12-07T16:30:25.947Z",
  lastAttemptedSync: "2026-12-28T17:45:19.033Z",
  latestSyncStatus: "failed",
  testData: false,
};

describe("list_comments", () => {
  beforeAll(async () => {
    tokenDirectory = await mkdtemp(join(tmpdir(), "shortform-analytics-mcp-"));
    const tokenFile = join(tokenDirectory, "token");
    await writeFile(tokenFile, token);

    api = createServer((request, response) => {
      if (request.headers.authorization === `Bearer ${token}` && request.url === "/api/accounts") {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ items: [account] }));
        return;
      }
      if (request.headers.authorization !== `Bearer ${token}` || !request.url?.startsWith("/api/comments?")) {
        response.writeHead(404).end();
        return;
      }
      const url = new URL(request.url, "http://localhost");
      requests.push(url);
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        comments: [
          {
            id: "123e4567-e89b-12d3-a456-426614174abc",
            account_id: accountId,
            video_id: "video-1",
            video_title: "A Short",
            channel: "Studio Channel",
            text: `comment for limit=${url.searchParams.get("limit")} since=${url.searchParams.get("since_days")}`,
            author: "A Viewer",
            published_at: "2026-12-11T00:00:00.000Z",
            like_count: 4,
            url: "https://www.youtube.com/watch?v=video-1",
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

  it("forwards limit and since_days and returns structured plus text content", async () => {
    const result: any = await client.callTool({ name: "list_comments", arguments: { limit: 10, since_days: 30 } });

    expect(requests.at(-1)?.searchParams.get("limit")).toBe("10");
    expect(requests.at(-1)?.searchParams.get("since_days")).toBe("30");

    const expected = {
      comments: [
        {
          id: "123e4567-e89b-12d3-a456-426614174abc",
          account_id: accountId,
          video_id: "video-1",
          video_title: "A Short",
          channel: "Studio Channel",
          text: "comment for limit=10 since=30",
          author: "A Viewer",
          published_at: "2026-12-11T00:00:00.000Z",
          like_count: 4,
          url: "https://www.youtube.com/watch?v=video-1",
        },
      ],
      accounts: [expect.objectContaining({ id: accountId, lastSuccessfulSync: "2026-12-07T16:30:25.947Z", stale: true, testData: false })],
    };
    // The Hermes job reads exactly these names from the text payload...
    expect(JSON.parse(result.content[0].text)).toEqual(expected);
    // ...and the same shape arrives as structuredContent.
    expect(result.structuredContent).toEqual(expected);
  });

  it("defaults to limit 200 and since_days 7", async () => {
    const result: any = await client.callTool({ name: "list_comments", arguments: {} });

    expect(requests.at(-1)?.searchParams.get("limit")).toBe("200");
    expect(requests.at(-1)?.searchParams.get("since_days")).toBe("7");
    expect(result.structuredContent.comments[0].text).toBe("comment for limit=200 since=7");
    expect(requests.at(-1)?.searchParams.has("account_id")).toBe(false);
  });

  it("forwards account_id to the read API", async () => {
    await client.callTool({ name: "list_comments", arguments: { account_id: accountId } });

    expect(requests.at(-1)?.searchParams.get("account_id")).toBe(accountId);
  });
});