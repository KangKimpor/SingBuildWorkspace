---
name: SingBuild Workspace Mobile — Architectural Drafting Ledger
description: Daylight-legible portrait mobile design system for construction field and office operations (< 768px), keeping desktop/tablet (>= 768px) untouched.
colors:
  drafting-linen: "#f3f5f8"
  work-sheet: "#ffffff"
  recessed-slate: "#eef1f6"
  hover-slate: "#e7ebf2"
  pressed-slate: "#dce2ec"
  structural-graphite: "#101828"
  drafting-slate: "#475467"
  muted-slate: "#596579"
  hairline: "rgb(16 24 40 / 0.09)"
  hairline-strong: "rgb(16 24 40 / 0.16)"
  blueprint-cobalt: "#1d4ed8"
  blueprint-cobalt-ink: "#1e40af"
  blueprint-cobalt-wash: "#eff4ff"
  field-emerald: "#157347"
  field-emerald-wash: "#ecfdf3"
  caution-amber: "#9a4a06"
  caution-amber-wash: "#fffbeb"
  signal-vermilion: "#c82820"
  signal-vermilion-wash: "#fef2f2"
typography:
  title:
    fontFamily: "Inter, system-ui, -apple-system, sans-serif"
    fontSize: "1.375rem"
    fontWeight: 700
    lineHeight: 1.27
    letterSpacing: "-0.018em"
  topbar-title:
    fontFamily: "Inter, system-ui, -apple-system, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 700
    lineHeight: 1.35
    letterSpacing: "-0.015em"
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
  label:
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
  badge: "6px"
  control: "10px"
  card: "14px"
  dock: "20px"
  sheet: "20px 20px 0 0"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  gutter: "16px"
  section: "24px"
components:
  button-primary:
    backgroundColor: "{colors.blueprint-cobalt}"
    textColor: "{colors.work-sheet}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "0 16px"
    height: "44px"
  button-step-pill:
    backgroundColor: "{colors.recessed-slate}"
    textColor: "{colors.blueprint-cobalt-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "0 10px"
    height: "34px"
  ledger-card:
    backgroundColor: "{colors.work-sheet}"
    textColor: "{colors.structural-graphite}"
    rounded: "{rounded.card}"
    padding: "16px"
  index-badge:
    backgroundColor: "{colors.recessed-slate}"
    textColor: "{colors.structural-graphite}"
    typography: "{typography.index-code}"
    rounded: "{rounded.badge}"
    padding: "4px 8px"
  dock-tab-active:
    backgroundColor: "{colors.blueprint-cobalt-wash}"
    textColor: "{colors.blueprint-cobalt-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.card}"
    height: "48px"
  numeric-input:
    backgroundColor: "{colors.recessed-slate}"
    textColor: "{colors.structural-graphite}"
    rounded: "{rounded.control}"
    padding: "0 10px"
    height: "44px"
---

# Design System: SingBuild Workspace Mobile — Architectural Drafting Ledger

## Overview

**Creative North Star: "The Architectural Drafting Ledger"**

SingBuild Workspace's portrait mobile interface (`< 768px`) is built for one-handed construction operations under bright jobsite light and at site-office desks. Rather than shrinking desktop tables or relying on flat generic grouped-list defaults, every mobile screen pairs a glare-cutting cool drafting-linen ground with crisp white work sheets, measured 1px hairline dividers, and structural code marks (`BP02`, `13F`, `1.6.1.2`, `PA-04`) that orient engineers before they read a word of prose.

Color works strictly on the clock: neutral graphite and slate carry all structure and data, **Blueprint Cobalt** marks only active navigation, primary actions, and changed-this-week signals, and semantic emerald, amber, and vermilion appear strictly where real progress, deadlines, or procurement states demand immediate recognition. Desktop and tablet viewports (`>= 768px`) remain strictly isolated on the incumbent Apple Operate-mode system.

**Key Characteristics:**
- Glare-cutting drafting-linen ground behind pure white hairline-bordered work sheets.
- Monospaced architectural index badges (`BP02`, `1.6.1.2`, `PA-04`) leading rows with right-locked tabular numerals and calibrated 3px progress rails.
- Floating white bottom capsule dock supporting 3, 4, or 5 project views in one crisp row above the home indicator.
- One-handed thumb ergonomics: `>= 44px` hit targets, `16px+` coarse-pointer inputs (zero iOS Safari zoom), quick-step percentage pills (`+5`, `+10`, `100%`), and tall drag-dismissible bottom sheets.

## Colors

A restrained daylight-first neutral architecture with one disciplined action accent and WCAG AA-verified semantic washes (`>= 4.5:1` body text, `>= 3:1` UI).

### Primary
- **Blueprint Cobalt** (`#1d4ed8`): Reserved for primary call-to-action fills (`Confirm update`, `Continue`), progress rail fills, focus rings, and changed-this-week indicators.
- **Blueprint Cobalt Ink** (`#1e40af`): High-contrast text and icon voice on white surfaces and active cobalt washes (`8.6:1` on white).
- **Blueprint Cobalt Wash** (`#eff4ff`): Subtle surface tint for the active bottom dock tab pill, active filter chips, and selected handler rows.

