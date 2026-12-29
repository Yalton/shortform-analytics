import { describe, expect, it } from "vitest";

import {
  parseAccountAnalyticsRange,
} from "../../src/services/account-analytics.js";

describe("parseAccountAnalyticsRange", () => {
  it("turns an inclusive end date into the next UTC midnight", () => {
    const range = parseAccountAnalyticsRange({ from: "2026-08-01", to: "2026-08-31" });

    expect(range.from).toEqual(new Date("2026-08-01T00:00:00.000Z"));
    expect(range.toExclusive).toEqual(new Date("2026-09-01T00:00:00.000Z"));
    expect(range.fromDate).toBe("2026-08-01");
    expect(range.toDate).toBe("2026-08-31");
  });

  it("accepts only a from bound", () => {
    expect(parseAccountAnalyticsRange({ from: "2026-08-01" })).toEqual({
      from: new Date("2026-08-01T00:00:00.000Z"),
      toExclusive: null,
      fromDate: "2026-08-01",
      toDate: null,
    });
  });

  it("accepts only a to bound", () => {
    expect(parseAccountAnalyticsRange({ to: "2026-08-31" })).toEqual({
      from: null,
      toExclusive: new Date("2026-09-01T00:00:00.000Z"),
      fromDate: null,
      toDate: "2026-08-31",
    });
  });

  it("defaults omitted bounds to null", () => {
    expect(parseAccountAnalyticsRange({})).toEqual({
      from: null,
      toExclusive: null,
      fromDate: null,
      toDate: null,
    });
  });

  it("rejects calendar-invalid dates with a stable route error", () => {
    expect(() => parseAccountAnalyticsRange({ from: "2026-02-30" })).toThrowError(
      expect.objectContaining({ code: "date_invalid", field: "from" }),
    );
  });

  it("rejects malformed dates with a stable route error", () => {
    expect(() => parseAccountAnalyticsRange({ to: "August 31, 2026" })).toThrowError(
      expect.objectContaining({ code: "date_invalid", field: "to" }),
    );
  });

  it("attributes a non-string to bound to to", () => {
    expect(() => parseAccountAnalyticsRange({ to: 20260831 })).toThrowError(
      expect.objectContaining({ code: "date_invalid", field: "to" }),
    );
  });

  it("rejects a reversed range", () => {
    expect(() => parseAccountAnalyticsRange({ from: "2026-08-31", to: "2026-08-01" })).toThrowError(
      expect.objectContaining({ code: "date_range_reversed", field: "to" }),
    );
  });
});
