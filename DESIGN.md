---
name: SingBuild Workspace Mobile — iOS 27 Liquid Glass
description: Daylight-legible iOS 27 Liquid Glass design system for portrait mobile construction operations (< 768px), keeping desktop/tablet (>= 768px) untouched.
colors:
  silver-ice: "#eef2f7"
  sky-mist: "rgb(219 234 254 / 0.58)"
  work-sheet: "#ffffff"
  recessed-slate: "rgb(15 23 42 / 0.048)"
  hover-slate: "rgb(15 23 42 / 0.075)"
  pressed-slate: "rgb(15 23 42 / 0.11)"
  obsidian-ink: "#111827"
  slate-ink: "#4b5563"
  muted-slate: "#5b6474"
  hairline: "rgb(15 23 42 / 0.08)"
  hairline-strong: "rgb(15 23 42 / 0.14)"
  liquid-blue: "#0071e3"
  liquid-blue-bright: "#0c7be8"
  liquid-blue-deep: "#0062cc"
  liquid-blue-ink: "#0058c7"
  liquid-blue-wash: "rgb(0 113 227 / 0.12)"
  liquid-blue-line: "rgb(0 113 227 / 0.24)"
  field-emerald: "#157347"
  field-emerald-wash: "rgb(21 115 71 / 0.11)"
  caution-amber: "#9a4a06"
  caution-amber-wash: "rgb(154 74 6 / 0.11)"
  signal-vermilion: "#c82820"
  signal-vermilion-wash: "rgb(200 40 32 / 0.10)"
typography:
  title:
    fontFamily: "Inter, system-ui, -apple-system, sans-serif"
    fontSize: "1.375rem"
    fontWeight: 700
    lineHeight: 1.27
    letterSpacing: "-0.02em"
  topbar-title:
    fontFamily: "Inter, system-ui, -apple-system, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 700
    lineHeight: 1.35
    letterSpacing: "-0.02em"
  metric-figure:
    fontFamily: "Inter, system-ui, -apple-system, sans-serif"
    fontSize: "1.375rem"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.025em"
    fontFeature: "'tnum' 1"
  body:
    fontFamily: "Inter, system-ui, -apple-system, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: "0em"
  input-field:
    fontFamily: "Inter, system-ui, -apple-system, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "0em"
  label:
    fontFamily: "Inter, system-ui, -apple-system, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 600
    lineHeight: 1.33
    letterSpacing: "-0.005em"
  caption:
    fontFamily: "Inter, system-ui, -apple-system, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 600
    lineHeight: 1.33
    letterSpacing: "0.005em"
  index-code:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "0.75rem"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "0em"
rounded:
  badge: "10px"
  control: "12px"
  avatar: "16px"
  card-compact: "18px"
  card: "20px"
  dock-pill: "22px"
  capsule-bar: "24px"
  dock: "28px"
  sheet: "28px 28px 0 0"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  gutter: "16px"
  section: "24px"
components:
  button-primary-glass:
    backgroundColor: "{colors.liquid-blue}"
    textColor: "{colors.work-sheet}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0 18px"
    height: "44px"
  button-step-pill:
    backgroundColor: "{colors.work-sheet}"
    textColor: "{colors.liquid-blue-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0 10px"
    height: "44px"
  work-sheet-card:
    backgroundColor: "{colors.work-sheet}"
    textColor: "{colors.obsidian-ink}"
    rounded: "{rounded.card}"
    padding: "16px"
  index-badge:
    backgroundColor: "{colors.liquid-blue-wash}"
    textColor: "{colors.liquid-blue-ink}"
    typography: "{typography.index-code}"
    rounded: "{rounded.badge}"
    padding: "4px 8px"
  dock-tab-active:
    backgroundColor: "{colors.liquid-blue-wash}"
    textColor: "{colors.liquid-blue-ink}"
    typography: "{typography.caption}"
    rounded: "{rounded.dock-pill}"
    height: "48px"
  numeric-input:
    backgroundColor: "{colors.recessed-slate}"
    textColor: "{colors.obsidian-ink}"
    typography: "{typography.input-field}"
    rounded: "{rounded.control}"
    padding: "0 10px"
    height: "44px"
---

# Design System: SingBuild Workspace Mobile — iOS 27 Liquid Glass

## Overview

**Creative North Star: "iOS 27 Liquid Glass for Field Operations"**

