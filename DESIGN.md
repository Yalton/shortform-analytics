# Short-Form Analytics — Design System (`DESIGN.md`)

**Mode:** Operate (single-operator local analytics workbench)
**Visual World:** Editorial Telemetry Workbench — **Matte Studio Dark (default)** with a persistent Light / Dark toggle (`localStorage["sfa-theme"]`, zero white flash on load via inline head script in `web/index.html`).

---

## 1. Surface & Color Tokens (`web/styles.css`)

Default theme is `dark` (`:root` / `:root[data-theme="dark"]`); toggling writes `data-theme="light"` on `<html>` and persists `sfa-theme` in `localStorage`.

| Role | Token | Dark (Default) | Light (`[data-theme="light"]`) | Usage |
|---|---|---|---|---|
| Navigation Rail | `--rail-bg` | `#0a0c0f` | `#14171c` | Fixed 240px left rail (desktop) / slide-over drawer (`<=900px`) |
| Rail Hover / Border | `--rail-surface` / `--rail-border` | `#141921` / `#1e242e` | `#1d222a` / `#252b35` | Subtle rail dividers and hover rows |
| Rail Ink / Muted | `--rail-ink` / `--rail-muted` | `#e8ecf2` / `#8b96a8` | `#eef2f6` / `#9aa4b2` | Rail labels and compact metadata |
| Main Canvas | `--canvas` | `#0f1216` | `#f6f7f8` | Page ground behind work panels |
| Work Surface | `--surface` / `--surface-subtle` | `#151920` / `#1c222b` | `#ffffff` / `#fafbfc` | Flat panels, table headers, subtle row bands |
| Elevated Overlay | `--surface-elevated` | `#171c24` | `#ffffff` | Slide-over drawer and floating chart tooltips |
| Structural Hairlines | `--border` / `--border-strong` / `--border-subtle` | `#232a34` / `#2e3744` / `#1d232c` | `#e2e6ec` / `#cbd3de` / `#edf0f4` | `1px` panel outlines, input hover borders, and row/KPI dividers (zero nested cards) |
| Primary / Secondary / Muted Ink | `--ink` / `--ink-secondary` / `--ink-muted` | `#e8ecf2` / `#96a1b2` / `#7f8c9f` | `#111418` / `#4a5462` / `#626d7d` | High-contrast body, labels, and captions (WCAG AA+ `>=4.5:1`) |
| Primary Accent | `--accent` / `--accent-hover` / `--accent-soft` | `#5b9bf8` / `#74acfa` / `rgba(91,155,248,0.14)` | `#2563eb` / `#1d4ed8` / `#eff6ff` | Active nav, primary CTA (max 1 per view), active sort, chart line, focus ring |
| Semantic Positive | `--pos` / `--pos-soft` | `#34d399` / `rgba(16,185,129,0.13)` | `#15803d` / `#f0fdf4` | Positive deltas, healthy/ready tags |
| Semantic Warning | `--warn` / `--warn-ink` / `--warn-soft` | `#fbbf24` / `#fde68a` / `rgba(245,158,11,0.12)` | `#b45309` / `#78350f` / `#fffbeb` | Stale accounts, degraded enrichment, unavailable snapshot cells |
| Semantic Error | `--err` / `--err-ink` / `--err-soft` | `#f87171` / `#fca5a5` / `rgba(239,68,68,0.13)` | `#b91c1c` / `#b91c1c` / `#fef2f2` | Failed syncs, auth errors, negative deltas |
| Provider Pips | `--provider-*` via `providerColor()` | YouTube `#ef4444`, TikTok `#2dd4bf`, Instagram `#e879f9` | YouTube `#dc2626`, TikTok `#0d9488`, Instagram `#c026d3` | `7px` color dots and proportional cross-platform view-share bars |
| Chart Chrome | `--chart-grid` / `--chart-axis` | `#232a34` / `#8b96a8` | `#e2e6ec` / `#626d7d` | `RateSparkline` gridlines, baselines, and tabular monospace axis labels |

## 2. Geometry & Elevation
- **Architectural Radii:** `--radius: 6px` for panels, inputs, and buttons; `--radius-sm: 4px` for thumbnails, status tags, and compact controls; `0px` for internal row/KPI hairline dividers.
- **Zero Nested Cards:** Related metrics and rows divide via `1px` hairlines and spacing inside a single flat `.panel` — never bordered rounded cards inside cards.
- **Single Elevation Model:** Content panels use flat `1px solid var(--border)` with zero drop shadow and zero glow. Only floating overlays (`.drawer-panel`, `.rate-sparkline-tooltip`) carry soft offset shadows.

## 3. Typography & Tabular Data
- **Self-Hosted Faces (`web/fonts/`):** Variable `Source Sans 3` (`--font-sans`) for UI/headings/tables + variable `JetBrains Mono` (`--font-mono`) for chart axis ticks, rail counts, and callback URIs. Zero external font CDN calls.
- **Operate Fixed Scale:** Page title `1.2rem–1.45rem` (bold, `-0.02em`), section heading `0.975rem`, KPI figures `1.45rem`, table/body `0.84rem–0.875rem`. No kickers or eyebrows above headings.
- **Unit-Aware Numerals (`web/format.ts`):** Every numeric column is right-aligned with `font-variant-numeric: tabular-nums` and explicit units (`5.8%`, `74.2%`, `15,702/d`, `49.5 / 1k`, `10,820 min`, `P92`).

## 4. Layout Topology & Signature Moves
- **Persistent Left Rail (`web/components/Sidebar.tsx`):** Houses `Overview` / `Leaderboard` nav, live Connected Accounts list (with 1-click drilldown to `#accounts/:id`, inline Sync with loading spinner, and Reconnect alert icon), plus the **Light / Dark theme toggle** (1.5px Sun/Moon icons), `Add account & setup`, and `Sign out`.
- **Zero-Flash Theme Bootstrap (`web/index.html`, `web/hooks.ts`):** Inline `<script>` in `<head>` reads `localStorage.getItem("sfa-theme")` and sets `document.documentElement.dataset.theme` (`dark` default, `light` if saved) before first paint, paired with `<html data-theme="dark">` and `useTheme()`.
- **URL Hash Routing (`web/App.tsx`):** `#overview`, `#leaderboard`, `#accounts/:id`, `#setup` stay synced with browser history.
- **Proportional Cross-Platform View-Share Bar (`web/components/PlatformShareBar.tsx`):** `4px` segmented horizontal bar under combined views on merged Shorts showing exact YouTube/TikTok/Instagram split at a glance.
- **Shared Slide-Over Content Inspector (`web/components/ContentDetailDrawer.tsx`):** Right-hand `540px` drawer (`Esc` / backdrop dismiss) shared across Overview, Leaderboard, and Account Analytics, displaying a 3-group metric ledger with zero `"Reported"` noise and a quiet unsupported-metrics footnote.
- **Consistent SVG Icon Set (`web/components/Icons.tsx`):** Uniform `1.5px` stroke vector icons (zero Unicode glyph icons).
- **Responsive Behavior:** Rail collapses to a slide-over drawer at `<=900px`; Leaderboard and Top Content switch from desktop tables to hairline-divided mobile lists at `<=768px` with zero horizontal overflow.
