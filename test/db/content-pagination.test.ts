import { describe, expect, it } from "vitest";

import {
  annotatePercentileRanks,
  compareSortKeys,
  indexAfterCursor,
  sortContentItems,
  sortValueOf,
} from "../../src/db/repositories.js";
import type { ContentCursor, ContentSortKey } from "../../src/services/content-query.js";
import type { RankBasis, SafeContentItem } from "../../src/services/leaderboard.js";

function makeItem(id: string, views: number | null, accountId = "acc-1"): SafeContentItem {
  return {
    id,
    accountId,
    title: null,
    provider: "youtube",
    contentType: "short",
    classificationStatus: "short",
    permalink: null,
    thumbnailUrl: null,
    publishedAt: null,
    metrics: { views },
    availability: { views: views !== null },
    derived: {
      engagementRate: null,
      engagementRateInputs: [],
      engagementRateDenominator: null,
      viewsPerDay: null,
      likesPerThousandViews: null,
      percentileRank: null,
      growthSincePrevious: null,
    },
    status: "active",
    lastSyncedAt: null,
  };
}

function cursorFor(item: SafeContentItem, sort: ContentSortKey): ContentCursor {
  return { sortValue: sortValueOf(item, sort), id: item.id };
}

describe("compareSortKeys", () => {
  it("sorts a null value last regardless of direction", () => {
    const withValue = { sortValue: 5, id: "a" };
    const withoutValue = { sortValue: null, id: "b" };

    expect(compareSortKeys(withValue, withoutValue, "asc")).toBeLessThan(0);
    expect(compareSortKeys(withValue, withoutValue, "desc")).toBeLessThan(0);
    expect(compareSortKeys(withoutValue, withValue, "asc")).toBeGreaterThan(0);
    expect(compareSortKeys(withoutValue, withValue, "desc")).toBeGreaterThan(0);
  });

  it("breaks ties on id ascending regardless of direction", () => {
    const a = { sortValue: 5, id: "a" };
    const b = { sortValue: 5, id: "b" };

    expect(compareSortKeys(a, b, "asc")).toBeLessThan(0);
    expect(compareSortKeys(a, b, "desc")).toBeLessThan(0);
    expect(compareSortKeys(b, a, "asc")).toBeGreaterThan(0);
    expect(compareSortKeys(b, a, "desc")).toBeGreaterThan(0);
  });
});

describe("cursor keyset pagination", () => {
  it("resumes immediately after the cursor when its item is still present", () => {
    const items = [makeItem("a", 10), makeItem("b", 20), makeItem("c", 30)];
    const sorted = sortContentItems(items, "views", "desc");
    expect(sorted.map((item) => item.id)).toEqual(["c", "b", "a"]);

    const cursor = cursorFor(sorted[1]!, "views");
    const index = indexAfterCursor(sorted, cursor, "views", "desc");

    expect(sorted[index]?.id).toBe("a");
    // Regression guard: this must match what the old id-lookup-plus-one
    // approach produced whenever the cursor's own item is still present.
    const oldIndex = sorted.findIndex((item) => item.id === cursor.id) + 1;
    expect(index).toBe(oldIndex);
  });

  it("resumes at the correct next item when the cursor's item was removed from the set", () => {
    const items = [makeItem("a", 10), makeItem("b", 20), makeItem("c", 30)];
    const sorted = sortContentItems(items, "views", "desc");
    const cursor = cursorFor(sorted[1]!, "views"); // b, sortValue 20

    // Simulate "b" being reclassified out of the filtered set (or otherwise
    // vanishing) before the next page is requested.
    const remaining = items.filter((item) => item.id !== "b");
    const sortedRemaining = sortContentItems(remaining, "views", "desc");

    const index = indexAfterCursor(sortedRemaining, cursor, "views", "desc");

    // Must resume at "a" (the correct next item), not silently restart at
    // index 0 ("c", already served on the previous page).
    expect(sortedRemaining[index]?.id).toBe("a");
    expect(index).not.toBe(0);
  });

  it("resumes correctly when the cursor's own sort value is null", () => {
    const items = [makeItem("a", 5), makeItem("c", null), makeItem("d", null)];
    const sorted = sortContentItems(items, "views", "desc");
    // Nulls sort last regardless of direction; ties among them break on id.
    expect(sorted.map((item) => item.id)).toEqual(["a", "c", "d"]);

    const cursor = cursorFor(sorted[1]!, "views"); // c, sortValue null
    const index = indexAfterCursor(sorted, cursor, "views", "desc");

    expect(sorted[index]?.id).toBe("d");
  });

  it("resumes correctly in the ascending direction", () => {
    const items = [makeItem("a", 10), makeItem("b", 20), makeItem("c", 30)];
    const sorted = sortContentItems(items, "views", "asc");
    expect(sorted.map((item) => item.id)).toEqual(["a", "b", "c"]);

    const cursor = cursorFor(sorted[1]!, "views"); // b
    const index = indexAfterCursor(sorted, cursor, "views", "asc");

    expect(sorted[index]?.id).toBe("c");
  });

  it("returns the end of the list, not the start, once the cursor is the last item", () => {
    const items = [makeItem("a", 10), makeItem("b", 20)];
    const sorted = sortContentItems(items, "views", "desc");
    const cursor = cursorFor(sorted[1]!, "views"); // a, the last item

    const index = indexAfterCursor(sorted, cursor, "views", "desc");

    expect(index).toBe(sorted.length);
  });

  it("pages through a tie-heavy set visiting every item exactly once, in both directions", () => {
    const viewCounts = [5, 5, 5, 5, 10, 10, 10, 10, 15, 15, 15, 15];

    for (const dir of ["asc", "desc"] as const) {
      const items = viewCounts.map((views, index) => makeItem(`id-${index}`, views));
      const sorted = sortContentItems(items, "views", dir);
      const pageSize = 3;
      const seen: string[] = [];
      let cursor: ContentCursor | null = null;

      for (let guard = 0; guard < items.length + 1; guard++) {
        const start = cursor ? indexAfterCursor(sorted, cursor, "views", dir) : 0;
        const page = sorted.slice(start, start + pageSize);
        if (page.length === 0) break;
        seen.push(...page.map((item) => item.id));
        cursor = cursorFor(page[page.length - 1]!, "views");
      }

      expect(seen).toHaveLength(items.length);
      expect(new Set(seen).size).toBe(items.length);
      expect([...seen].sort()).toEqual(items.map((item) => item.id).sort());
    }
  });
});

