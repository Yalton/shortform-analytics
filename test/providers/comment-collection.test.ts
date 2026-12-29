import { describe, expect, it } from "vitest";

import { commentCollection, YOUTUBE_COMMENT_SCOPE } from "../../src/providers/comment-collection.js";

const READ_ONLY_SCOPES = [
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
];

describe("commentCollection (bead sfa-ezc)", () => {
  it("reports YouTube comments as not collected when the sign-in lacks youtube.force-ssl", () => {
    const result = commentCollection("youtube", READ_ONLY_SCOPES);
    expect(result.collected).toBe(false);
    expect(result.reason).toContain(YOUTUBE_COMMENT_SCOPE);
  });

  it("reports YouTube comments as collected when the sign-in grants youtube.force-ssl", () => {
    expect(commentCollection("youtube", [...READ_ONLY_SCOPES, YOUTUBE_COMMENT_SCOPE])).toEqual({ collected: true, reason: null });
  });

  it("reports YouTube comments as collected through a configured API key, whatever the sign-in scopes", () => {
    expect(commentCollection("youtube", READ_ONLY_SCOPES, { youtubeApiKey: true })).toEqual({ collected: true, reason: null });
  });

  it.each(["tiktok", "instagram"])("reports %s comments as never collected", (provider) => {
    const result = commentCollection(provider, []);
    expect(result.collected).toBe(false);
    expect(result.reason).toMatch(/not ingested/);
  });
});
