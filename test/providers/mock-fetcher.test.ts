import { describe, expect, it } from "vitest";

import { createMockFetcher } from "../../src/providers/mock/fetcher.js";
import type { ProviderMockDefinition } from "../../src/providers/mock/types.js";

const definition: ProviderMockDefinition = {
  routes: {
    "https://example.test/v2/thing/": (request) => ({
      seen: request.searchParams.get("fields"),
      method: request.method,
      body: request.body,
    }),
  },
};

describe("mock fetcher", () => {
  it("answers a matched route with a JSON response", async () => {
    const fetcher = createMockFetcher(definition);

    const response = await fetcher("https://example.test/v2/thing/?fields=a,b", {
      method: "POST",
      body: JSON.stringify({ max_count: 20 }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    const parsed = (await response.json()) as Record<string, unknown>;
    expect(parsed.seen).toBe("a,b");
    expect(parsed.method).toBe("POST");
    expect(parsed.body).toBe('{"max_count":20}');
  });

  it("matches on origin and path only, ignoring the query string", async () => {
    const fetcher = createMockFetcher(definition);

    const response = await fetcher("https://example.test/v2/thing/?anything=else", {
      method: "POST",
    });

    expect(response.status).toBe(200);
  });

  it("returns 404 for an unmatched route rather than throwing", async () => {
    const fetcher = createMockFetcher(definition);

    const response = await fetcher("https://example.test/v2/nope/", { method: "POST" });

    expect(response.status).toBe(404);
  });

  it("accepts a URL object as well as a string", async () => {
    const fetcher = createMockFetcher(definition);

    const response = await fetcher(new URL("https://example.test/v2/thing/"), {
      method: "POST",
    });

    expect(response.status).toBe(200);
  });

  it("passes an empty body string when the request has none", async () => {
    const fetcher = createMockFetcher(definition);

    const response = await fetcher("https://example.test/v2/thing/", { method: "POST" });
    const parsed = (await response.json()) as Record<string, unknown>;

    expect(parsed.body).toBe("");
  });

  it("gives the handler the injected clock, so drift is testable", async () => {
    const seen: Date[] = [];
    const fetcher = createMockFetcher(
      { routes: { "https://example.test/v2/thing/": (_request, now) => { seen.push(now); return {}; } } },
      () => new Date("2026-08-29T12:00:00.000Z"),
    );

    await fetcher("https://example.test/v2/thing/", { method: "POST" });

    expect(seen[0]?.toISOString()).toBe("2026-08-29T12:00:00.000Z");
  });
});