describe("annotatePercentileRanks", () => {
  // The rank basis stands in for `listGlobalRankBasis()` — a fixed,
  // filter-independent view of every connected account's short-form items —
  // while `items` stands in for whatever `listContent` narrowed the query to.
  const fullGlobalBasis: RankBasis[] = [
    { id: "a", value: 10 },
    { id: "b", value: 100 },
    { id: "c", value: 50 },
  ];

  it("gives an item the same rank whether the visible item list is unfiltered or narrowed", () => {
    const unfiltered = [makeItem("a", 10), makeItem("b", 100), makeItem("c", 50)];
    annotatePercentileRanks(unfiltered, fullGlobalBasis);

    // Simulates a search/date filter that leaves only "a" in view. The
    // The basis is still the full global history, unaffected by the filter,
    // so "a" must keep the same rank it had unfiltered.
    const narrowed = [makeItem("a", 10)];
    annotatePercentileRanks(narrowed, fullGlobalBasis);

    const rankUnfiltered = unfiltered.find((item) => item.id === "a")!.derived.percentileRank;
    const rankNarrowed = narrowed[0]!.derived.percentileRank;

    expect(rankNarrowed).toBe(rankUnfiltered);
    // "a" is the worst of the three in the account's full history.
    expect(rankNarrowed).toBe(0);
  });

  it("keeps a visible item's global rank when another account is in the basis", () => {
    const basis: RankBasis[] = [
      { id: "youtube-low", value: 10 },
      { id: "instagram-mid", value: 50 },
      { id: "youtube-high", value: 100 },
    ];
    const items = [makeItem("instagram-mid", 50, "acc-2")];

    annotatePercentileRanks(items, basis);

    expect(items[0]!.derived.percentileRank).toBe(50);
  });

  it("omits an item whose ranking metric is null from ranking rather than ranking it worst", () => {
    const basis: RankBasis[] = [
      { id: "a", value: null },
      { id: "b", value: 5 },
    ];
    const items = [makeItem("a", null), makeItem("b", 5)];
    annotatePercentileRanks(items, basis);

    expect(items[0]!.derived.percentileRank).toBeNull();
    expect(items[1]!.derived.percentileRank).toBe(100);
  });

  it("ranks a reported zero as a real value, not as unavailable", () => {
    const basis: RankBasis[] = [
      { id: "a", value: 0 },
      { id: "b", value: 10 },
    ];
    const items = [makeItem("a", 0), makeItem("b", 10)];
    annotatePercentileRanks(items, basis);

    expect(items[0]!.derived.percentileRank).toBe(0);
    expect(items[1]!.derived.percentileRank).toBe(100);
  });
});
