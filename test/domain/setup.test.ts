import { describe, expect, it } from "vitest";

import { parseBackfillSelection } from "../../src/domain/setup.js";

describe("backfill selection parsing", () => {
  it("accepts all-mode and metadata-only selections", () => {
    expect(parseBackfillSelection({ mode: "all" })).toEqual({ mode: "all", since: null });
    expect(parseBackfillSelection({ mode: "metadata_only" })).toEqual({
      mode: "metadata_only",
      since: null,
    });
  });

  it("normalizes a since date to UTC midnight", () => {
    expect(parseBackfillSelection({ mode: "since", since: "2026-08-01" })).toEqual({
      mode: "since",
      since: new Date("2026-08-01T00:00:00.000Z"),
    });
  });

  it.each([
    undefined,
    {},
    { mode: "since" },
    { mode: "since", since: "2026-02-31" },
    { mode: "since", since: "2026-8-01" },
    { mode: "unknown" },
  ])("rejects invalid input %#", (input) => {
    expect(() => parseBackfillSelection(input)).toThrow();
  });
});
