import { describe, expect, it, vi } from "vitest";

import { ProviderError } from "../../src/domain/errors.js";
import { InstagramApiClient } from "../../src/providers/instagram/api.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("Instagram API client", () => {
  it("sends the access token and requests only supported media fields", async () => {
    const seen: URL[] = [];
    const client = new InstagramApiClient(async (input) => {
      const url = new URL(input.toString());
      seen.push(url);
      return jsonResponse({ data: [] });
    });

    await client.fetchMedia("token-1", "ig-user-1");

    const url = seen[0];
    expect((url?.origin ?? "") + (url?.pathname ?? "")).toBe("https://graph.instagram.com/ig-user-1/media");
    expect(url?.searchParams.get("access_token")).toBe("token-1");
    const fields = url?.searchParams.get("fields") ?? "";
    expect(fields).toContain("media_product_type");
    expect(fields).not.toContain("duration");
  });

  it("paginates until paging.next is absent, not by counting items", async () => {
    let call = 0;
    const client = new InstagramApiClient(async () => {
      call += 1;
      if (call === 1) {
        return jsonResponse({
          data: [{ id: "m1" }, { id: "m2" }],
          paging: { cursors: { after: "CUR1" }, next: "https://graph.instagram.com/next" },
        });
      }
      return jsonResponse({ data: [{ id: "m3" }], paging: { cursors: { after: "CUR2" } } });
    });

    const page = await client.fetchMedia("token-1", "ig-user-1");

    expect(page.items.map((item) => item.id)).toEqual(["m1", "m2", "m3"]);
    expect(page.pagesProcessed).toBe(2);
  });

  it("forwards the after cursor from the previous page", async () => {
    const cursors: Array<string | null> = [];
    let call = 0;
    const client = new InstagramApiClient(async (input) => {
      cursors.push(new URL(input.toString()).searchParams.get("after"));
      call += 1;
      if (call === 1) {
        return jsonResponse({
          data: [{ id: "m1" }],
          paging: { cursors: { after: "CUR1" }, next: "https://graph.instagram.com/next" },
        });
      }
      return jsonResponse({ data: [], paging: {} });
    });

    await client.fetchMedia("token-1", "ig-user-1");

    expect(cursors).toEqual([null, "CUR1"]);
  });

  it("treats a 2xx response carrying an error envelope as a failure", async () => {
    const client = new InstagramApiClient(async () =>
      jsonResponse({ error: { message: "bad", type: "OAuthException", code: 100 } }),
    );

    await expect(client.fetchUser("token-1")).rejects.toBeInstanceOf(ProviderError);
  });

  it("classifies an expired token by code and subcode, not message text", async () => {
    const client = new InstagramApiClient(async () =>
      jsonResponse(
        { error: { message: "anything at all", type: "OAuthException", code: 190, error_subcode: 460 } },
        400,
      ),
    );

    await expect(client.fetchUser("token-1")).rejects.toMatchObject({
      category: "authentication",
    });
  });

  it("never puts the access token in an error message", async () => {
    const client = new InstagramApiClient(async () =>
      jsonResponse({ error: { message: "bad", type: "OAuthException", code: 100 } }, 400),
    );

    await expect(client.fetchUser("super-secret-token")).rejects.toSatisfy(
      (error: Error) => !error.message.includes("super-secret-token"),
    );
  });

  it("requests insights as a comma-separated metric list and returns name to value", async () => {
    const seen: URL[] = [];
    const client = new InstagramApiClient(async (input) => {
      seen.push(new URL(input.toString()));
      return jsonResponse({
        data: [
          { name: "views", values: [{ value: 1200 }] },
          { name: "saved", values: [{ value: 34 }] },
        ],
      });
    });

    const insights = await client.fetchInsights("token-1", "media-1");

    expect(seen[0]?.pathname).toBe("/media-1/insights");
    expect(seen[0]?.searchParams.get("metric")).toContain(",");
    expect(insights.views).toBe(1200);
    expect(insights.saved).toBe(34);
  });

  it("does not request the deprecated plays or impressions metrics", async () => {
    const seen: URL[] = [];
    const client = new InstagramApiClient(async (input) => {
      seen.push(new URL(input.toString()));
      return jsonResponse({ data: [] });
    });

    await client.fetchInsights("token-1", "media-1");

    const metrics = seen[0]?.searchParams.get("metric") ?? "";
    expect(metrics.split(",")).not.toContain("plays");
    expect(metrics.split(",")).not.toContain("impressions");
  });

  it("stops rather than looping forever when paging.next is present without an after cursor", async () => {
    let calls = 0;
    const client = new InstagramApiClient(async () => {
      calls += 1;
      return jsonResponse({
        data: [{ id: `m${calls}` }],
        paging: { next: "https://graph.instagram.com/next" },
      });
    });

    const page = await client.fetchMedia("token-1", "ig-user-1");

    expect(calls).toBe(1);
    expect(page.items).toHaveLength(1);
  });

  it("retries a transient failure whose body carries an error envelope, then succeeds", async () => {
    let calls = 0;
    const client = new InstagramApiClient(
      async () => {
        calls += 1;
        if (calls === 1) {
          return jsonResponse(
            { error: { message: "temporarily unavailable", type: "OAuthException", code: 2, is_transient: true } },
            503,
          );
        }
        return jsonResponse({ id: "ig-user-1", username: "creator" });
      },
      { sleep: async () => undefined },
    );

    const user = await client.fetchUser("token-1");

    expect(calls).toBe(2);
    expect(user?.id).toBe("ig-user-1");
  });

  it("retries a 429 response carrying a non-auth error envelope and classifies exhaustion as rate_limit", async () => {
    let calls = 0;
    const client = new InstagramApiClient(
      async () => {
        calls += 1;
        return jsonResponse({ error: { message: "app rate limit reached", type: "OAuthException", code: 4 } }, 429);
      },
      { sleep: async () => undefined, maxAttempts: 2 },
    );

    await expect(client.fetchUser("token-1")).rejects.toMatchObject({ category: "rate_limit" });
    expect(calls).toBe(2);
  });

  it("retries a 5xx response carrying a transient error envelope and classifies exhaustion as temporary", async () => {
    let calls = 0;
    const client = new InstagramApiClient(
      async () => {
        calls += 1;
        return jsonResponse(
          { error: { message: "server error", type: "OAuthException", code: 2, is_transient: true } },
          503,
        );
      },
      { sleep: async () => undefined, maxAttempts: 2 },
    );

    await expect(client.fetchUser("token-1")).rejects.toMatchObject({ category: "temporary" });
    expect(calls).toBe(2);
  });
});
