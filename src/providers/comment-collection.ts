/**
 * Whether an account's comments can be collected with the permissions its
 * sign-in granted (bead sfa-ezc). Derived from the stored connection scopes,
 * so callers can tell "no comments collected" apart from "nobody commented".
 */

/**
 * commentThreads.list accepts only this OAuth scope. It is broader than the
 * read-only sign-in: it also allows editing and deleting videos, ratings,
 * comments and captions.
 */
export const YOUTUBE_COMMENT_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";

export type CommentCollection = { collected: boolean; reason: string | null };

/**
 * `youtubeApiKey`: a YouTube Data API key is configured, which reads public
 * comments without any sign-in scope.
 */
export function commentCollection(
  provider: string,
  scopes: readonly string[],
  options: { youtubeApiKey?: boolean } = {},
): CommentCollection {
  if (provider === "youtube") {
    return options.youtubeApiKey || scopes.includes(YOUTUBE_COMMENT_SCOPE)
      ? { collected: true, reason: null }
      : { collected: false, reason: `the YouTube sign-in does not grant ${YOUTUBE_COMMENT_SCOPE}, which YouTube requires to read comments, and no YouTube API key is configured` };
  }
  return { collected: false, reason: `${provider} comments are not ingested by this connector` };
}