### Semantic
- **Field Emerald** (`#157347`) / **Emerald Wash** (`#ecfdf3`): Reserved for `100%` completion, ahead-of-plan variance, confirmed on-time updates, and on-site/approved materials.
- **Caution Amber** (`#9a4a06`) / **Amber Wash** (`#fffbeb`): Reserved for due-soon reporting deadlines, review/partial procurement stages, and unsaved draft states.
- **Signal Vermilion** (`#c82820`) / **Vermilion Wash** (`#fef2f2`): Reserved for behind-plan variance, passed deadlines, late submissions, revise-required materials, and destructive actions (`Sign out`, `Discard`).

### Neutral
- **Drafting Linen** (`#f3f5f8`): Full-viewport mobile canvas ground and frosted top bar tint, reducing glare while lifting pure white work sheets without heavy shadows.
- **Work Sheet** (`#ffffff`): Primary elevated surface for project cards, KPI ledger strips, activity rows, update cards, material lists, and bottom sheets.
- **Recessed Slate** (`#eef1f6`): Tinted surface for index badges, segmented control tracks, quick-step pills, numeric input wells, and empty progress rail tracks.
- **Hover / Pressed Slate** (`#e7ebf2` / `#dce2ec`): Immediate `:active` touch feedback surfaces on rows, buttons, and tabs.
- **Structural Graphite** (`#101828`): Primary headings, activity names, and tabular metric values (`17.5:1` on white).
- **Drafting Slate** (`#475467`): Secondary labels, client names, week ranges, and supporting notes (`7.4:1` on white).
- **Muted Slate** (`#596579`): Tertiary metadata, captions, and inactive icons (`5.8:1` on white).
- **Hairline / Strong Hairline** (`rgb(16 24 40 / 0.09)` / `rgb(16 24 40 / 0.16)`): Measured 1px structural borders separating cards, KPI quadrants, and ledger rows.

### Named Rules
**The Action-Only Cobalt Rule.** Blueprint Cobalt appears only where a control is actionable, currently selected, or signaling a weekly change—never as decorative chrome or background wash on passive content.

## Typography

**UI & Metric Font:** Inter Variable (fallback `system-ui, -apple-system, sans-serif`)
**Index Code Font:** JetBrains Mono Variable (fallback `ui-monospace, monospace`)

**Character:** Utilitarian neo-grotesque clarity paired with disciplined tabular figures and monospaced package/WBS/material codes so columns of percentages and quantities align down narrow portrait screens.

### Hierarchy
- **Screen Title** (`700`, `22px`, `1.27` leading, `-0.018em` tracking): Top-level mobile page titles.
- **Top Bar Title** (`700`, `17px`, `1.35` leading, `-0.015em` tracking): Single-line project or route heading inside `.ptopbar`.
- **Metric Figure** (`700`, `22px` project / `18px` KPI, `1.15` leading, `-0.025em` tracking, `tabular-nums`): Headline completion percentages and KPI figures.
- **Row Body** (`500`–`600`, `15px`, `1.45` leading): Project titles, BOQ activity names, and material descriptions.
- **Field Label & Meta** (`500`–`600`, `12px`–`13px`, `1.33` leading): KPI captions, status pills, tab labels, and deadline readouts.
- **Index Code** (`600`, `12px` JetBrains Mono): Compact `BP03`, `1.6.1.2`, and `PA-04` index badges.

### Named Rules
**The Tabular Right-Margin Rule.** Every completion percentage, weekly delta, headcount, and material quantity renders in `tabular-nums` and locks to a consistent right vertical margin for one-glance scanning.

## Layout

- **Breakpoint isolation:** All Architectural Drafting Ledger tokens and portrait layouts live strictly below `768px` (`@media (max-width: 767px)` or dedicated phone components gated by `usePhone()`). Desktop and tablet (`>= 768px`) never match these rules.
- **Portrait rhythm:** `16px` horizontal page gutters (expanding with `env(safe-area-inset-left/right)`), `12px` top gap under the sticky `48px + safe-top` top bar, `12px` vertical spacing between ledger groups, and `86px + safe-bottom` bottom clearance above the floating capsule dock.
- **Single-scroll discipline:** Zero nested vertical scroll containers inside `<main>`. Pages scroll natively at the document root; horizontal chip/breadcrumb strips use `overscroll-behavior` and edge-fade cues; the viewport uses `100dvh` and `interactive-widget=resizes-content`.
- **Thumb-zone anchoring:** Primary view switching (`.tabbar`), weekly update confirmation (`.ph-update-bar`), and sheet actions anchor in the bottom third of the portrait screen; when a text input takes focus (`data-typing`), `.tabbar` hides cleanly so `.ph-update-bar` drops directly above the keyboard.

## Elevation & Depth

