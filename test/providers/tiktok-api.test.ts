import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ProviderError } from "../../src/domain/errors.js";
import { TikTokApiClient } from "../../src/providers/tiktok/api.js";

function fixture(name: string): unknown {
  return JSON.parse(
    readFileSync(join(process.cwd(), "test/fixtures/tiktok", name), "utf8"),
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("TikTok user info", () => {
  it("returns the user and requests the documented fields", async () => {
    const urls: string[] = [];
    const client = new TikTokApiClient(async (input) => {
      urls.push(input.toString());
      return jsonResponse(fixture("user-info.json"));
    });

    const user = await client.fetchUserInfo("token");

    expect(user?.open_id).toBe("open-id-1");
    expect(user?.follower_count).toBe(1234);

    const url = new URL(urls[0] as string);
    expect(url.origin + url.pathname).toBe("https://open.tiktokapis.com/v2/user/info/");
    const fields = (url.searchParams.get("fields") ?? "").split(",");
    expect(fields).toContain("open_id");
    expect(fields).toContain("display_name");
    expect(fields).toContain("follower_count");
  });

  it("posts to the user info endpoint", async () => {
    let method = "";
    const client = new TikTokApiClient(async (_input, init) => {
      method = init?.method ?? "";
      return jsonResponse(fixture("user-info.json"));
    });

    await client.fetchUserInfo("token");

    expect(method).toBe("POST");
  });

  it("returns null when the response carries no user", async () => {
    const client = new TikTokApiClient(async () =>
      jsonResponse({ data: {}, error: { code: "ok", message: "", log_id: "l" } }),
    );

    expect(await client.fetchUserInfo("token")).toBeNull();
  });
});

describe("TikTok video list", () => {
  it("follows the cursor until has_more is false", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    let call = 0;
    const client = new TikTokApiClient(async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      call += 1;
      return jsonResponse(
        fixture(call === 1 ? "video-list-page-1.json" : "video-list-page-2.json"),
      );
    });

    const page = await client.fetchVideos("token");

    expect(page.items.map((video) => video.id)).toEqual(["video-1", "video-2", "video-3"]);
    expect(page.pagesProcessed).toBe(2);
    expect(bodies[0]?.cursor).toBeUndefined();
    expect(bodies[1]?.cursor).toBe(1756339200000);
  });

  it("never requests more than the documented maximum page size", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const client = new TikTokApiClient(async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return jsonResponse(fixture("video-list-page-2.json"));
    });

    await client.fetchVideos("token");

    expect(bodies[0]?.max_count).toBe(20);
  });

  it("requests every metric field the adapter needs", async () => {
    const urls: string[] = [];
    const client = new TikTokApiClient(async (input) => {
      urls.push(input.toString());
      return jsonResponse(fixture("video-list-page-2.json"));
    });

    await client.fetchVideos("token");

    const fields = (new URL(urls[0] as string).searchParams.get("fields") ?? "").split(",");
    for (const required of [
      "id",
      "create_time",
      "duration",
      "view_count",
      "like_count",
      "comment_count",
      "share_count",
      "share_url",
      "cover_image_url",
      "title",
      "video_description",
    ]) {
      expect(fields).toContain(required);
    }
  });

  it("stops rather than looping forever when a page reports has_more without a cursor", async () => {
    let calls = 0;
    const client = new TikTokApiClient(async () => {
      calls += 1;
      return jsonResponse({
        data: { videos: [{ id: `v${calls}` }], has_more: true },
        error: { code: "ok", message: "", log_id: "l" },
      });
    });

    const page = await client.fetchVideos("token");

    expect(calls).toBe(1);
    expect(page.items).toHaveLength(1);
  });

  it("returns an empty page when the account has no videos", async () => {
    const client = new TikTokApiClient(async () =>
      jsonResponse({
        data: { videos: [], has_more: false },
        error: { code: "ok", message: "", log_id: "l" },
      }),
    );

    const page = await client.fetchVideos("token");

    expect(page.items).toEqual([]);
    expect(page.pagesProcessed).toBe(1);
  });
});

describe("TikTok error envelope", () => {
  it("treats an error code other than ok as a failure despite HTTP 200", async () => {
    const client = new TikTokApiClient(async () =>
      jsonResponse(fixture("error-scope-not-authorized.json"), 200),
    );

    await expect(client.fetchUserInfo("token")).rejects.toBeInstanceOf(ProviderError);
  });

  it("does not treat the ok error object on a successful response as a failure", async () => {
    const client = new TikTokApiClient(async () => jsonResponse(fixture("user-info.json")));

    await expect(client.fetchUserInfo("token")).resolves.not.toBeNull();
  });

  it("classifies an authorization error code as an authorization failure", async () => {
    const client = new TikTokApiClient(async () =>
      jsonResponse(fixture("error-scope-not-authorized.json"), 200),
    );

    await expect(client.fetchUserInfo("token")).rejects.toMatchObject({
      category: "authorization",
    });
  });

  it("never puts the access token in the thrown error", async () => {
    const client = new TikTokApiClient(async () =>
      jsonResponse(fixture("error-scope-not-authorized.json"), 200),
    );

    await expect(client.fetchUserInfo("super-secret-token")).rejects.toSatisfy(
      (error: unknown) => !JSON.stringify(error).includes("super-secret-token"),
    );
  });

  it("retries a transient HTTP failure and then succeeds", async () => {
    let calls = 0;
    const client = new TikTokApiClient(
      async () => {
        calls += 1;
        if (calls === 1) return jsonResponse({}, 503);
        return jsonResponse(fixture("user-info.json"));
      },
      { sleep: async () => undefined },
    );

    const user = await client.fetchUserInfo("token");

    expect(calls).toBe(2);
    expect(user?.open_id).toBe("open-id-1");
  });

  it("throws a ProviderError, not a TypeError, when the body is literal null", async () => {
    const client = new TikTokApiClient(async () => jsonResponse(null));

    await expect(client.fetchUserInfo("token")).rejects.toBeInstanceOf(ProviderError);
  });

  it("treats a response with no error key as a failure, not a success", async () => {
    const client = new TikTokApiClient(async () =>
      jsonResponse({ data: { user: { open_id: "open-id-1" } } }),
    );

    await expect(client.fetchUserInfo("token")).rejects.toBeInstanceOf(ProviderError);
  });

  it("treats an error object with no code as a failure", async () => {
    const client = new TikTokApiClient(async () =>
      jsonResponse({ data: { user: { open_id: "open-id-1" } }, error: {} }),
    );

    await expect(client.fetchUserInfo("token")).rejects.toBeInstanceOf(ProviderError);
  });

  it("still resolves the existing success fixtures unchanged", async () => {
    const userClient = new TikTokApiClient(async () => jsonResponse(fixture("user-info.json")));
    await expect(userClient.fetchUserInfo("token")).resolves.not.toBeNull();

    let call = 0;
    const videoClient = new TikTokApiClient(async () => {
      call += 1;
      return jsonResponse(
        fixture(call === 1 ? "video-list-page-1.json" : "video-list-page-2.json"),
      );
    });
    const page = await videoClient.fetchVideos("token");
    expect(page.items.map((video) => video.id)).toEqual(["video-1", "video-2", "video-3"]);
  });
});
