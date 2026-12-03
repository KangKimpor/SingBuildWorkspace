# NBC BP02 progress tracker

## 3 December 2026 - Door Installation D5 and D5A under Chhorvaon (D-121)

Guestroom **Door Installation** tasks **D5** (`Install Door D5`, 6 cells across Floors 13, 14, 19, 20) and **D5A** (`Install Door D5A`, 14 cells across Floors 13–18 and 23) move from Kheng to **Chhorvaon** (20 cells total; Door Installation handler counts become Chhorvaon 298, Kheng 439). **Handlers: D2, D3, D5 and D5A are Chhorvaon's, every other door is Kheng's.** No weights or percentages change. Migration `20261203034000_nbc_bp02_door_d5_d5a_chhorvaon` (applied to production on 3 December 2026; also clears reassigned cells from any non-Chhorvaon open drafts and refreshes the two editable weeks' summary contributions); `scripts/nbc-bp02-report-extract.py` updated to match.

## 2 December 2026 - Weekly 69: Door Installation by door type (D-109)

`2. & 5. BP-02 Weekly 69 - 29 Nov - 05 Dec 2026.xlsx` replaces the guestroom Door Installation tasks of Floors 13-23 (Door Frame, Swing Door, Glass Sliding Door, Glass Shower Screen) with one task per door type: **D1, D1A, D2, D3, D4, D5, D5A, D6, D7, D8, D9**, each on the rooms that have it. **Handlers: D2 and D3 are Chhorvaon's, every other door is Kheng's.** 74 cells were added at 0% (D1A, D5, D5A, D6, D7, D8, D9) and 70 removed (Swing Door in 67 rooms, Glass Shower Screen in 2, Glass Sliding Door in 1); every other task, weight and percentage already matched. 15,287 editable leaves; the 22 November week recomputes to 87.07525%, the report's figure. Migration `20261202020000_nbc_bp02_weekly69_doors` (applied to production on 2 December 2026; backups `kw_private.nbc_bp02_bk_20261202_wk69_*`). Rebuild the dataset with `python scripts/nbc-bp02-report-extract.py REPORT.xlsx`.

## 30 November 2026 - Floor 13 SK1-1318 back as a zero-weight room (D-95)

Floor 13 room **SK1-1318** (removed in Weekly 63) has nine editable guestroom cells again: Final Ceiling Decoration 100%, Door Frame 100%, Swing Door (D4) 100%, Glass Sliding Door 0%, Glass Shower Screen 0%, Wardrobe/Mini Bar 85%, Loose Furniture 0%, Decorative Lighting 0% and Drapery 10%. Every other cell (Carpet & Rug included: the room has no carpet scope, its cell was dropped by `20261130085437_nbc_bp02_sk1_1318_no_carpet`) and the MEP column stay N/A. The cells weigh 0, so the room changes no task, group, floor or project figure. This matches the client's report with `'F13 (ID)'!W7` left at 0: overall stays 87.0605% and Floor 13 stays 83.3308%. Migrations `20261130084249_nbc_bp02_restore_sk1_1318` and `20261130084542_nbc_bp02_sk1_1318_unweighted` were applied to production on 30 November 2026. The tracker export prints the room but leaves it out of averages. Use `.private/nbc-bp02-weekly/2. & 5. BP-02 Weekly 65 - 22 Nov - 28 Nov 2026 (SK1-1318).xlsx` (the Weekly 65 report with the room's cells filled in) as the base for **Update my weekly report**, so the room's values are written too.

## 21 November 2026 - Weekly 64 finalized (`P.sum!G18` formula fix, labels, S-curve plan) (D-46)

Finalized `2. & 5. BP-02 Weekly 64 - 15 Nov - 21 Nov 2026.xlsx` (after restoring `P.sum!G18` Floor 23 Decorative Lighting from hardcoded `0.6` to `='F23 (ID)'!C39`, `43.08%`, bringing `P.sum!E18` to `39.38%`). All 15,274 editable leaves, weights, N/A cells, room progress values, and the `2026-11-15` summary (`86.413064%`) already matched the workbook bit-for-bit (`P.sum!E7` delta `2.22e-16`), because the app always computes Floor 23 Decorative Lighting from the 13 room leaves rather than from `P.sum`. Migration `20261121053500_nbc_bp02_weekly64_labels` (applied to production on 21 November 2026) aligns the remaining 102 non-leaf labels (3 task wording diffs on Floor 13 MEP and Floor 17 ID + 99 MEP subsystem headings to Title Case) and refreshes `kw_projects.progress` for `nbc-bp02` (`0.858635` → `0.864131`). `BP02_PLAN` in `src/nbc/plan.ts` updated to Weekly 64 (`SC(p)!B52:BI52`, through `2026-11-21`). Local full-size test fixture `.private/nbc-bp02-weekly/initial.json` regenerated from the finalized workbook.

