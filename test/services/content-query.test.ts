import { describe, expect, it } from "vitest";

import {
  ContentQueryError,
  DEFAULT_CONTENT_QUERY_LIMIT,
  decodeCursor,
  encodeCursor,
  parseContentQuery,
} from "../../src/services/content-query.js";

describe("content query parsing", () => {
  it("defaults to short-form, percentile ranking, newest ranks first", () => {
    const query = parseContentQuery({});

    expect(query.contentType).toBe("short");
    expect(query.sort).toBe("percentileRank");
    expect(query.dir).toBe("desc");
    expect(query.limit).toBe(DEFAULT_CONTENT_QUERY_LIMIT);
    expect(query.platform).toBeNull();
    expect(query.accountId).toBeNull();
    expect(query.cursor).toBeNull();
  });

  it("accepts an account filter and preserves the opaque account id", () => {
    const accountId = "123e4567-e89b-12d3-a456-426614174000";
    expect(parseContentQuery({ accountId }).accountId).toBe(accountId);
  });

  it("rejects an empty account filter", () => {
    expect(() => parseContentQuery({ accountId: "" })).toThrow(ContentQueryError);
  });

  it("rejects a malformed account filter", () => {
    expect(() => parseContentQuery({ accountId: "account-2" })).toThrow(ContentQueryError);
  });

  it("accepts every documented content type filter", () => {
    for (const value of ["short", "long", "unknown", "all"]) {
      expect(parseContentQuery({ contentType: value }).contentType).toBe(value);
    }
  });

  it("rejects an unknown content type rather than silently defaulting", () => {
    expect(() => parseContentQuery({ contentType: "reels" })).toThrow(ContentQueryError);
  });

  it("rejects an unknown sort key", () => {
    expect(() => parseContentQuery({ sort: "dropTable" })).toThrow(ContentQueryError);
  });

  it("names the offending field on the error", () => {
    try {
      parseContentQuery({ sort: "nope" });
      throw new Error("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(ContentQueryError);
      expect((error as ContentQueryError).field).toBe("sort");
    }
  });

  it("parses a date range", () => {
    const query = parseContentQuery({ from: "2026-01-01", to: "2026-06-30" });

    expect(query.from?.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(query.to?.toISOString()).toBe("2026-06-30T00:00:00.000Z");
  });

  it("rejects a malformed date", () => {
    expect(() => parseContentQuery({ from: "yesterday" })).toThrow(ContentQueryError);
  });

  it("rejects a calendar-invalid date instead of rolling it forward", () => {
    expect(() => parseContentQuery({ from: "2026-02-30" })).toThrow(ContentQueryError);
  });

  it("rejects a non-ISO date format", () => {
    expect(() => parseContentQuery({ from: "01/15/2026" })).toThrow(ContentQueryError);
  });

  it("produces UTC midnight for a valid date", () => {
    const query = parseContentQuery({ from: "2026-03-15" });

    expect(query.from?.toISOString()).toBe("2026-03-15T00:00:00.000Z");
  });

  it("names the offending field for an invalid date", () => {
    try {
      parseContentQuery({ to: "2026-02-30" });
      throw new Error("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(ContentQueryError);
      expect((error as ContentQueryError).field).toBe("to");
    }
  });

  it("rejects a range whose end precedes its start", () => {
    expect(() => parseContentQuery({ from: "2026-06-30", to: "2026-01-01" })).toThrow(
      ContentQueryError,
    );
  });

  it("trims a search term and treats an empty one as absent", () => {
    expect(parseContentQuery({ q: "  bullets  " }).search).toBe("bullets");
    expect(parseContentQuery({ q: "   " }).search).toBeNull();
  });

  it("clamps the limit to the maximum and rejects a non-positive one", () => {
    expect(parseContentQuery({ limit: "9999" }).limit).toBe(500);
    expect(() => parseContentQuery({ limit: "0" })).toThrow(ContentQueryError);
    expect(() => parseContentQuery({ limit: "-5" })).toThrow(ContentQueryError);
  });

  it("round-trips a cursor", () => {
    const cursor = { sortValue: 1234, id: "content-1" };

    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
  });

  it("round-trips a null sort value, which a NULL metric produces", () => {
    const cursor = { sortValue: null, id: "content-2" };

    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
  });

  it("returns null for a corrupt cursor rather than throwing", () => {
    expect(decodeCursor("not-base64-at-all!!")).toBeNull();
  });

  it("rejects a cursor that decodes to the wrong shape", () => {
    const bad = Buffer.from(JSON.stringify({ nope: true }), "utf8").toString("base64url");

    expect(decodeCursor(bad)).toBeNull();
  });
});
