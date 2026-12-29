export const BACKFILL_MODES = ["all", "since", "metadata_only"] as const;
export type BackfillMode = (typeof BACKFILL_MODES)[number];
export type BackfillSelection = { mode: BackfillMode; since: Date | null };

function isBackfillMode(value: unknown): value is BackfillMode {
  return typeof value === "string" && (BACKFILL_MODES as readonly string[]).includes(value);
}

export function parseBackfillSelection(input: unknown): BackfillSelection {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("Invalid backfill selection");
  }

  const value = input as { mode?: unknown; since?: unknown };
  if (!isBackfillMode(value.mode)) throw new Error("Invalid backfill mode");
  if (value.mode === "all" || value.mode === "metadata_only") {
    return { mode: value.mode, since: null };
  }

  if (typeof value.since !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.since)) {
    throw new Error("Invalid backfill date");
  }
  const since = new Date(`${value.since}T00:00:00.000Z`);
  if (Number.isNaN(since.getTime()) || since.toISOString().slice(0, 10) !== value.since) {
    throw new Error("Invalid backfill date");
  }
  return { mode: "since", since };
}