## 19 November 2026 - Weekly 64: the corridor no longer counts toward MEP (D-41)

`2. & 5. BP-02 Weekly 64 - 15 Nov - 21 Nov 2026.xlsx` changes the `<n>F(MEP)` sheets only: a task's floor figure is `AVERAGE(E:last room) * D` (it ran to the CRD column before). Nothing else moved: the ID sheets, `P.sum` and the 50/5/45 weights are as in Weekly 63, and the two room-type sheets became one (*ID & MEP Room Type Progress*). The corridor cell is still on the sheet, so it stays an editable activity at weight 0; the other cells of its task share the weight (220 tasks, 4,720 leaves). Overall with the app's percentages 85.8635 % (85.2759 % before), report 85.46249 % on its own values. Migration `20261119083053_nbc_bp02_weekly64_mep_corridor` (applied to production on 19 November 2026; backups `kw_private.*_bk_20261119_*`). The tracker export averages MEP tasks over the rooms only. Rebuild the dataset with `python scripts/nbc-bp02-report-extract.py REPORT.xlsx`.

## 12 November 2026 - Weekly 63 structure and formulas

`2. & 5. BP-02 Weekly 63 - 08 Nov - 14 Nov 2026.xlsx` reworked the report. Before the change the database matched Weekly 62 cell for cell (leaf counts and room sets per floor and section, compared by hash). Applied by migration `20261112052435_nbc_bp02_weekly63_structure` (D-28); **every percentage the team entered was kept** (0 progress values changed).

