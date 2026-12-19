# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Field and office staff at SingBuild (`@singbuild.com` Google Workspace accounts): project engineers, site managers, procurement coordinators, and project managers who track construction progress, weekly updates, manpower, and materials on desktop, tablet, and portrait phones (on-site and at desks).

## Product Purpose

SingBuild Workspace replaces fragmented 50–90 MB Excel workbooks with one live, offline-resilient operations workspace for tracking BOQ construction progress (NBC BP02, BP03, BP04), Site Tracker direct editing & manpower, and Material Lists (ID & MEP materials, including material-only projects like Chamkarmon Mixed Use Building). Success means staff can scan project status, drill down to any floor/room/activity or material, and submit accurate weekly updates or site photos quickly without errors or data loss.

## Positioning

A domain-specific construction operations PWA tuned directly to SingBuild's real BOQ hierarchies (up to 16,500+ activities per project), weekly Sunday–Saturday reporting cutoffs, multi-handler progress rollups, and procurement/PM material remark trails — operating cleanly within Supabase Free Plan egress limits and spotty on-site connectivity.

## Operating Context

- **Weekly cadence:** Sunday 00:00 to Saturday 24:00 Cambodia time (`Asia/Phnom_Penh`), with Friday 11:59 PM reporting deadlines.
- **On-site & portrait phone use:** One-handed portrait usage (`320–430px` phones, `< 768px` breakpoint), bright jobsite lighting, intermittent connectivity (offline queue for Material List edits & site photos, local recovery for workspace writes).
- **Desktop/tablet parity:** Desktop and tablet (`>= 768px`) maintain their established Apple Operate-mode workspace; mobile (`< 768px`) ships dedicated phone views over the same data, calculations, URLs, and stores.

## Capabilities and Constraints

- **Core mobile workflows:**
  - Projects home (`/projects-progress`): BOQ progress projects, Site Tracker projects, and Material-only projects.
  - Project Overview (`/projects-progress/:id/overview`): KPI snapshot, S-curve progress trend (chart/table), handler contributions, floor/work-area completion breakdown, and Site Overview.
  - Project Progress (`/projects-progress/:id/activities`): hierarchical drill-down (floor → room/zone → trade → activity), search, filters, activity detail sheet, and Site Progress.
  - Update Progress (`/projects-progress/:id/update`): handler selection gate, floor chips, virtualized activity editing cards (0–100% + remarks), and confirmation flow.
  - Site Tracker Manpower (`/projects-progress/:id/manpower`): daily/weekly manpower tracking.
  - Material List (`/projects-progress/:id/materials`): section-grouped materials, quick filters (Late, Review, Changed), search, status/quantity/photo/remark detail sheet, and offline sync banner.
  - Settings & Auth (`/settings/account`, signed-out `AuthGate`): `@singbuild.com` Google-only sign-in, sync status/reconnect, backup download.
- **Technical constraints:** React + Vite + React Router + Zustand + Radix + PWA (`vite-plugin-pwa`); desktop/tablet (`>= 768px`) visual system and behavior must remain completely untouched; zero new Supabase schema changes or extra egress; WCAG AA contrast and full keyboard/a11y/E2E compatibility; no disabling viewport zoom.

## Brand Commitments

- Brand name: **SingBuild Workspace** (SingBuild wordmark & symbol under `public/brand/`).
- Scope: Internal `@singbuild.com` staff only; no unverified claims, marketing fluff, or decorative gamification.

## Evidence on Hand

- Live codebase, fixtures, and real-project structures in `src/nbc/`, `src/mat/`, `src/site/`, `src/shell/`, and `e2e/` (`phone.spec.ts`, `mobile-spacing.spec.ts`).
- Architectural and UX decision log in `docs/DECISIONS.md` (D-03 through D-146+).

## Product Principles

1. **Thumb-first, zero-hesitation field operation:** Every primary phone control sits in effortless reach with immediate tactile feedback and clear hierarchy.
2. **Real data clarity over chrome:** Construction percentages, plan gaps, deadlines, and material statuses are scannable in one glance under bright light.
3. **Resilient under real jobsite conditions:** Offline queuing, safe-area awareness, 16px+ inputs without iOS zoom traps, and fast virtualized scrolling at BOQ scale.
4. **Strict desktop/tablet isolation:** Mobile visual-world and ergonomic improvements live cleanly below `768px` without regressing desktop/tablet views.

## Accessibility & Inclusion

- WCAG AA contrast (minimum 4.5:1 body text, 3:1 UI/icons), verified with axe-core in Chromium and WebKit.
- Touch targets >= 44x44px, `prefers-reduced-motion` and `prefers-contrast: more` support, never disabling pinch zoom.