SingBuild Workspace's portrait mobile interface (`< 768px`) pairs authentic Apple Liquid Glass optical chrome with razor-sharp daylight construction data surfaces. Navigation bars, floating capsule docks, bottom sheets, confirm bars, Week Dials, filter chips, and quick-step pills float as translucent specular glass lenses above scrolling content—catching top-left light along bright 1.25px rims and gently refracting the cool silver-ice ambient canvas beneath them.

Underlying data surfaces (project cards, KPI grids, BOQ drill-down ledgers, Update Progress cards, Material lists, and Site Tracker panels) remain crisp, high-contrast white sheets with concentric `20px` corners and zero stacked glass-on-glass haze, ensuring every percentage, deadline, and WBS code stays effortlessly readable in direct sunlight. Desktop and tablet viewports (`>= 768px`) remain strictly isolated and untouched.

**Key Characteristics:**
- Luminous daylight silver-ice ground (`#eef2f7`) with a gentle cool top sky mist so translucent chrome refracts real ambient tone.
- Multi-layer specular Liquid Glass on all floating chrome and interactive controls: milky translucent body, `blur(20–28px) saturate(190%)`, bright top-left specular inner rim, and soft contact elevation.
- Concentric iOS 27 capsule geometry (`28px` floating dock enclosing `22px` active lens pill; `28px` bottom sheets; `20px` work sheets enclosing `10–12px` inner badges; `999px` interactive capsules and circular header orbs).
- Complete accessibility fallbacks (`prefers-reduced-transparency: reduce`, `prefers-reduced-motion: reduce`, `prefers-contrast: more`), `>= 44px` touch targets, and `16px+` coarse-pointer inputs.

## Colors

A daylight-calibrated neutral canvas anchored by Liquid System Blue for active lenses and tinted-glass primary actions, plus WCAG AA-verified semantic washes (`>= 4.5:1` body text, `>= 3:1` UI).

### Primary
- **Liquid System Blue** (`#0071e3` with `#0c7be8` → `#0062cc` tinted glass gradient): Primary tinted-glass CTAs (`Confirm`, `Update in Update Progress`, `Continue`), progress rails, active day capsules, and focus accents.
- **Liquid Blue Ink** (`#0058c7`): Vibrant high-contrast text and icon voice on white surfaces and tinted glass lenses (`6.5:1` on white).
- **Liquid Blue Lens Wash** (`rgb(0 113 227 / 0.12)`): Translucent specular tint for active dock tabs, selected filter/floor pills, BP/material index capsules, and Settings icon badges.

### Semantic
- **Field Emerald** (`#157347`) / **Emerald Wash** (`rgb(21 115 71 / 0.11)`): `100%` completion, ahead-of-plan variance, synced status dots, and on-site/approved materials.
- **Caution Amber** (`#9a4a06`) / **Amber Wash** (`rgb(154 74 6 / 0.11)`): Due-soon reporting deadlines, past-week Week Dial state, and unsaved drafts.
- **Signal Vermilion** (`#c82820`) / **Vermilion Wash** (`rgb(200 40 32 / 0.10)`): Behind-plan variance, passed deadlines, late submissions, revise-required materials, and destructive actions (`Sign out`, `Discard`).

### Neutral
- **Silver Ice & Sky Mist** (`#eef2f7` + top `rgb(219 234 254 / 0.58)` ambient glow): Full-viewport daylight canvas giving floating glass layers crisp optical separation.
- **Work Sheet White** (`#ffffff`): Crisp high-legibility content surface for all data cards, KPI blocks, and lists.
- **Recessed / Hover / Pressed Slate** (`rgb(15 23 42 / 0.048)` / `0.075` / `0.11`): Input wells, segmented control tracks, progress rail tracks, and tactile `:active` touch states.
- **Obsidian Ink / Slate Ink / Muted Slate** (`#111827` / `#4b5563` / `#5b6474`): Hierarchical typography with optical sizing and guaranteed AA daylight readability.
- **Hairlines** (`rgb(15 23 42 / 0.08)` / `0.14`): Quiet internal dividers between KPI quadrants and list rows.

### Named Rules
**The Chrome-Only Glass Rule.** Apply translucent Liquid Glass (`backdrop-filter` + specular rim) exclusively to floating navigation chrome, interactive pills, overlays, and sheets—never stack translucent glass onto dense scrolling data rows.

## Typography

**UI & Metric Font:** Inter Variable (fallback `system-ui, -apple-system, sans-serif`)
**Index Code Font:** JetBrains Mono Variable (fallback `ui-monospace, monospace`)