- **Overall formula.** `P.sum!E7` is now 50% Guestroom + 5% Corridor + 45% MEP over the whole project. Guestroom and MEP weigh each floor by its room count (`'F<n> (ID)'!D6`: 13, 20, 19, 21, 21, 22 × 5, 21 = 225 rooms); the corridor weighs the 11 floors equally. Floors no longer weigh 1/11 each. A floor's own figure (`P.sum!G7:Q7`) is still 50/5/45 of its sections.
- **Guestroom.** Room weights are explicit (row 7, `1/n`, 0 for an N/A room); a group averages the rooms that have it; a room's tasks are renormalised over the ones it has (N/A drops out).
- **Removed.** Corridor Door Installation: *Install Glass Sliding Door* and *Install Double Door Leave Glass* (all floors; the three remaining tasks weigh 45/45/10). Floor 13 room **SK1-1318** (N/A everywhere). Floor 21 room **CST3-2120** (the ID sheet merges it with PS-2119 into **PS-ST3-2119**; the MEP sheet drops its column). 112 leaves and 22 tasks in all; their entries were removed from stored submissions.
- **Renamed.** *Final Ceiling Decoration by Waterproof Paint* → *Final Ceiling Decoration* (guestroom and corridor); corridor *Install Carpet & Rug Including all Underlay and Accessories* → *Install Wall to Wall Carpet*; Floor 21 PS-2119 → PS-ST3-2119 (ID and MEP leaves; the report's MEP sheet still prints PS-2119, which **Update my weekly report** now finds by unit number).
- **Weights.** Corridor Floor Finishes 60/10/30; per-floor group and task weights as printed. `globalWeight` carries the project-wide weighting and `relativeWeight` the floor-level one, so the project figure and every floor, section and group row equal the report's formulas. Checked against the report's own values: overall 84.88027% and all 11 floor figures to within 1e-15.

Result: 16,550 activities, 15,274 editable. Overall with the app's percentages 85.2759% (84.9037% under the Weekly 62 formulas). Summaries for the weeks of 2 and 9 November were recomputed with the new weights (84.8576% and 85.2759%). Backups: `kw_private.nbc_bp02_bk_20261112_wk63_*` (14 MB; drop once the team has confirmed the week).

**Exports (same day).** The tracker workbook export now follows the Weekly 63 formulas, so its Overall equals the app and the client report (84.880 % on the report's own values, checked to 1e-9 against the full Weekly 63 dataset): Guestroom and MEP weigh each floor by its guestroom count (a new *Guestrooms* row on Overall Progress), the corridor weighs floors equally, the project figure is 50 / 5 / 45 % of the three sections, a room scores the tasks and groups it has (blanks drop out and the rest are re-weighted), and a group's floor figure averages the rooms that have it. Guestroom task weights (column C) are the report's E, recovered from the leaves. **Update my weekly report** now also relabels the guestroom task the report prints as *Install Single Leaf* to the app's *Install Swing Door (D4)* (label text only, 11 ID sheets). `python scripts/nbc-bp02-report-extract.py REPORT.xlsx` rebuilds the full dataset from a weekly report into `.private/nbc-bp02-weekly/` for the export checks.

Not changed: other task names that differed between the app and the report before Weekly 63 (Floor 13's MEP *Installation DB & Cable Tray*, Floor 17's *Bedhead, Wardrobe…*). Corridor *Install Single Leaf and Double Door Leaves* keeps its name.

## 7 November 2026 - report formulas applied to the ID weights

The updated report scores each guestroom room on its own (tasks that are N/A in the room drop out and the rest are re-weighted), averages the rooms equally per section, then weighs the sections; the corridor uses its own section weights (5 / 15 / 20 / 20 / 25 / 15 %, tasks 50/50, 25 x 4, 60/20/20, 20 x 5). The app now uses those weights: 187 section and 429 task weights set per floor from the report and the weights of all 5,209 ID leaves recomputed with the same rule. No percentage changed. Overall progress is 84.4539 %, equal to the report's Overall evaluated on the same percentages (was 84.66 %; the corridor sections used to weigh 1/6 each, which accounted for the 0.21-point gap). Group rows in the Activities tree still roll up task by task, so a floor's guestroom row can differ slightly from the report's floor figure; the Overall is exact. Backups: `kw_private.nbc_bp02_bk_*_weights`.

## Updating the client's weekly report from the app (6 November 2026)

**Export XLSX → Update my weekly report** takes the weekly report workbook you choose on your computer (nothing is uploaded or stored) and writes the app's percentages into the constant percentage cells of its ID and MEP sheets (BP02: every `F<n> (ID)` and `<n>F(MEP)` sheet). Formulas, labels, weights, styles and all other sheets are copied unchanged and the file is flagged to recalculate when Excel opens it. Rows are matched in order and the export refuses a report whose task rows do not line up with the project. `src/nbc/export/reportPatch.ts`; the tracker workbook is still available in the same dialog.

## 6 November 2026 - weekly report 60 (1-7 November) applied

ID progress was kept as entered in the app. From `2. & 5. BP-02 Weekly 60 - 01 Nov - 07 Nov 2026.xlsx`: 192 MEP room cells changed (134 up, 58 down; Tola's confirmed 2 November update changed to match, history entry per cell); guestroom *Door Installation* tasks now weigh 25 % each (Glass Sliding Door was 1/13 of the group); floor 23 corridor (CRD) gains the five Guest Room Management System tasks (+5 leaves, 15,159 editable); groups, weights, the week's summary and the project figure follow. All 11 floors' MEP figures equal the report's to 5 decimals; overall is 84.60 %. Backups: `kw_private.nbc_bp02_bk_*_report`. HC(T)-1301 and HC(K)-1401 exist in the app but not in the report's ID sheets; they were left as they are.

## Glass Sliding Door in CSK1A / SK1A rooms (6 November 2026)

The BOQ workbook now scores Install Glass Sliding Door for the CSK1A rooms (`CSK1A-2114`, `CSK1A-2214`) and the SK1A rooms on Floors 13–20: each Floor sheet links that room's cell to a new 0% input on the Chhorvaon tab. The workbook's figures do not move (the Door Installation roll-up already counted the blank cell as 0 at its fixed weight). The extractor adds 10 editable leaves (one per room, 16,442 → 16,452 nodes). They are numbered after the room's existing leaves (`LATE_SCOPE`), so no existing activity id changes and drafts stay attached to the right rooms; overall progress is unchanged (84.2261%) and Floor 22/21 move by 0.0125 points or less. **Not applied to the database:** run the stage files and `apply.sql` from `scripts/nbc-area-baseline-sql.py nbc-bp02`, which also replaces the week's submissions.

## Stored row size (6 November 2026)

`scripts/nbc-bp02-rooms-extract.py` now writes BP02 rows the way BP03/BP04 are stored: fields that hold their default (`description`, `sourceWeekly`, `duration`, `boqValue`, `schedule`, `sourcePrevious`) are left out and `src/nbc/normalize.ts` restores them when the app reads a row. The extractor checks that every row round-trips exactly. The table's required keys are still added by `apply.sql`. Estimated stored size falls from about 8.9 MB to 6.8 MB (about 23%), which is what a first-time or reset device downloads from Supabase. **Not applied to the database yet:** it changes every row's `updated_at`, so every device would download BP02 once more. Apply it with the next baseline import.

## 5 November 2026 — 1–7 November room workbook baseline

`NBC-BP02-Progress Tracking by BOQ-(1 November to 7 November).xlsx` is the BP02 baseline for percentages and formulas (Overall Progress → Floor 13–23 → six handler tabs; section weights 50/5/45, floors 1/11 each). `scripts/nbc-bp02-rooms-extract.py` now reads this layout: the corridor section (CRD column), the `=IF(Tola!x="","",Tola!x)` MEP links, and the per-row `AVERAGE(D:last)` ranges that can stop short of the CRD column. The extract reproduces the workbook exactly: overall 84.3175% (15,366 editable leaves, 16,664 nodes) and all 11 floors within 2e-16.

Apply with `python scripts/nbc-area-baseline-sql.py nbc-bp02 <private dir>`, then run the stage files and `apply.sql` with psql. It records the figures as the confirmed `2026-10-26` block and leaves `2026-11-02` open, as for the earlier BP02 baseline. The database step is not run from this repository.

## 3 November 2026 — new baseline workbook

`NBC_BP02_Progress_Tracking_by_BOQ_01_November_07_November_updated.xlsx` (SHA-256 `ceaa97da10c3b015929dca51f6c45d44360464a4420736565fd09b084b918c81`) is now the BP02 baseline for percentages, handlers, weights and the stored Excel template. The previous BP02 activities, submissions, summaries and template were replaced; the file's weekly block label was ignored and its values are recorded as the confirmed `2026-10-26` block (six handlers, previous = current, so no weekly change). Week `2026-11-02` is open with no submissions or drafts. BP03 and BP04 were not touched.

**Why the structure changed.** In the new workbook Tola has one MEP row per floor (his tab), while the Progress sheet repeats every MEP task under each room type and links each repeat by formula to that one row (5,471 repeats). The app keeps one activity per handler row, so BP02 now holds Tola's MEP once per floor under that floor, weighted by the sum of the rows that read it. Floor totals and the overall figure equal the workbook exactly (overall 81.3868%, the workbook's BOQ-weighted total in `Progress!P5`; its `N5` block-weighted 83.64% uses fixed 50/5/45 block weights that the app does not model). Room-type group percentages no longer include Tola's MEP. Chhorvaon's sanitary-ware tasks stay inside their room types.

Result: 5,521 activities (2,038 parents, 3,483 editable leaves). Handlers: Sitha 628 · Lychhinh 650 · Chhorvaon 357 · Srun 487 · Kheng 888 · Tola 473. BOQ total USD 4,985,118.99. This is 3,562 fewer rows than before, which also reduces sync size.

**Export.** The stored workbook keeps its own roll-up formulas. The export updates each handler row in place (Chhorvaon's older `.14.3.1` keys are matched), rewrites the handler links of every repeated Progress MEP row to the shared Tola row (also after a reassignment), refreshes floor figures and leaves the template's roll-ups to recalculate on opening. Validation compares leaf global weights; for Tola rows it compares the sum of the Progress rows that read them. Room-group relative weights are not compared because they intentionally differ.

**Database.** No schema migration was needed (all migrations through `20261104091000_nbc_vuth_handler` were already live). A guarded single transaction (`scripts/nbc-bp02-baseline-sql.py` → private `.private/nbc-bp02/sql/`) staged the data, copied the old BP02 rows to `kw_private.nbc_bp02_bk_*_20261103_162856`, replaced activities/template/submissions/summaries and verified counts, the editable rule, the template hash and the overall figure before committing. BP02 has 5,521 activities, 6 confirmed `2026-10-26` submissions and summaries for `2026-10-26` and `2026-11-02`; BP03 (790) and BP04 (382) are unchanged.

Regenerate private files with:

```powershell
python scripts/nbc-bp02-extract.py 'C:/path/NBC_BP02_Progress_Tracking_by_BOQ_01_November_07_November_updated.xlsx'
```

The extractor verifies the workbook's own links (each Progress leaf's formula, value and handler row), every floor against the workbook, total weight, BOQ total and the overall figure.

## Earlier setup (30 October 2026)

NBC BP02 – Pan Pacific Hotel (guestrooms and corridor/lift lobby, L13–L23) was added with project ID `nbc-bp02` and activity IDs `nbc-bp02:<WBS>`. It reuses the shared BOQ workflow (Overview, Project Progress, Update Progress, autosave, history, Excel export). BP02 has its own plan (`BP02_PLAN`) from the weekly report: contract dates 1 Sep 2025 – 20 Jun 2026 and 57 projected points (`SC(p)!B52:BF52`, `B55:BF55`), with a 0% anchor on the commencement date. Very large local workspaces fall back to the IndexedDB snapshot instead of failing a localStorage save.

## Verification

Unit tests (`src/nbc/projects.test.ts`, private BP02 tests) reconcile every node, weight, the BOQ total, the export totals after an edit, and the export hierarchy/floor code after a handler reassignment. `e2e/nbc-bp02.spec.ts` covers the browser journey. Not run after the rebuild: the disposable PostgreSQL check and WebKit.
