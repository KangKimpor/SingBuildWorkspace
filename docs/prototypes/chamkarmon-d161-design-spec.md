# D-161 Chamkarmon tracker — design spec (Opus design lead)

Repo: `C:\Users\Por\Documents\GitHub\kimpor-workspace` (Vite + React 19 + TS, Windows, run tools with `corepack pnpm`).
Chamkarmon tracker lives in `src/site/`. Tabs are now **Overview · Project Progress · Update Progress · Manpower · Material List**
(already wired by the orchestrator in `src/nbc/NbcProject.tsx`, `src/shell/TabBar.tsx`, `src/shell/SidebarContent.tsx`,
`src/site/SiteTrackerProject.tsx`). `SiteProgress` already takes `mode: 'view' | 'update'` (minimal version in place).

Interactive visual + motion reference for the week selector:
`docs/prototypes/chamkarmon-week-dial-liquid-glass.html` (open it in a browser; it is the quality bar).

## Global rules (every worker)

- Light mode only. Use the existing tokens (`src/styles/tokens.css`, `--ap-*` in `src/styles/apple-controls.css`, `--pp-*`).
- The app's `.glass` is deliberately flat (`src/styles/glass.css`). **Do not edit `glass.css` or `site.css`.** Liquid Glass is
  scoped to the week selector (capsule + dial) and the two week dialogs only. Other pages get Apple flat polish.
- Put new styles in **your own new CSS file**, imported by your component. Edit only the files your brief owns.
- Apple motion rules: feedback on pointer-down (`:active` scale 0.97, 100ms), springs for anything gesture-driven,
  critically damped by default (damping 1, response 0.3–0.4), bounce only after a flick. Animate `transform`/`opacity` only.
- `prefers-reduced-motion: reduce` → cross-fades, no springs/slides. `prefers-reduced-transparency: reduce` → solid white, no blur.
  `prefers-contrast: more` → solid border. `forced-colors: active` → system colors.
- Type: tighten large text (−0.02em), body near 0, tabular numbers for percentages and week numbers.
- Accessibility: keep roles/labels; everything keyboard-operable; visible focus.
- No new dependencies. No database or Supabase work. **Do not commit, do not run `graphify update`** (the orchestrator does both).
- Before reading source: when `graphify-out/graph.json` exists, run `graphify query "<question>"` before your first grep or
  source-file read; read raw files only for lines the graph or an earlier read located.
- Verify: `corepack pnpm typecheck`, `corepack pnpm lint`, `corepack pnpm vitest run src/site`. Report results honestly.

## 1 · Week Dial (Liquid Glass) — worker A

Replace the header `GlassSelect` week picker with a **Week Capsule** trigger + **Week Dial** popover, ported from the prototype.

- Files owned: new `src/site/SiteWeekDial.tsx`, new `src/site/siteWeekDial.css`, new `src/site/liquidSpring.ts`
  (the `Spring` class, `project()`, `rubber()` from the prototype, typed), `src/site/SiteTrackerProject.tsx` (the `weekControls`
  block and anything it needs), `src/site/SiteWeekGuard.tsx` (dialog markup/classes only — keep `useFirstEditGuard` logic and
  every exported name), `src/site/siteWeekGuard.css`, `src/site/SiteWeekGuard.test.tsx`.
- Capsule: Liquid Glass 5-layer material (aurora, milky body with `backdrop-filter: blur() saturate(190%)`, specular rim
  ring via mask-composite, inner thickness shadows, pointer sheen). Shows a progress ring of the active week's overall actual %,
  eyebrow "Editing week", value `WK-NN · <weekLabel range>` (the visible text content must contain exactly
  `${reportNo} · ${weekLabel(weekStart)}`), a "Past week" flag + amber tone when the active week is not the latest, and a small
  green dot when `openWeek(new Date())` is newer than the latest recorded week. `role="combobox"`,
  `aria-label="Select reporting week"`, `aria-haspopup="listbox"`, `aria-expanded`, `aria-controls`. ArrowDown/Enter/Space/click open.
- Dial: anchored to the capsule (`transform-origin` at the capsule), materializes with one spring driving opacity + scale +
  blur together (damping 1, response 0.34), same path out. Header "Reporting weeks" + lede. A rail of week beads under a fixed
  centre **lens** (picker model): drag 1:1 with pointer capture and grab offset, ~6px hysteresis, velocity from the last ~6 moves,
  release → `project(v)` → snap to nearest bead, spring with velocity handoff; rubber-band past the ends; lens stretches with
  speed (scaleX up to 1.14, scaleY compensates), springs back (damping 0.7, response 0.25). Bead scale/opacity derive
  continuously from distance to the lens. Lens refraction: SVG `feDisplacementMap` in `backdrop-filter: url(#…)`, Chromium
  only, map generated at runtime on a canvas exactly as in the prototype; other engines get the non-refracting lens.