**Character:** Apple-calibrated optical sizing (`font-optical-sizing: auto`), negative tracking on titles and bold numerals (`-0.02em` to `-0.025em`), neutral body tracking, and universal `tabular-nums` on every percentage, delta, headcount, and quantity.

### Hierarchy
- **Screen Title** (`700`, `22px`, `1.27` leading, `-0.02em` tracking): Top-level mobile page titles.
- **Top Bar Title** (`700`, `17px`, `1.35` leading, `-0.02em` tracking): Single-line project or route heading inside `.ptopbar`.
- **Metric Figure** (`700`, `22px`–`26px` headline / `18px` KPI, `1.15` leading, `-0.025em` tracking, `tabular-nums`): Completion percentages and KPI values.
- **Row Body** (`500`–`600`, `15px`, `1.45` leading): Project titles, BOQ activities, and material descriptions.
- **Interactive Input** (`600`–`700`, `16px`, `1.25` leading): Coarse-pointer inputs preventing iOS Safari focus zoom.
- **Field Label & Caption** (`600`, `12px`–`13px`, `1.33` leading): Pills, segmented controls, KPI captions, and dock tab labels.
- **Index Code** (`600`, `12px` JetBrains Mono): Monospaced `BP03`, `1.6.1.2`, and `PA-04` badges.

### Named Rules
**The Optical Contrast Rule.** Over frosted glass surfaces, step labels to `600` weight and high-contrast ink (`#111827` / `#0058c7`) so vibrancy never softens readability when scrolling content passes behind.

## Layout

- **Strict viewport isolation:** All iOS 27 Liquid Glass tokens and portrait layouts live strictly below `768px` (`@media (max-width: 767px)` or `usePhone()`). Desktop and tablet (`>= 768px`) remain untouched.
- **Portrait spacing:** `16px` horizontal gutters (plus `env(safe-area-inset-left/right)`), `12px` top clearance under the `48px + safe-top` glass top bar, `12px` vertical cadence between groups, and `88px + safe-bottom` clearance above the floating `28px` glass capsule dock.
- **Single-scroll flow:** Zero nested vertical scroll containers in `<main>`. Horizontal chip/day strips scroll cleanly with `overscroll-behavior-x: contain`, `44px+` targets, and `100dvh` + `interactive-widget=resizes-content`.

## Elevation & Depth

Depth communicates physical layering across three distinct planes:
1. **Ambient Canvas (`#eef2f7` + sky mist):** Base light field.
2. **Work Sheet Plane (`#ffffff`, `20px` radius):** Crisp opaque content cards lifted gently with a subtle top highlight (`inset 0 1px 0 rgb(255 255 255 / 0.92)`) and whisper-soft ambient shadow (`0 4px 14px -6px rgb(15 23 42 / 0.06)`).
3. **Floating Liquid Glass Plane (Top Bar, Capsule Dock, Confirm Bar, Bottom Sheets, Interactive Pills):** Milky translucent bodies with `backdrop-filter: blur(20–28px) saturate(190%)`, 1.25px top-left specular rims, and soft floating contact shadows.

### Shadow Vocabulary
- **Floating Glass Dock** (`inset 0 1.25px 0.5px rgb(255 255 255 / 0.96), inset 0 -1px 1.5px rgb(15 23 42 / 0.07), inset 0 0 0 0.75px rgb(255 255 255 / 0.72), 0 10px 30px -8px rgb(15 23 42 / 0.16), 0 2px 8px rgb(15 23 42 / 0.06)`): Suspends `.tabbar` buoyantly above scrolling ledgers.
- **Specular Glass Pill** (`inset 0 1px 0.5px rgb(255 255 255 / 0.94), inset 0 -0.5px 1px rgb(15 23 42 / 0.06), 0 2px 8px -3px rgb(15 23 42 / 0.10), 0 0 0 0.5px rgb(15 23 42 / 0.08)`): Defines circular header orbs, filter pills, segmented thumbs, and `+5`/`+10`/`100%` quick-step capsules.
- **Tinted Glass CTA** (`inset 0 1px 0.5px rgb(255 255 255 / 0.42), inset 0 -1px 1px rgb(0 45 120 / 0.24), 0 6px 18px -6px rgb(0 113 227 / 0.44), 0 1px 3px rgb(0 113 227 / 0.20)`): Anchors primary blue capsule actions (`Confirm`, `Update in Update Progress`, `Add trade`).
- **Thick Glass Sheet** (`inset 0 1.25px 0.5px rgb(255 255 255 / 0.96), inset 0 0 0 0.5px rgb(255 255 255 / 0.6), 0 -12px 38px -8px rgb(15 23 42 / 0.18), 0 -2px 8px rgb(15 23 42 / 0.06)`): Anchors `28px` frosted bottom sheets over the dimmed scrim.

