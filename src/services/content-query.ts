import { z } from "zod";

export const DEFAULT_CONTENT_QUERY_LIMIT = 100;
export const MAX_CONTENT_QUERY_LIMIT = 500;

export const CONTENT_SORT_KEYS = [
  "publishedAt",
  "views",
  "engagementRate",
  "averageViewedPercentage",
  "viewsPerDay",
  "percentileRank",
] as const;

export type ContentSortKey = (typeof CONTENT_SORT_KEYS)[number];

export type ContentTypeFilter = "short" | "long" | "unknown" | "all";

export type ContentCursor = { sortValue: number | string | null; id: string };

export type ContentQuery = {
  platform: string | null;
  accountId: string | null;
  contentType: ContentTypeFilter;
  from: Date | null;
  to: Date | null;
  search: string | null;
  sort: ContentSortKey;
  dir: "asc" | "desc";
  limit: number;
  cursor: ContentCursor | null;
};

export class ContentQueryError extends Error {
  constructor(
    message: string,
    readonly field: string,
  ) {
    super(message);
    this.name = "ContentQueryError";
  }
}

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseStrictIsoDate(value: string): Date | null {
  const match = ISO_DATE_PATTERN.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));

  // Reject calendar-invalid dates (e.g. 2026-02-30) that native Date
  // construction silently rolls forward instead of rejecting.
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return date;
}

const isoDate = z.string().transform((value, ctx) => {
  const date = parseStrictIsoDate(value);
  if (!date) {
    ctx.addIssue({ code: "custom", message: "invalid date" });
    return z.NEVER;
  }
  return date;
});

const schema = z.object({
  platform: z.string().min(1).optional(),
  accountId: z.string().uuid().optional(),
  contentType: z.enum(["short", "long", "unknown", "all"]).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  q: z.string().optional(),
  sort: z.enum(CONTENT_SORT_KEYS).optional(),
  dir: z.enum(["asc", "desc"]).optional(),
  limit: z.coerce.number().int().positive().optional(),
  cursor: z.string().optional(),
});

export function parseContentQuery(raw: unknown): ContentQuery {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ContentQueryError(
      issue?.message ?? "invalid query",
      String(issue?.path[0] ?? "query"),
    );
  }

  const value = parsed.data;
  const from = value.from ?? null;
  const to = value.to ?? null;
  if (from && to && to.getTime() < from.getTime()) {
    throw new ContentQueryError("range end precedes range start", "to");
  }

  const search = value.q?.trim() ?? "";

  return {
    platform: value.platform ?? null,
    accountId: value.accountId ?? null,
    contentType: value.contentType ?? "short",
    from,
    to,
    search: search.length > 0 ? search : null,
    sort: value.sort ?? "percentileRank",
    dir: value.dir ?? "desc",
    limit: Math.min(value.limit ?? DEFAULT_CONTENT_QUERY_LIMIT, MAX_CONTENT_QUERY_LIMIT),
    cursor: value.cursor ? decodeCursor(value.cursor) : null,
  };
}

export function encodeCursor(cursor: ContentCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export function decodeCursor(raw: string): ContentCursor | null {
  try {
    const decoded: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (typeof decoded !== "object" || decoded === null) return null;
    const candidate = decoded as Record<string, unknown>;
    if (typeof candidate.id !== "string") return null;
    const sortValue = candidate.sortValue;
    if (sortValue !== null && typeof sortValue !== "number" && typeof sortValue !== "string") {
      return null;
    }
    return { sortValue, id: candidate.id };
  } catch {
    return null;
  }
}