- Beads: `role="option"` inside `role="listbox"` (`aria-label="Reporting weeks"`, `aria-activedescendant`); each bead's accessible
  name starts with its report number, e.g. `WK-01 · 29 Nov – 5 Dec · 2.31% actual`; `aria-selected` on the active (editing) week.
  Bead shows WK-NN, date range, ring with actual %, tag Editing / Latest / Past. A trailing dashed green "Start WK-NN" bead
  (option, name `Start WK-NN · range`) calls the existing start-week handler. Scrubber with one tick per week below the rail (1:1).
  Focus strip: "WK-NN · range", Actual / Plan / Manpower man-days, and one commit button ("Edit WK-NN" / disabled
  "Editing this week" / "Start WK-NN").
- Choosing (click/tap a bead, Enter, commit button) calls `onChoose(weekStart)` **synchronously**, closes the dial, returns focus
  to the capsule. The parent keeps opening the existing `SwitchWeekDialog` — the week safeguard stays exactly as is.
  Escape and outside pointer-down close. Arrow keys / Home / End move the lens.
- Per-week numbers: compute `calcOverall(tracker.structure, tracker.info, week, previousWeek).overall` and
  `calcManpower(week.manpower, week.weekStart).totalManDays` only while the dial is open (the capsule computes just the active week).
- Keep the header "Start WK-NN" button and its accessible name (tests click it). Keep the save badge and Export button.
- Phone (`usePhone()`): capsule spans the week bar; the dial is a bottom sheet (fixed, full width, safe-area padding) with the same rail.
- Restyle `SwitchWeekDialog` and `FirstEditDialog` in Liquid Glass: two glass week cards (Editing now → After switch) with
  the target card in amber when it is a past week; keep every visible string and button name the tests use.
- Tests: update `SiteWeekGuard.test.tsx` to open the dial (click the capsule) and click `option` /WK-01/. Add a test for
  keyboard (ArrowDown opens, ArrowLeft + Enter chooses → switch dialog). jsdom has no layout: guard against zero widths.

## 2 · Project Progress (read-only) + Update Progress — worker B

- Files owned: `src/site/SiteProgress.tsx`, new `src/site/siteProgressUi.css`, `src/site/SiteTrackerProject.test.tsx`.
- **Project Progress (`mode='view'`)**: strictly read-only — no inputs, no edit affordances. Accumulate column = value + slim
  4px capsule data bar (blue in progress, green at 100%, gray at 0/TBC). Top-right of the toolbar: a tinted pill link
  "Update progress" (`SquarePen` icon) to `/projects-progress/<projectId>/update` keeping `floor` and `week` query params.
  Rows: quiet hover wash; category/subgroup rows keep pills. Lede under the KPI strip: "Read-only view. Make changes in Update Progress."
- **Update Progress (`mode='update'`)**: the editing workspace.
  - Sticky "Updating WK-NN · range" context strip above the table (blue for the latest week, amber + "Past week" for history),
    with a count of activities changed this week on the floor.
  - Inputs as today (Enter/↓ next row, ↑ previous, Esc revert) plus **Shift+↑ / Shift+↓ = ±5%** (clamped 0–100%) and a
    "Mark 100%" check button that appears on row hover/focus-within (keyboard reachable, `aria-label="Mark <name> 100%"`).
  - Filter chip "Unfinished only" (hides 100% leaves) next to the "Changed this week" chip.
  - Changed rows: 3px left accent bar in Apple blue + the existing `ChangedDot`.
- Both modes: polish the floor segmented control (each segment: name, %, thin progress underline), KPI strip spacing,
  table header (sticky, frosted only via solid white — no blur), empty states, and the footer.
- Tests: move "allows direct inline percentage editing" to `view="update"`; add tests that `view="activities"` renders no
  percentage textboxes and shows the "Update progress" link, and that Shift+↑ adds 5% in Update Progress.

## 3 · Overview — worker C

- Files owned: `src/site/SiteOverview.tsx`, `src/site/SiteSCurve.tsx` (visual polish only), new `src/site/siteOverviewUi.css`.
- Hero card: "Actual progress" with a large ring (CSS conic, 120px) and the big value, delta this week, and an
  **actual-vs-plan bar** (filled actual, a tick for planned). Secondary tiles: Versus plan; Elapsed duration with a
  **time-vs-work bar** (% elapsed vs % complete, two stacked thin bars); Manpower with a 7-bar Sun–Sat mini chart from
  `calcManpower(...)` days. Keep every number and string the tests assert: `4.08%` (≥2 times), `162 man-days`, `25 days`,
  `S-Curve & Weekly Record`, `Ground Floor`, `Common Work`, `CHAMKARMON MIXED USE BUILDING`, the `Edit` button flow.
- Floor breakdown: each floor row links to Project Progress (`/activities?floor=`) as now, plus a small trailing
  "Update" icon link to `/update?floor=` (`aria-label="Update <floor>"`). Copy: "Select a floor to see its activities."
  Stage strip: three segments with mini progress bars.
- Key works / next week plan and executive details: tighten spacing and hierarchy (inset-grouped look), no behaviour change.
- Tests: keep `src/site/SiteTrackerProject.test.tsx` passing (owned by worker B — do not edit it; if an assertion conflicts,
  keep the string in the UI).