### Named Rules
**The Concentric Radius Rule.** Nested interactive shapes subtract their inset padding from the parent corner radius (`28px` dock → `22px` active pill; `20px` card → `12px` badge; `999px` capsules for standalone buttons and pills).

## Shapes

- **Floating dock:** `28px` outer capsule enclosing `22px` active glass lens pills.
- **Bottom sheets:** `28px 28px 0 0` top corners with a centered `40px × 4px` translucent grabber inside a `44px` drag strip and a circular specular Close orb.
- **Floating action capsules:** `24px` outer confirm bar enclosing `999px` tinted-glass CTA pills.
- **Work sheet cards:** `20px` corners (`18px` on compact virtualized Update cards).
- **Interactive pills & controls:** `999px` capsules for buttons, header orbs, Week Dial, filter chips, segmented controls, and quick steps; `12px` corners for text/number inputs and photo thumbnails; `10px`–`12px` for monospaced index badges.

## Components

### Floating Liquid Glass Capsule Dock
Persistent thumb-zone project switcher supporting 3, 4, or 5 views (`Overview`, `Progress`, `Update`, `Manpower`, `Materials`) in one equal-width row (`grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr)`).
- **Material:** Milky translucent glass (`blur(24px) saturate(190%)`) wrapped in a 1.25px top-left specular gradient rim (`mask-composite: exclude`).
- **States:** Active tab (`aria-current="page"`) lights up inside a `22px` tinted blue glass lens (`#0058c7` vibrant ink/icon); `:active` presses gently to `scale(0.95)` over `100ms`; hides cleanly when `data-typing` signals an active software keyboard.

### Translucent Top Bar & Circular Glass Orbs
Sticky `48px + safe-top` frosted bar with soft edge shadow instead of a hard bottom rule. Every icon button (`Back`, `Project actions`, `Search`, `Sync`, `Settings`) occupies a `44×44px` hit target displaying a centered `36×36px` circular specular glass orb, while active search expands into a full-capsule Liquid Glass search field.

### Touch Bottom Sheets & Confirm Sheets
`28px` thick frosted Liquid Glass sheets (`blur(28px) saturate(185%)`) with sticky translucent headers, `44px` grabber drag strips, circular glass Close buttons on both `medium` and `large` detents, and `999px` glass/tinted-glass action buttons.

### One-Handed Update Cards & Floating Confirm Capsule
Compact `18px` white cards pairing a `16px` decimal input with aligned `44px` Liquid Glass `+5`, `+10`, `100%`, and remark pills—anchored above a floating `24px` Liquid Glass confirm capsule with a luminous tinted-glass `Confirm` pill button.

### Liquid Glass Week Dial & Portrait Site Controls
Full-capsule (`999px`, `44px` tall) specular glass `SiteWeekDial` trigger on mobile, concentric `20px` Site Overview cards with `4px` luminous progress rails, `SiteProgress` collapsible ledger cards, and `SiteManpower` scrollable `46px` glass day capsules with active tinted-glass pill selection.

## Do's and Don'ts

### Do:
- **Do** keep all iOS 27 Liquid Glass tokens and layout changes strictly scoped below `768px` (or behind `usePhone()`) so desktop and tablet layouts stay untouched.
- **Do** reserve translucent `backdrop-filter` glass for floating chrome, pills, and sheets while keeping dense data rows on crisp opaque white sheets.
- **Do** honor `prefers-reduced-transparency: reduce`, `prefers-reduced-motion: reduce`, and `prefers-contrast: more` on every glass surface.
- **Do** gate every `:hover` rule behind `@media (hover: hover) and (pointer: fine)` and keep every interactive target `>= 44px` and every coarse-pointer input `>= 16px`.

### Don't:
- **Don't** stack translucent light glass cards on top of other translucent light glass surfaces (contrast and legibility collapse).
- **Don't** disable pinch zoom (`user-scalable=no` or `maximum-scale=1`) or attach heavy SVG displacement filters to mobile scroll surfaces.
- **Don't** hardcode fixed column counts on `.tabbar` or introduce nested vertical scroll containers inside `<main>`.
- **Don't** put `user-select: none` on `body` (keep content selectable; restrict it to interactive controls only).
