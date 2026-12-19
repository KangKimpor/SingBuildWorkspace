---
version: 1
slug: "src-styles-phone-css"
primary_target: "src/styles/phone.css"
related_targets: ["src/shell/PhoneTopBar.tsx","src/shell/TabBar.tsx","src/nbc/mobile/mobile.css","src/mat/phone-materials.css","src/site/site.css"]
---

# Mobile Portrait Workspace — Surface Brief

- **Scope:** All portrait phone surfaces (`< 768px`, `320–430px` primary viewport) across Shell (`PhoneTopBar`, `TabBar`, `Overlays`/`BottomSheet`, `AppShell`), Projects Home (`PhoneProjects`), Project Overview (`Overview`, `Trend`, `HandlerTable`), Project Progress (`PhoneProgress`, `ActivitySheet`), Update Progress (`PhoneUpdate`, `ConfirmSheet`), Material List (`PhoneMaterials`, `MatSyncBanner`), Site Tracker (`SiteOverview`, `SiteProgress`, `SiteManpower`, `SiteWeekDial`), and Settings (`Settings`, `AccountSettings`). Desktop and tablet (`>= 768px`) remain strictly untouched.
- **Visitor mode:** Operate
- **Audience & Job:** `@singbuild.com` field engineers, site managers, procurement coordinators, and project managers scanning BOQ progress, drilling down to floors/rooms/materials, and submitting weekly updates or site photos one-handed on portrait phones in bright daylight or site offices.
- **Constraints:** Authentic Apple Liquid Glass on floating chrome and interactive controls over crisp high-legibility data surfaces; preserve all data contracts, URLs, calculation/draft stores, offline queues, WCAG AA contrast (`>= 4.5:1` body, `>= 3:1` UI), `>= 44px` touch targets, `16px+` coarse-pointer inputs, safe-area insets, `100dvh`, `prefers-reduced-transparency` / `prefers-reduced-motion` / `prefers-contrast: more` fallbacks, zero desktop regressions, and zero extra Supabase egress.

## Direction contract

THESIS: SingBuild Mobile adopts **iOS 27 Liquid Glass** for portrait one-handed construction operations — replacing flat opaque bars and sharp technical chrome with buoyant, specular translucent glass navigation chrome, concentric capsule controls, and luminous floating sheets suspended above razor-sharp daylight data surfaces.

OWN-WORLD: Soft luminous daylight silver-ice ground (`#eef2f7` with a gentle cool sky-ambient top gradient so floating glass refracts real tone) paired with crisp opaque/lightly-luminous white data sheets (`#ffffff`, `20px` concentric corners, subtle top specular highlight), deep Apple obsidian graphite ink (`#111827`), cool slate secondary ink (`#4b5563` / `#5b6474`), and **Liquid System Blue** (`#0071e3` tinted glass fill, `#0058c7` vibrant high-contrast ink, `rgb(0 113 227 / 0.12)` active lens wash) reserved for active navigation lenses, primary tinted-glass CTAs, and live progress/change marks, with semantic Apple emerald (`#157347`), amber (`#9a4a06`), and vermilion (`#c82820`) strictly for data states. Floating chrome layers (top bar, floating capsule dock, bottom sheets, confirm bar, Week Dial, filter & step capsules) carry authentic multi-layer Liquid Glass: milky translucent body (`rgb(255 255 255 / 0.72–0.88)`), `backdrop-filter: blur(20–28px) saturate(190%)`, crisp bright top-left specular inner rim (`inset 0 1px 0.5px rgb(255 255 255 / 0.95)`), tinted bottom thickness edge, and soft ambient contact shadows—never stacking light glass on light glass. Signature move: **Floating Liquid Glass Capsule Dock & Specular Control Layer** — a concentric `28px` floating translucent glass dock enclosing a luminous `22px` tinted active lens pill, paired with circular glass header buttons, floating glass confirm capsules, and `28px`-radius frosted bottom sheets.

STORY: Opening SingBuild on a portrait phone, staff see crisp white project sheets floating cleanly on a cool luminous canvas beneath a frosted Liquid Glass header; tapping a project glides into a workspace anchored by the buoyant Liquid Glass capsule dock where every floating bar, filter capsule, quick-step pill, Week Dial, and bottom sheet refracts content smoothly underneath while keeping BOQ percentages, WBS codes, and material statuses effortlessly readable in bright daylight.

FIRST VIEWPORT: On 390×844 portrait phones, a translucent frosted Liquid Glass top bar (`48px + safe-top`) with circular specular glass icon controls and a soft scroll-edge mist sits above a crisp week strip and concentric `20px` white data sheets (project cards with tinted-glass BP capsules and 4px luminous progress tracks, 2×2 hairline KPI strips, or WBS/material rows with right-locked tabular numerals); inside any multi-view project, a floating `28px` Liquid Glass capsule dock floats `8px + safe-bottom` above the home indicator with a `22px` tinted-glass active lens pill and 48px thumb targets. Primary actions (`Confirm update`, `Continue`, `Update in Update Progress`) render as luminous tinted-glass capsules in the thumb zone.

FORM: iOS 27 Liquid Glass (pinned; seed: none (pinned) — "refine the entire uxui into a more iOS 27 Liquid Glass design", portrait mobile `< 768px` only, authentic floating chrome & controls over crisp high-contrast data surfaces).

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
