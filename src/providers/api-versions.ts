import type { ProviderName } from "./types.js";

/**
 * The provider API each connection is read through, recorded on the connection
 * row. Typed as a total record so a new provider without an entry fails to
 * compile — this replaced a binary ternary that silently mislabelled anything
 * that was not YouTube.
 */
const PROVIDER_API_VERSIONS: Record<ProviderName, string> = {
  youtube: "youtube-data-api-v3",
  tiktok: "tiktok-open-api-v2",
  instagram: "instagram-graph-api-v23",
};

export function providerApiVersion(provider: ProviderName): string {
  return PROVIDER_API_VERSIONS[provider];
}
