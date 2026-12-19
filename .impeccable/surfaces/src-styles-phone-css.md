---
version: 1
slug: "src-styles-phone-css"
primary_target: "src/styles/phone.css"
related_targets: ["src/shell/PhoneTopBar.tsx","src/shell/TabBar.tsx","src/nbc/mobile/mobile.css","src/mat/phone-materials.css","src/site/site.css"]
---

# Mobile Portrait Workspace — Surface Brief

- **Scope:** All portrait phone surfaces (`< 768px`, `320–430px` primary viewport) across Shell (`PhoneTopBar`, `TabBar`, `Overlays`/`BottomSheet`, `AppShell`), Projects Home (`PhoneProjects`), Project Overview (`Overview`, `Trend`, `HandlerTable`), Project Progress (`PhoneProgress`), Update Progress (`PhoneUpdate`), Material List (`PhoneMaterials`, `MatSyncBanner`), Site Tracker (`SiteOverview`, `SiteProgress`, `SiteManpower`, `SiteWeekDial`), and Settings (`Settings`, `AccountSettings`). Desktop and tablet (`>= 768px`) remain strictly untouched.
- **Visitor mode:** Operate
- **Audience & Job:** `@singbuild.com` field engineers, site managers, procurement coordinators, and project managers scanning BOQ progress, drilling down to floors/rooms/materials, and submitting weekly updates or site photos one-handed on portrait phones in bright daylight or site offices.
- **Constraints:** Preserve all data contracts, URLs, calculation/draft stores, offline queues, WCAG AA contrast (`>= 4.5:1` body, `>= 3:1` UI), `>= 44x44px` touch targets, `16px+` coarse-pointer inputs, safe-area insets, `100dvh`, zero desktop regressions, and zero extra Supabase egress.

## Direction contract

THESIS: SingBuild Mobile is an **Architectural Drafting Ledger** for portrait one-handed field operation — refusing generic iOS gray grouped-card clutter and cramped desktop-shrunk chrome in favor of razor-sharp hairline-divided ledger surfaces, structural index tags (`BP02`, `13F`, `PA-04`), and thumb-zone controls that disappear into the job.

OWN-WORLD: Glare-cutting drafting-linen ground (`#f3f5f8`) and cool slate tint (`#eaedf2`) paired with pure architectural white work sheets (`#ffffff`), deep structural graphite ink (`#101828`), muted drafting slate (`#475467` / `#667085`), measured 1px hairline dividers (`rgba(16, 24, 40, 0.09)`), and **Blueprint Cobalt** (`#1d4ed8` / `#1e40af` ink, `#eff4ff` active wash) reserved strictly for active navigation, primary actions, and changed-this-week indicators, with semantic emerald (`#157347`), amber (`#b45309`), and signal vermilion (`#c82820`) for real progress/deadline states. One crisp neo-grotesque sans (`Inter` variable + system UI stack) with strict `tabular-nums`, optical tracking (`-0.025em` numerals, `0` body), and disciplined 8px spatial rhythm. Signature move: **Blueprint Index & Precision Ledger Rail** — every project, floor, and material leads with a compact architectural code mark (`BP02`, `13F`, `PA-04`) paired with a calibrated 3px precision progress rail, right-locked tabular percentage margin, and a tactile floating bottom capsule navigation dock + thumb-anchored action trays and pull-sheets.

STORY: Opening the app on a portrait phone, staff immediately read every active project's package code, completion %, plan variance, and weekly cutoff without scrolling past chrome; one thumb tap enters a project where a grounded floating bottom capsule dock switches cleanly between Overview, Progress, Update, Manpower, and Materials; bottom sheets and thumb-anchored steppers/quick-actions let engineers update percentages, add remarks, or snap site photos in seconds with zero accidental zoom, sticky hover, or top-of-screen stretching.

FIRST VIEWPORT: On 390x844 portrait phones, a crisp 52px + safe-area hairline header carries the screen title (or compact back button + package title) and minimal right-aligned utility icons (search, error-only/compact sync indicator, settings); immediately below sits a tight status/week summary strip and the single-surface hairline-divided ledger of projects (or KPIs / drill-down rows / update cards / material rows) with bold right-locked tabular numerals and 3px precision rails; inside any multi-view project, a floating white-and-hairline bottom capsule dock sits safely above the home indicator with blueprint-cobalt active pill indicator and 48px thumb targets. Primary actions (Confirm update, Start update, Export/Filter, Save material) anchor cleanly in the bottom thumb zone above the dock or inside tall safe-area bottom sheets.

FORM: Architectural Drafting Ledger (Impeccable's Pick, position #1 of 7 grounded candidates, selected by user over rolled lead Limestone & Bronze Field Board; seed:b6dc5581efad091e).

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
