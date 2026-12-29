// Runs against the live analytics service (ANALYTICS_URL, token file). Skipped when it is not reachable.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { existsSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { configFromEnv } from "../src/api.js";

const config = configFromEnv();
const reachable = await fetch(config.baseUrl + "/health").then((r) => r.ok, () => false);
const live = reachable && existsSync(config.tokenFile);

describe.skipIf(!live)("shorts-analytics MCP server (live API)", () => {
  let client: Client;
  beforeAll(async () => {
    client = new Client({ name: "test", version: "0" });
    await client.connect(
      new StdioClientTransport({ command: "node", args: ["dist/src/server.js"], env: process.env as Record<string, string> }),
    );
  });
  afterAll(async () => client?.close());

  const call = async (name: string, args: Record<string, unknown>) => {
    const r: any = await client.callTool({ name, arguments: args });
    const raw: string = r.content[0].text;
    return { isError: r.isError, data: r.isError ? raw : JSON.parse(raw) };
  };

  it("exposes the four tools", async () => {
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(["account_analytics", "get_content", "list_comments", "list_content"]);
  });

  it("list_content finds a Short by title and by video id", async () => {
    const byTitle = await call("list_content", { title: "shower stinky" });
    expect(byTitle.data.count).toBeGreaterThan(0);
    const item = byTitle.data.items[0];
    expect(typeof item.views).toBe("number");
    const byId = await call("list_content", { video_id: item.videoId });
    expect(byId.data.items.map((i: any) => i.id)).toContain(item.id);
  });

  it("get_content returns snapshot history", async () => {
    const { data: list } = await call("list_content", { limit: 1 });
    const { data } = await call("get_content", { id: list.items[0].id });
    expect(data.snapshots.length).toBeGreaterThan(0);
  });

  it("account_analytics lists accounts then returns one", async () => {
    const { data: accounts } = await call("account_analytics", {});
    const { data } = await call("account_analytics", { account_id: accounts.items[0].id });
    expect(data.account.id).toBe(accounts.items[0].id);
  });

  it("reports API errors as tool errors", async () => {
    const r = await call("get_content", { id: "00000000-0000-4000-8000-000000000000" });
    expect(r.isError).toBe(true);
  });
});
