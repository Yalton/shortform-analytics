import { describe, expect, it } from "vitest";

import {
  CommentQueryError,
  DEFAULT_COMMENT_QUERY_LIMIT,
  DEFAULT_COMMENT_SINCE_DAYS,
  MAX_COMMENT_QUERY_LIMIT,
  parseCommentQuery,
} from "../../src/services/comments.js";

describe("parseCommentQuery", () => {
  it("defaults to the documented limit and window", () => {
    expect(parseCommentQuery({})).toEqual({
      limit: DEFAULT_COMMENT_QUERY_LIMIT,
      sinceDays: DEFAULT_COMMENT_SINCE_DAYS,
      accountId: null,
    });
    expect(DEFAULT_COMMENT_QUERY_LIMIT).toBe(200);
    expect(DEFAULT_COMMENT_SINCE_DAYS).toBe(7);
  });

  it("accepts explicit values and clamps the limit to the maximum", () => {
    expect(parseCommentQuery({ limit: "25", since_days: "30" })).toEqual({
      limit: 25,
      sinceDays: 30,
      accountId: null,
    });
    expect(parseCommentQuery({ limit: "10000" }).limit).toBe(MAX_COMMENT_QUERY_LIMIT);
  });

  it("passes an account_id filter through as accountId", () => {
    expect(parseCommentQuery({ account_id: "123e4567-e89b-12d3-a456-426614174000" }).accountId)
      .toBe("123e4567-e89b-12d3-a456-426614174000");
  });

  it("allows an unbounded window with since_days=0", () => {
    // The parser passes 0 through; the repository turns sinceDays <= 0 into
    // an all-time query with no published-at filter (see the listComments
    // tests in test/db/repositories.test.ts).
    expect(parseCommentQuery({ since_days: "0" }).sinceDays).toBe(0);
  });

  it("rejects invalid values with the offending field name", () => {
    for (const [raw, field] of [
      [{ limit: "-1" }, "limit"],
      [{ limit: "nope" }, "limit"],
      [{ since_days: "-1" }, "since_days"],
      [{ since_days: "yesterday" }, "since_days"],
      [{ account_id: "not-a-uuid" }, "account_id"],
    ] as const) {
      expect(() => parseCommentQuery(raw)).toThrow(CommentQueryError);
      try {
        parseCommentQuery(raw);
      } catch (error) {
        expect((error as CommentQueryError).field).toBe(field);
      }
    }
  });
});