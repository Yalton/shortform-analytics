# Short-Form Analytics — Product Context

## Purpose
Local-first, read-only analytics workbench for owned short-form video accounts across YouTube Shorts, Instagram Reels, and TikTok. Single-operator installation running on self-hosted infrastructure with no third-party SaaS analytics or scraping.

## Core Operator Jobs
1. **Morning health & pulse check (Overview):** Spot broken/stale OAuth syncs immediately, see directional reach across platforms, compare channel trajectories, and identify breakout Shorts/Reels/TikToks in under 30 seconds.
2. **Cross-platform inventory triage (Leaderboard):** Filter, search, sort, and export short-form and long-form uploads across all connected accounts, including merged cross-posted videos with per-platform breakdowns.
3. **Single-video & single-channel diagnosis (Content Detail & Account Analytics):** Inspect native metrics, derived rates, snapshot history, and multi-day timelines without losing context or guessing metric units.
4. **Workspace onboarding & recovery (Auth & Setup):** Authenticate as the local administrator, connect official provider OAuth accounts, choose an initial backfill policy, and recover cleanly from expired tokens or rate limits.

## Product Truths & Non-Negotiables
- **Honest cross-platform semantics:** Native views/plays, reach, and watch metrics differ by provider. Cross-platform totals and global percentiles are directional; unsupported metrics remain visibly unavailable (`—`), never fabricated zeros.
- **No silent stale states:** Expired tokens, degraded analytics enrichment, and failed syncs must surface clearly with direct recovery actions while preserving the last successful snapshot.
- **Local-first & portable:** No external font CDNs, telemetry, or hardcoded tenant/brand names in the interface.
- **Operate mode:** High information clarity, scannable tables, tabular numerals, standard web controls, and keyboard accessibility outrank decorative flourish.
