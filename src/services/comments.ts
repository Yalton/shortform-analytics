import { z } from "zod";

export const DEFAULT_COMMENT_QUERY_LIMIT = 200;
export const MAX_COMMENT_QUERY_LIMIT = 500;
export const DEFAULT_COMMENT_SINCE_DAYS = 7;

/** One comment row as the read API and MCP `list_comments` tool return it. */
export type CommentSummary = {
  id: string;
  /** The analytics account the comment's video belongs to (bead sfa-72o). */
  account_id: string;
  video_id: string;
  video_title: string | null;
  channel: string;
  text: string | null;
  author: string | null;
  published_at: string | null;
  like_count: number | null;
  url: string | null;
};

export type CommentQuery = {
  limit: number;
  sinceDays: number;
  /** Only comments on this account's videos; null means every account. */
  accountId: string | null;
};

export class CommentQueryError extends Error {
  constructor(
    message: string,
    readonly field: string,
  ) {
    super(message);
    this.name = "CommentQueryError";
  }
}

const schema = z.object({
  limit: z.coerce.number().int().positive().optional(),
  // since_days=0 is accepted as the unbounded "all time" window; the
  // repository omits its published-at filter for any value <= 0.
  since_days: z.coerce.number().int().min(0).optional(),
  account_id: z.string().uuid().optional(),
});

export function parseCommentQuery(raw: unknown): CommentQuery {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new CommentQueryError(
      issue?.message ?? "invalid query",
      String(issue?.path[0] ?? "query"),
    );
  }

  const value = parsed.data;
  return {
    limit: Math.min(value.limit ?? DEFAULT_COMMENT_QUERY_LIMIT, MAX_COMMENT_QUERY_LIMIT),
    sinceDays: value.since_days ?? DEFAULT_COMMENT_SINCE_DAYS,
    accountId: value.account_id ?? null,
  };
}