Surfaces are **flat and hairline-defined by default**. Work sheets separate from the `#f3f5f8` drafting-linen ground through tonal contrast and `1px` structural hairlines rather than drop shadows. Soft architectural shadows appear strictly on floating chrome that rides above scrolling content: the bottom capsule navigation dock, the floating update confirmation bar, and modal bottom sheets.

### Shadow Vocabulary
- **Floating Dock & Action Bar** (`box-shadow: 0 4px 20px rgb(16 24 40 / 0.10), 0 1px 3px rgb(16 24 40 / 0.06)`): Lifts the floating capsule `.tabbar` and `.ph-update-bar` cleanly above scrolling ledgers.
- **Bottom Sheet** (`box-shadow: 0 -4px 24px rgb(16 24 40 / 0.14)`): Anchors touch bottom sheets above the dimmed backdrop scrim.

### Named Rules
**The Single-Elevation Rule.** Never stack a border and a drop shadow on resting list cards; use `1px` hairlines for in-flow sheets and reserve elevation shadows strictly for floating bottom chrome and overlays.

## Shapes

- **Work sheets & ledger lists:** Crisp `14px` corners (`--m-radius-card`) with `1px solid var(--m-line)`.
- **Controls & quick-step pills:** `10px` corners (`--m-radius-control`) or full capsules (`999px`) for compact status/filter chips.
- **Index code plates:** Structured `6px` corners (`--m-radius-badge`) so codes visually distinguish from rounded action pills.
- **Floating dock:** `20px` outer capsule enclosing `14px` active tab pills.
- **Bottom sheets:** `20px 20px 0 0` top corners with a centered `40px × 4px` drag handle inside a `44px`-tall grabber hit zone.

## Components

### Floating Bottom Capsule Dock
Persistent thumb-zone project switcher supporting 3, 4, or 5 views (`Overview`, `Progress`, `Update`, `Manpower`, `Materials`) in one equal-width row (`grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr)`).
- **Surface:** Frosted white (`rgb(255 255 255 / 0.94)`, `blur(16px)`), `1px solid var(--m-line-strong)`, `20px` radius, floating `8px + safe-bottom` from the bottom edge.
- **States:** Inactive tabs in Drafting Slate; active tab (`aria-current="page"`) gains a Blueprint Cobalt wash pill (`#eff4ff`) and Cobalt Ink icon/label; `:active` compresses gently to `scale(0.96)` over `100ms`.

### Drafting Top Bar
Sticky `48px + safe-top` frosted drafting-linen header (`rgb(243 245 248 / 0.92)`) with `1px` hairline bottom border, `44×44px` Back/Search/Sync/Settings controls, and an expandable white inset search pill (`16px` input, Escape-to-close).

### Project & Activity Ledger Cards
Pure white single-surface cards (`14px` radius) pairing a left monospaced index badge (`BP03`, `1.6.1`), title and secondary metadata, right-locked tabular percentage, and a calibrated `3px` quarter-ticked progress rail.

### One-Handed Update Cards & Floating Confirm Bar
Compact virtualized editing cards (keeping `>= 3` cards visible in an `844px` viewport) combining a `16px` decimal input (focus-selects for instant overwrite, `enterKeyHint="next"`), one-tap `+5`, `+10`, and `100%` Blueprint Cobalt step pills (`44×34px`), and an inline Remark toggle with explicit `Done` button—paired with an elevated floating confirm capsule above the dock.

### Touch Bottom Sheets & Lightbox
Drag-dismissible white bottom sheets (`20px 20px 0 0`) with a sticky header, centered `40×4px` grabber pill inside a `44px` touch strip, and an always-reachable `44×44px` Close button on both `medium` and `large` detents. Material site photos open in a fullscreen obsidian lightbox with a `44×44px` safe-area close button and bottom caption.

## Do's and Don'ts

### Do:
- **Do** keep every mobile token override and layout change strictly scoped below `768px` (or behind `usePhone()`) so desktop and tablet layouts stay untouched.
- **Do** gate every `:hover` rule behind `@media (hover: hover) and (pointer: fine)` and pair it with tactile `:active` press feedback for touch screens.
- **Do** keep every interactive control at `>= 44px` major dimension (`>= 32px` minor for compact inline pills) and every coarse-pointer text/number input at `>= 16px` font size.
- **Do** preserve `prefers-reduced-motion: reduce` and `prefers-contrast: more` across all docks, cards, badges, and sheets.

### Don't:
- **Don't** disable pinch zoom (`user-scalable=no` or `maximum-scale=1`); prevent iOS input zoom with `16px+` input font sizing instead.
- **Don't** nest cards inside cards, add eyebrow kickers above headings, or render nested vertical scroll containers inside mobile `<main>`.
- **Don't** hardcode fixed column counts on `.tabbar` or drop horizontal desktop tables onto `320–430px` portrait screens.
- **Don't** put `user-select: none` on `body` (keep content selectable; restrict `user-select: none` to interactive controls only).
