import { memo, useCallback, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, DragEvent, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useVirtualizer } from '@tanstack/react-virtual'
import * as Dialog from '@radix-ui/react-dialog'
import { animate, motion, useMotionValue } from 'motion/react'
import type { AnimationPlaybackControls } from 'motion/react'
import { Activity, ArrowLeft, ArrowRight, Ban, CalendarDays, Check, ChevronDown, ChevronRight, ChevronsDown, ChevronsUp, ChevronUp, Copy, FileText, ImageIcon, ImagePlus, Lock, Maximize2, Minimize2, Plus, RotateCcw, Search, ShoppingCart, SwatchBook, Trash2, Truck, Undo2, X } from '@/components/icons'
import { useMotionReduced } from '@/motion/hooks'
import { describeLog, logCategory, logDiffs, revertDiffs } from './activity'
import { AddMaterialDialog } from './AddMaterialDialog'
import { DeleteDialog } from './DeleteDialog'
import type { MatResetItemWeekResult, NewMatItemInput, NewMatSectionInput } from './api'
import { ChangedChip } from '@/components/ChangedChip'
import { HandlerSelect } from './HandlerSelect'
import { deleteMatImages, isStorageRef, MAX_IMAGES_PER_SET, uploadMatImage, useMatImageSrc } from './images'
import { canonicalOwners, ownerKey, ownerList, ownerName } from './owners'
import type { MatPicture } from './MatSourcePanel'
import { changedCells } from './changes'
import { codeOf, colPatchValue, effectiveCol, effectiveImages, effectiveMark, formatCol, imagesPatchValue, markPatchValue, MAX_LONG_TEXT, MAX_SHORT_TEXT, parseTextInput } from './formulas'
import type { OnFields, OnRemark } from './MatCells'
import { remarkKey } from './store'
import type { MatState } from './store'
import {
  ATTENTION, BATCH_STEPS, DONE, PROC_NONE, PROC_STAGES, STAGE, STAGES, SUB_STAGES, addDaysIso, batchProcStage, batchQty, batchStage,
  batchStagePatch, batchesOf, batchesPatch, cellPatch, cleanBatch, currentStone, days, effectivePatch, nextOf, onsitePatch, orderBase, procurementOf, procurementPatch,
  qtyOf, sampleSkipPatch, sectionTree, setBatchStep, snapshot, stagePatch, stageRecordedDate, stonesOf, storedBatches, submissionOf, submissionPatch, todayIso, withNewBatch,
} from './stage'
import type { AttentionId, BatchProcStage, DateTarget, MoveStage, NextStep, ProcStage, Qty, SectionInfo, SectionTree, StageId, Stone, SubStage } from './stage'
import type { Batch, CellKey, EditableColKey, FieldKey, FieldValue, ImageSet, MatItem, MatLog, Sheet, Team } from './types'

export { describeLog }

type Patch = Partial<Record<FieldKey, FieldValue>>
type Group = 'section' | 'stage' | 'owner' | 'none'
type PopType = 'sub' | 'proc' | 'stage-date' | 'next' | 'qty' | 'owner' | 'note' | 'group' | 'activity'
/** `field`: which quantity a `qty` popover edits. `team`: which team's note a `note` popover opens on. `batchId`: which batch a `proc` popover opens on. `targetStage`: target stage for a Board drop completion-date popover. */
interface PopOpts { field?: QtyField; team?: Team; batchId?: string; targetStage?: MoveStage; focus?: StepFocus }
/** The date box a status popover opens on: a step's plan date, or the actual date its plan is worked out from. */
interface StepFocus { key: string; actual?: boolean }
/** Where "Set plan date" in the Timeline column leads (D-113). */
interface PlanTarget { type: 'sub' | 'proc'; batchId?: string; batchIndex?: number; focus: StepFocus }
interface Pop extends PopOpts { type: PopType; id: string | null; anchor: HTMLElement }
interface UndoEntry { id: string; patch: Patch; log?: MatLog }
interface Toast { message: string; undo?: UndoEntry[]; key: number }
interface Note { team: Team; week: string; body: string; by?: string }

const NUM = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
const TEAM_LABEL: Record<Team, string> = { purchase: 'Purchase', pm: 'PM' }
const GROUPS: [Group, string][] = [['section', 'Section'], ['stage', 'Stage'], ['owner', 'Owner'], ['none', 'None']]
const realYear = (iso: string) => /^20\d\d-\d\d-\d\d$/.test(iso)
const text = (item: MatItem, key: EditableColKey) => formatCol(effectiveCol(item, key)).trim()
// One formatter each, plus string caches: scrolling mounts rows repeatedly over the same ~100 workbook dates (D-94).
const DAY_MONTH = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
const DAY_MONTH_YEAR = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const SHORT_DATE_CACHE = new Map<string, string>()
const FULL_DATE_CACHE = new Map<string, string>()
const asDate = (iso: string) => new Date(`${iso}T00:00:00`)
function shortDate(iso: string | null): string {
  if (!iso) return '—'
  let hit = SHORT_DATE_CACHE.get(iso)
  if (hit === undefined) { hit = DAY_MONTH.format(asDate(iso)); SHORT_DATE_CACHE.set(iso, hit) }
  return hit
}
function fullDate(iso: string): string {
  let hit = FULL_DATE_CACHE.get(iso)
  if (hit === undefined) { hit = DAY_MONTH_YEAR.format(asDate(iso)); FULL_DATE_CACHE.set(iso, hit) }
  return hit
}
let lastWeekFor = ''
let lastWeekVal = ''
function lastWeekOf(current: string): string {
  if (current !== lastWeekFor) { lastWeekFor = current; lastWeekVal = addDaysIso(current, -7) }
  return lastWeekVal
}
const WEEK_WINDOW_CACHE = new Map<string, string>()
/** "13 – 19 Dec": the seven-day window starting on a material week's Sunday, compact within one month and "29 Nov – 5 Dec" across months. */
function weekWindow(weekIso: string): string {
  if (!realYear(weekIso)) return weekIso
  let hit = WEEK_WINDOW_CACHE.get(weekIso)
  if (hit === undefined) {
    const endIso = addDaysIso(weekIso, 6)
    hit = weekIso.slice(0, 7) === endIso.slice(0, 7) ? `${Number(weekIso.slice(8, 10))} – ${shortDate(endIso)}`
      : weekIso.slice(0, 4) === endIso.slice(0, 4) ? `${shortDate(weekIso)} – ${shortDate(endIso)}`
      : `${fullDate(weekIso)} – ${fullDate(endIso)}`
    WEEK_WINDOW_CACHE.set(weekIso, hit)
  }
  return hit
}
/** "This week" or "Last week"; null for older weeks, which show their window alone. */
const weekRelative = (week: string, current: string, lastWeek = lastWeekOf(current)) =>
  week === current ? 'This week' : week === lastWeek ? 'Last week' : null
const weekName = (week: string, current: string, lastWeek = lastWeekOf(current)) =>
  weekRelative(week, current, lastWeek) ?? weekWindow(week)
/** "Last week · 8 – 14 Nov" or "22 – 28 Nov": the week's name with its window beside it. */
const weekWithWindow = (week: string, current: string, lastWeek = lastWeekOf(current)) => {
  const rel = weekRelative(week, current, lastWeek)
  return rel ? `${rel} · ${weekWindow(week)}` : weekWindow(week)
}
/** A past week's heading: relative name plus its window in faint type, or just the window for older weeks. */
function WeekLabel({ week, current, lastWeek }: { week: string; current: string; lastWeek?: string }) {
  const rel = weekRelative(week, current, lastWeek)
  if (!rel) return <>{weekWindow(week)}</>
  return <>{rel}<span className="mi-wk-win"> · {weekWindow(week)}</span></>
}
/** "just now", "5m ago", "3h ago", "2d ago", "3w ago". */
function ago(at: string, now = Date.now()) {
  const m = Math.round((now - Date.parse(at)) / 6e4)
  if (!Number.isFinite(m) || m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.round(h / 24)
  return d < 7 ? `${d}d ago` : `${Math.round(d / 7)}w ago`
}
/** Stages that record a completion date and prompt the user to choose when it happened (D-100). */
const DATED_STAGES: ReadonlySet<string> = new Set(['review', 'approved', 'ordered', 'production', 'waiting', 'shipping', 'onsite'])
const STAGE_DATE_PROMPT: Record<string, string> = {
  review: 'When was it submitted?',
  approved: 'When was it approved?',
  ordered: 'When was the order placed?',
  production: 'When did production start?',
  waiting: 'When did production finish?',
  shipping: 'When was it shipped?',
  onsite: 'When did it arrive on site?',
}
/** Rank order for detecting backward status switches (D-101). */
const PROC_RANK: Record<ProcStage, number> = { none: 0, ordered: 1, production: 2, waiting: 3, shipping: 4, partial: 5, onsite: 6 }
const STAGE_RANK: Record<StageId, number> = { notsub: 0, notreq: 0, review: 1, revise: 1, approved: 2, ordered: 3, production: 4, waiting: 5, shipping: 6, partial: 7, onsite: 8 }
function isSubBackward(from: SubStage, to: SubStage): boolean {
  if (from === to) return false
  if (from === 'approved') return true
  return (from === 'review' || from === 'revise') && (to === 'notsub' || to === 'notreq')
}
const isProcBackward = (from: ProcStage, to: ProcStage) => PROC_RANK[to] < PROC_RANK[from]
const isStageBackward = (from: StageId, to: StageId) => STAGE_RANK[to] < STAGE_RANK[from]
function subBackWarning(from: SubStage, to: SubStage): string {
  if (to === 'notsub') return 'Clears the recorded submission and approval dates.'
  if (to === 'notreq') return 'Marks submission as not required and clears any approval date.'
  if (from === 'approved') return 'Clears the recorded approval date.'
  return 'Moves submission back to an earlier stage.'
}
function procBackWarning(to: ProcStage): string {
  if (to === 'none') return 'Clears the order date, order quantity, and delivery progress.'
  return 'Clears dates and progress recorded for later procurement steps.'
}
function boardBackWarning(from: StageId, to: MoveStage): string {
  const toSub = (SUB_STAGES as readonly string[]).includes(to)
  const fromSub = (SUB_STAGES as readonly string[]).includes(from)
  if (toSub && !fromSub) return 'Clears order and delivery progress as well as later submission dates.'
  return toSub ? subBackWarning(from as SubStage, to as SubStage) : procBackWarning(to as ProcStage)
}
const SUFFIX = /^(jr|sr|ii|iii|iv|v)\.?$/i
/** "Christopher Alexander Montgomery III" gives CM, "Đặng Thị Ngọc Hân" ĐH, "Jo" J: first and last word, suffixes skipped, whole characters. */
export function initials(name: string) {
  const words = name.trim().split(/\s+/).filter((w) => w && !SUFFIX.test(w))
  const first = (w: string | undefined) => (w ? [...w][0] ?? '' : '')
  return (words.length > 1 ? first(words[0]) + first(words.at(-1)) : first(words[0])).toUpperCase() || '?'
}
const HUES = [211, 280, 340, 145, 30, 25, 245, 190]
const hue = (name: string) => HUES[[...ownerKey(name)].reduce((a, c) => a + c.charCodeAt(0), 0) % HUES.length]

function Avatar({ name, large }: { name: string | null; large?: boolean }) {
  if (!name) return <span className="mi-av" data-large={large || undefined} data-unknown aria-hidden="true">?</span>
  return <span className="mi-av" data-large={large || undefined} style={{ ['--h' as string]: hue(name) }} aria-hidden="true">{initials(name)}</span>
}
/** One symbol per stage, read left to right as the material moves (D-108): the submission as a document (blank, being
 * revised, approved), then the order, the factory, the packed box, the truck, and the box arriving and checked in.
 * They are coolicons line glyphs like every other icon in the app: one 2 px stroked path on a 24 grid, in currentColor. */
type ChipStage = StageId | 'none'
const DOC = 'M19 9L13 3H7C5.89543 3 5 3.89543 5 5V19C5 20.1046 5.89543 21 7 21H17C18.1046 21 19 20.1046 19 19V9ZM13 3V7C13 8.10457 13.8954 9 15 9H19'
const BOX = 'M4 8V18C4 19.1046 4.89543 20 6 20H18C19.1046 20 20 19.1046 20 18V8L19 6C18.3871 4.77427 17.6129 4 17 4H7C6.38713 4 5.61287 4.77427 5 6L4 8ZM20 8H4'
const GLYPH: Record<ChipStage, string> = {
  notsub: DOC,
  review: 'M12 7V12H17M3 12C3 16.9706 7.02944 21 12 21C16.9706 21 21 16.9706 21 12C21 7.02944 16.9706 3 12 3C7.02944 3 3 7.02944 3 12Z',
  revise: `${DOC}M9 18V16L13 12L15 14L11 18H9Z`,
  approved: `${DOC}M9 15L11 17L15 13`,
  notreq: 'M14 15L17 12L14 9M8 15L11 12L8 9M3 12C3 16.9706 7.02944 21 12 21C16.9706 21 21 16.9706 21 12C21 7.02944 16.9706 3 12 3C7.02944 3 3 7.02944 3 12Z',
  none: 'M20.8892 10.5921C21.0369 11.5249 21.0369 12.4751 20.8892 13.4079M19.2811 17.2901C18.726 18.0541 18.0541 18.726 17.2901 19.2811M13.4079 20.8892C12.4751 21.0369 11.5249 21.0369 10.5921 20.8892M6.70993 19.2811C5.94588 18.726 5.27396 18.0541 4.71885 17.2901M3.1108 13.4079C2.96307 12.4751 2.96307 11.5249 3.1108 10.5921M4.71885 6.70993C5.27396 5.94588 5.94588 5.27396 6.70993 4.71885M10.5921 3.1108C11.5249 2.96307 12.4751 2.96307 13.4079 3.1108M17.2901 4.71885C18.0541 5.27396 18.726 5.94588 19.2811 6.70993',
  ordered: 'M3 4C3.75188 4 4.54887 4.79699 5 6L8 14C8.45113 15.203 9.24812 16 10 16H17C17.8816 16 18.7061 15.1754 19 14L20 10C20.254 8.9841 19.7619 8 19 8H6M8 20C8 20.5523 8.44772 21 9 21C9.55228 21 10 20.5523 10 20C10 19.4477 9.55228 19 9 19C8.44772 19 8 19.4477 8 20ZM17 20C17 20.5523 17.4477 21 18 21C18.5523 21 19 20.5523 19 20C19 19.4477 18.5523 19 18 19C17.4477 19 17 19.4477 17 20Z',
  production: 'M3 21H21M5 21V5C5 3.89543 5.89543 3 7 3C8.10457 3 9 3.89543 9 5V12L14 9V12L19 9V21M8 16H8.01M12 16H12.01M16 16H16.01',
  waiting: BOX,
  shipping: 'M5 18C3.89543 18 3 17.1046 3 16M5 18C5 19.1046 5.89543 20 7 20C8.10457 20 9 19.1046 9 18M5 18C5 16.8954 5.89543 16 7 16C8.10457 16 9 16.8954 9 18M9 18H13M3 5H11C12.1046 5 13 5.89543 13 7V8M13 8V12M13 8H16C16.6403 8 17.3597 8.35971 18 9L20 11C20.6403 11.6403 21 12.3597 21 13V16C21 17.1046 20.1046 18 19 18M13 12V18M13 12H20M13 18H15M19 18C19 19.1046 18.1046 20 17 20C15.8954 20 15 19.1046 15 18M19 18C19 16.8954 18.1046 16 17 16C15.8954 16 15 16.8954 15 18M3 9H9M3 13H7',
  partial: `${BOX}M15 14L12 17L9 14M12 17V11`,
  onsite: `${BOX}M9 14L11 16L15 12`,
}
const stageLabel = (stage: ChipStage) => stage === 'none' ? PROC_NONE.label : STAGE[stage].label
function StageIcon({ stage, size = 16 }: { stage: ChipStage; size?: number }) {
  return <svg className="mi-sicon" data-stage={stage} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d={GLYPH[stage]}/></svg>
}
/** A stage as a capsule (D-102, D-108): a solid fill of the stage hue with the white line symbol and a white label. */
function StagePill({ stage, caret }: { stage: ChipStage; caret?: boolean }) {
  return <span className="mi-stage" data-stage={stage}><StageIcon stage={stage} size={19}/><span>{stageLabel(stage)}</span>{caret && <ChevronDown className="mi-caret" size={11} aria-hidden="true"/>}</span>
}

/** The words for a step's date: its own plan ("Planned"), the approval's 14 days ("Expected"), or a later step's plan ("Due"). */
const dueWord = (s: Stone) => s.plan ? s.planAt ? 'Planned' : 'Expected' : 'Due'
/** A step's state in the panel's words: "139d overdue", "Plan 2 Dec", "Expected 23 Nov", "No plan date", or the date it was reached. */
function stoneStatus(s: Stone, today: string): { text: string; tone?: 'late' | 'soon' | 'done' } {
  if (s.done) return { text: s.date ? shortDate(s.date) : 'Done', tone: 'done' }
  if (s.skipped) return { text: 'Not required' }
  if (!s.due) return { text: 'No plan date' }
  const diff = days(s.due, today), word = dueWord(s)
  if (diff < 0) return { text: `${-diff}d overdue · ${word.toLowerCase()} ${shortDate(s.due)}`, tone: 'late' }
  if (diff <= 14) return { text: `${diff ? `In ${diff}d` : 'Today'} · ${word.toLowerCase()} ${shortDate(s.due)}`, tone: 'soon' }
  return { text: `${word} ${shortDate(s.due)}` }
}
function StoneStatus({ stone, today }: { stone: Stone; today: string }) {
  const st = stoneStatus(stone, today)
  return <span className="mi-due" data-tone={st.tone}>{st.text}</span>
}
const stoneTitle = (s: Stone) => s.batch && s.batch.count > 1 ? `Batch ${s.batch.index + 1} · ${s.title}` : s.title
const stoneLine = (s: Stone, today: string) => `${stoneTitle(s)}: ${s.done ? s.date ? shortDate(s.date) : 'done' : s.skipped ? 'not required' : s.late ? `${-days(s.due, today)}d overdue` : s.due ? `${dueWord(s).toLowerCase()} ${shortDate(s.due)}` : 'no plan date'}`
/** The timeline's steps in their groups: Submission, Sample, Order, then one group per batch (D-89, D-90). */
function stoneGroups(stones: Stone[]): { key: string; stones: Stone[] }[] {
  const out: { key: string; stones: Stone[] }[] = []
  for (const s of stones) {
    const key = s.batch ? s.batch.id : s.group
    const last = out.at(-1)
    if (last?.key === key) last.stones.push(s); else out.push({ key, stones: [s] })
  }
  return out
}
function phaseShort(first: Stone, batchCount: number): string {
  if (first.batch) return batchCount > 1 ? `B${first.batch.index + 1}` : 'Delivery'
  if (first.group === 'submission') return 'Sub'
  if (first.group === 'sample') return batchCount > 1 ? 'Smp' : 'Sample'
  return batchCount > 1 ? 'Ord' : 'Order'
}
/**
 * The List's Timeline cell (D-90): top line shows the current action and its urgency/date; underneath is a phase-labelled
 * segmented rail covering every stage (Submission, Sample, Order, Production & Delivery / batches), so both the current step
 * and its place in the full lifecycle read at a glance.
 */
function TimeSummary({ d, omitted }: { d: Derived; omitted?: boolean }) {
  const { current, stoneGroups: groups, batchCount, stoneLines, timeChip, timeRest, timeTone } = d
  const bar = (state: (s: Stone) => string | undefined) => <span className="mi-tm-bar">
    {groups.map((g) => {
      const first = g.stones[0]!
      const allDone = g.stones.every((s) => s.done)
      const allSkip = g.stones.every((s) => s.skipped)
      const hasCurrent = !omitted && !!current && g.stones.includes(current)
      const curState = hasCurrent && current ? state(current) : undefined
      const gState = allSkip ? 'skip' : hasCurrent ? curState ?? 'now' : allDone ? 'done' : undefined
      return <span key={g.key} className="mi-tm-g" data-phase={first.group} data-state={gState} style={{ flexGrow: Math.max(first.group === 'order' ? 1.25 : 1, g.stones.length) }}>
        <span className="mi-tm-gl">{phaseShort(first, batchCount)}</span>
        <span className="mi-tm-segs">{g.stones.map((s) => <i key={s.key} title={stoneLines.get(s.key)} data-state={state(s)}/>)}</span>
      </span>
    })}
  </span>
  if (omitted) return <>
    <span className="mi-tm-top">
      <span className="mi-tm-t" data-omit>Omitted</span>
      <span className="mi-tm-meta"><span className="mi-tm-d">Not tracked</span></span>
    </span>
    <span className="mi-tm-track">{bar((s) => s.done ? 'done' : 'skip')}</span>
  </>
  return <>
    <span className="mi-tm-top">
      <span className="mi-tm-t" data-done={!current || undefined}>{!current && <Check size={12} strokeWidth={2.8} aria-hidden="true"/>}{current ? current.todo : 'All on site'}</span>
      <span className="mi-tm-meta">
        {/* "Set plan date" is a button of its own laid over this space, since the cell around it is already a button. */}
        {timeChip && (d.planTarget
          ? <span className="mi-tm-chip" data-ghost={timeChip} aria-hidden="true"/>
          : <span className="mi-tm-chip" data-tone={timeTone}>{timeChip}</span>)}
        {timeRest && <span className="mi-tm-d" data-plan={current?.due ? '' : undefined} title={timeRest}>{timeChip && current?.due ? shortDate(current.due) : timeRest}</span>}
      </span>
    </span>
    <span className="mi-tm-track">{bar((s) => s === current ? timeTone : s.done ? 'done' : s.skipped ? 'skip' : undefined)}</span>
  </>
}
function QtyBar({ q, large }: { q: Qty; large?: boolean }) {
  const of = (v: number) => q.total > 0 ? Math.min(1, v / q.total) : 0
  const on = of(q.onsite), shd = of(q.shd), po = of(q.po)
  return <span className="mi-qbar" data-large={large || undefined} aria-hidden="true">
    <i style={{ width: `${on * 100}%` }} data-k="onsite"/>
    {large && <i style={{ width: `${Math.max(0, shd - on) * 100}%` }} data-k="shd"/>}
    <i style={{ width: `${Math.max(0, po - Math.max(on, large ? shd : 0)) * 100}%` }} data-k="po"/>
  </span>
}

export interface MatItemsProps {
  sheet: Extract<Sheet, 'id' | 'mep'>
  state: MatState
  view: 'list' | 'board'
  onFields: OnFields
  onRemark: OnRemark
  onRevertLog?: (entry: MatLog) => Promise<void>
  onResetItemWeek?: (id: string) => Promise<MatResetItemWeekResult>
  onAddItem?: (input: Omit<NewMatItemInput, 'package'>) => Promise<MatItem>
  onAddSection?: (input: Omit<NewMatSectionInput, 'package'>) => Promise<MatItem>
  /** Deletes a material (D-113). Sections, locations and categories cannot be deleted. */
  onDelete?: (id: string) => Promise<void>
  /** Opens a photo full size. */
  onPicture: (picture: MatPicture) => void
  /** Full screen (D-69), shared with the Sheet: the page hides its heading and the app's sidebar while it is on. */
  expanded?: boolean
  onToggleExpand?: () => void
}

let lastNotesCache = new Map<string, Note[]>()

function buildNotesMap(remarks: Record<string, string>, remarkBy?: Record<string, string>, people?: Record<string, string>): Map<string, Note[]> {
  const out = new Map<string, Note[]>()
  for (const [key, body] of Object.entries(remarks)) {
    if (!body.trim()) continue
    const firstColon = key.indexOf(':'), lastColon = key.lastIndexOf(':')
    const id = key.slice(0, firstColon), team = key.slice(firstColon + 1, lastColon), week = key.slice(lastColon + 1)
    const list = out.get(id) ?? []
    const author = remarkBy?.[key]
    list.push({ team: team as Team, week, body, by: author ? people?.[author] ?? 'Someone' : undefined })
    out.set(id, list)
  }
  for (const [id, list] of out) {
    list.sort((a, b) => b.week.localeCompare(a.week) || (a.team === 'pm' ? -1 : 1))
    const old = lastNotesCache.get(id)
    if (
      old
      && old.length === list.length
      && old.every((n, i) => {
        const m = list[i]!
        return n.team === m.team && n.week === m.week && n.body === m.body && n.by === m.by
      })
    ) {
      out.set(id, old)
    }
  }
  lastNotesCache = out
  return out
}

let lastBoardColumns: Partial<Record<StageId, MatItem[]>> = {}

function buildBoardColumns(list: MatItem[], derived: Map<string, Derived>): Record<StageId, MatItem[]> {
  const out = Object.fromEntries(STAGES.map((s) => [s.id, [] as MatItem[]])) as Record<StageId, MatItem[]>
  for (const i of list) out[derived.get(i.id)!.stage].push(i)
  for (const s of STAGES) {
    const next = out[s.id]
    const old = lastBoardColumns[s.id]
    if (old && old.length === next.length && old.every((item, idx) => item === next[idx])) {
      out[s.id] = old
    }
  }
  lastBoardColumns = out
  return out
}

/** The List and Board views of one material sheet (D-57): every value is edited in place, every change can be undone. */
export function MatItems({ sheet, state, view, onFields, onRemark, onRevertLog, onResetItemWeek, onAddItem, onAddSection, onDelete, onPicture, expanded, onToggleExpand }: MatItemsProps) {
  const rows = useMemo(() => state.items.filter((i) => i.sheet === sheet), [state.items, sheet])
  const items = useMemo(() => rows.filter((r) => r.kind === 'item'), [rows])
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const tree = useMemo(() => sectionTree(rows), [rows])
  const hasAppSections = useMemo(() => tree.sections.some((s) => s.appCreated), [tree.sections])
  const changed = useMemo(() => changedCells(rows, state.remarks, state.week), [rows, state.remarks, state.week])
  // Decoupled from `byId` and preserves Note[] array refs per untouched item so editing one note only re-renders that row (D-94).
  const notes = useMemo(() => buildNotesMap(state.remarks, state.remarkBy, state.people), [state.remarks, state.remarkBy, state.people])
  const lastWeek = useMemo(() => addDaysIso(state.week, -7), [state.week])
  const hasOwner = sheet !== 'mep'
  const people = useMemo(() => state.people ?? {}, [state.people])
  /** This sheet's recent activity, newest first. */
  const activity = useMemo(() => (state.log ?? []).filter((l) => byId.has(l.itemId)), [state.log, byId])
  // "Lychhinh" and "LyChhinh" are one person (D-104): owners match on case- and space-free keys and show the usual spelling.
  const canon = useMemo(() => canonicalOwners(hasOwner ? items.map((i) => text(i, 'pic')) : []), [items, hasOwner])
  const owners = useMemo(() => ownerList(canon), [canon])
  const ownerOf = useCallback((name: string) => ownerName(canon, name), [canon])
  const today = todayIso()
  // Everything a row shows that is derived from its columns, computed once per data change instead of on every render.
  // A row's Derived object is reused while the row itself is unchanged, so an edit re-renders the edited row only.
  const derived = useMemo(() => {
    const out = new Map<string, Derived>()
    for (const i of items) out.set(i.id, derivedOf(i, today))
    return out
  }, [items, today])

  const [query, setQuery] = useState('')
  const [owner, setOwner] = useState('')
  const [stage, setStage] = useState<StageId | ''>('')
  const [attn, setAttn] = useState<AttentionId | ''>('')
  const [changedOnly, setChangedOnly] = useState(false)
  const [group, setGroup] = useState<Group>('section')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const [open, setOpen] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [resettingItemId, setResettingItemId] = useState<string | null>(null)
  const [resetItemBusy, setResetItemBusy] = useState(false)
  const [boardBack, setBoardBack] = useState<{ item: MatItem; from: StageId; to: MoveStage } | null>(null)
  /** Set by the List while it shows: a scroll that works with rows not yet mounted. */
  const listHandle = useRef<ListHandle | null>(null)
  const [pop, setPop] = useState<Pop | null>(null)
  const toastRef = useRef<Toast | null>(null)
  const setToastRef = useRef<((t: Toast | null) => void) | null>(null)
  const [flash, setFlash] = useState<ReadonlySet<string>>(() => new Set())
  const searchRef = useRef<HTMLInputElement>(null)
  const q = useDeferredValue(query).trim().toLowerCase()

  const scope = useMemo(() => items.filter((i) => !owner || ownerKey(text(i, 'pic')) === ownerKey(owner)), [items, owner])
  const list = useMemo(() => {
    // Omitted materials never count as needing attention, here and on the overview cards.
    return scope.filter((i) => { const d = derived.get(i.id)!; return (!q || d.search.includes(q))
      && (!stage || d.stage === stage) && (!attn || d.attn[attn])
      && (!changedOnly || changed.has(i.id)) })
  }, [scope, derived, q, stage, attn, changedOnly, changed])
  const filtering = !!(q || owner || stage || attn || changedOnly)
  // Every group header the List can show for the current grouping, for "Collapse all sections".
  const groupKeys = useMemo(() => group === 'section' ? ['section:none', ...tree.sections.map((x) => `section:${x.id}`)]
    : group === 'stage' ? STAGES.map((x) => `stage:${x.id}`) : group === 'owner' ? [...owners, 'Unassigned'].map((o) => `owner:${o}`) : [], [group, tree, owners])
  const clearFilters = () => { setQuery(''); setOwner(''); setStage(''); setAttn(''); setChangedOnly(false) }

  // ---- edits: snapshot, save, toast with clean undo ----
  const toastKey = useRef(0)
  const say = useCallback((message: string, undo?: Toast['undo']) => {
    const key = ++toastKey.current
    const next: Toast = { message, undo, key }
    toastRef.current = next
    setToastRef.current?.(next)
    return key
  }, [])
  // Saves every row, keeps Undo for the rows that saved (capturing returned logs so Undo removes the log cleanly), and only replaces the toast if no newer one has taken its place.
  const apply = useCallback(async (changes: { item: MatItem; patch: Patch }[], message: string) => {
    const real = changes.map((c) => ({ item: c.item, patch: effectivePatch(c.item, c.patch) })).filter((c) => Object.keys(c.patch).length)
    if (!real.length) { say('Nothing to change'); return }
    const back: UndoEntry[] = real.map((c) => ({ id: c.item.id, patch: snapshot(c.item, c.patch) }))
    const key = say(message, back)
    setFlash(new Set(real.map((c) => c.item.id)))
    const results = await Promise.allSettled(real.map((c) => onFields(c.item.id, c.patch)))
    results.forEach((r, i) => {
      if (r.status === 'fulfilled' && r.value) back[i]!.log = r.value
    })
    const failed = results.filter((r) => r.status === 'rejected').length
    if (!failed || toastKey.current !== key) return
    const kept = back.filter((_, i) => results[i]!.status === 'fulfilled')
    say(real.length === 1 ? 'Could not save. The change was put back.' : `Could not save ${failed} of ${real.length}. Those were put back.`, kept.length ? kept : undefined)
  }, [onFields, say])
  const undo = useCallback(async () => {
    const back = toastRef.current?.undo
    if (!back) return
    const key = say('Undone')
    const results = await Promise.allSettled(back.map((b) => (
      b.log?.before && onRevertLog ? onRevertLog(b.log) : onFields(b.id, b.patch)
    )))
    if (results.some((r) => r.status === 'rejected') && toastKey.current === key) say('Could not undo every change.')
  }, [onFields, onRevertLog, say])
  useEffect(() => {
    if (!flash.size) return
    const t = setTimeout(() => setFlash(new Set()), 1200)
    return () => clearTimeout(t)
  }, [flash])

  const moveTo = useCallback((ids: string[], to: MoveStage, on = today, explicitDate = false) => {
    const targets = ids.map((id) => byId.get(id)).filter((i): i is MatItem => !!i)
    void apply(targets.map((item) => ({ item, patch: stagePatch(item, to, on, explicitDate) })), ids.length > 1 ? `${ids.length} moved to ${STAGE[to].label}` : `Moved to ${STAGE[to].label}`)
  }, [apply, byId, today])
  const moveSub = useCallback((item: MatItem, to: SubStage, on = today, explicitDate = false, message = `Submission: ${STAGE[to].label}`) => void apply([{ item, patch: submissionPatch(item, to, on, explicitDate) }], message), [apply, today])
  const moveProc = useCallback((item: MatItem, to: Exclude<ProcStage, 'partial'>, on = today, explicitDate = false, message = `Procurement: ${stageLabel(to)}`) => void apply([{ item, patch: procurementPatch(item, to, on, explicitDate) }], message), [apply, today])
  const moveBatchProc = useCallback((item: MatItem, batchId: string, to: BatchProcStage, on = today, explicitDate = false) => {
    const idx = batchesOf(item).batches.findIndex((b) => b.id === batchId)
    void apply([{ item, patch: batchStagePatch(item, batchId, to, on, explicitDate) }], `${idx >= 0 ? `Batch ${idx + 1}` : 'Batch'}: ${stageLabel(to)}`)
  }, [apply, today])
  const assign = useCallback((ids: string[], name: string) => {
    const targets = ids.map((id) => byId.get(id)).filter((i): i is MatItem => !!i)
    void apply(targets.map((item) => ({ item, patch: { pic: colPatchValue(item, 'pic', name) } })), ids.length > 1 ? `${ids.length} assigned to ${name}` : `Assigned to ${name}`)
  }, [apply, byId])
  const toggleOmit = useCallback((item: MatItem) => {
    const currentlyOmitted = effectiveMark(item) === 'omit'
    const nextMark = currentlyOmitted ? (item.data.mark && item.data.mark !== 'omit' ? item.data.mark : '') : 'omit'
    void apply([{ item, patch: { mark: markPatchValue(item, nextMark) } }], currentlyOmitted ? 'Material restored' : 'Material omitted')
  }, [apply])
  // Omitting takes a material out of every late and due count, so it asks first (D-105); restoring does not.
  const [omitting, setOmitting] = useState<MatItem | null>(null)
  const askOmit = useCallback((item: MatItem) => { if (effectiveMark(item) === 'omit') toggleOmit(item); else setOmitting(item) }, [toggleOmit])
  const setOnsite = useCallback((item: MatItem, value: number, message: string) => void apply([{ item, patch: onsitePatch(item, value, today) }], message), [apply, today])
  const setDate = useCallback((item: MatItem, key: EditableColKey, value: string) => {
    const patch: Patch = { [key]: colPatchValue(item, key, value) }
    if (key === 'msApproved' && value && !/^approved/i.test(text(item, 'msStatus'))) patch.msStatus = colPatchValue(item, 'msStatus', 'Approved')
    if (key === 'msActual' && value && /not yet|not required/i.test(text(item, 'msStatus') || 'not yet')) patch.msStatus = colPatchValue(item, 'msStatus', 'Under Review')
    void apply([{ item, patch }], `${key.endsWith('Plan') ? 'Plan date' : 'Date'} ${value ? 'saved' : 'cleared'}`)
  }, [apply])
  /** Changes a material's batches (D-89); the first change to a material delivered as one makes it batch 1. */
  const editBatches = useCallback((item: MatItem, change: (list: Batch[]) => Batch[], message: string) => {
    const next = change(batchesOf(item).batches.map((b) => ({ ...b }))).map(cleanBatch)
    void apply([{ item, patch: batchesPatch(item, next, today) }], message)
  }, [apply, today])
  const setPlan = useCallback((item: MatItem, at: DateTarget, value: string) => {
    if ('col' in at) setDate(item, at.col, value)
    else editBatches(item, (list) => list.map((b) => b.id === at.batch ? { ...b, [at.field]: value } : b), value ? 'Plan date saved' : 'Plan date cleared')
  }, [setDate, editBatches])
  const skipSample = useCallback((item: MatItem, skip: boolean) => {
    void apply([{ item, patch: sampleSkipPatch(item, skip) }], skip ? 'Sample marked not required' : 'Sample required again')
  }, [apply])
  const setQty = useCallback((item: MatItem, key: CellKey, value: number) => {
    void apply([{ item, patch: key === 'onsite' ? onsitePatch(item, value, today) : { [key]: cellPatch(item, key, value) } }], 'Quantity saved')
  }, [apply, today])
  const saveNote = useCallback(async (id: string, team: Team, body: string) => {
    const before = state.remarks[remarkKey(id, team, state.week)] ?? ''
    if (body.trim() === before.trim()) return
    say(body.trim() ? 'Note saved' : 'Note removed')
    try { await onRemark(id, team, body.trim()) } catch { say('Could not save the note.') }
  }, [state.remarks, state.week, onRemark, say])

  // ---- revert an activity entry cleanly without creating a second activity entry (D-100) ----
  const [reverting, setReverting] = useState<MatLog | null>(null)
  const revert = useCallback(async (entry: MatLog) => {
    const item = byId.get(entry.itemId), before = entry.before
    if (!item || !before) return
    if (onRevertLog) {
      setFlash(new Set([item.id]))
      try {
        await onRevertLog(entry)
        say('Change undone')
      } catch {
        say('Could not undo this change.')
      }
      return
    }
    if (entry.kind === 'fields') { await apply([{ item, patch: before as Patch }], 'Change undone'); return }
    const b = before as { team?: Team; body?: string }
    if (b.team) await saveNote(item.id, b.team, b.body ?? '')
  }, [apply, byId, onRevertLog, saveNote, say])

  const confirmResetItemWeek = useCallback(async () => {
    if (!onResetItemWeek || !resettingItemId || resetItemBusy) return
    const id = resettingItemId
    setResetItemBusy(true)
    try {
      await onResetItemWeek(id)
      setResettingItemId(null)
      setFlash(new Set([id]))
      say('Item reset to start of week')
    } catch {
      say('Could not reset this material\'s changes.')
    } finally {
      setResetItemBusy(false)
    }
  }, [onResetItemWeek, resettingItemId, resetItemBusy, say])

  const handleAddItem = useCallback(async (input: Omit<NewMatItemInput, 'package'>) => {
    if (!onAddItem) throw new Error('Adding materials is unavailable.')
    const created = await onAddItem(input)
    setOpen(created.id)
    setFlash(new Set([created.id]))
    say('Material added')
    requestAnimationFrame(() => listHandle.current?.reveal(created.id))
    return created
  }, [onAddItem, say])

  const handleAddSection = useCallback(async (input: Omit<NewMatSectionInput, 'package'>) => {
    if (!onAddSection) throw new Error('Adding sections is unavailable.')
    const created = await onAddSection(input)
    const parentDepth = input.parentId ? tree.sections.find((s) => s.id === input.parentId)?.depth ?? 0 : -1
    if (input.parentId) {
      const parentById = new Map(tree.sections.map((s) => [s.id, s.parent]))
      setCollapsed((old) => {
        const next = new Set(old)
        let cur: string | null = input.parentId
        while (cur) {
          next.delete(`section:${cur}`)
          cur = parentById.get(cur) ?? null
        }
        return next.size === old.size ? old : next
      })
    }
    setGroup('section')
    say(parentDepth === -1 ? 'Section added' : parentDepth === 0 ? 'Location added' : 'Material category added')
    requestAnimationFrame(() => listHandle.current?.revealSection(created.id))
    return created
  }, [onAddSection, tree.sections, say])

  const addPhotos = useCallback(async (item: MatItem, set: ImageSet, nextRefs: string[], uploadedRefs: string[]) => {
    const patch: Patch = { [set]: imagesPatchValue(item, set, nextRefs) }
    const before = snapshot(item, patch)
    const log = await onFields(item.id, patch)
    setFlash(new Set([item.id]))
    say(uploadedRefs.length === 1 ? 'Photo added' : `${uploadedRefs.length} photos added`, [
      { id: item.id, patch: before, log: log ?? undefined },
    ])
  }, [onFields, say])
  // The Details card edits in place (D-144): each field saves on its own, with Undo in the toast like every other edit.
  const setDetail = useCallback((item: MatItem, key: EditableColKey, value: string, label: string) => {
    void apply([{ item, patch: { [key]: colPatchValue(item, key, value) } }], value ? `${label} saved` : `${label} cleared`)
  }, [apply])
  // Removing a photo keeps its file in storage, so Undo can put it back.
  const removePhoto = useCallback((item: MatItem, set: ImageSet, index: number) => {
    const next = effectiveImages(item, set).filter((_, i) => i !== index)
    void apply([{ item, patch: { [set]: imagesPatchValue(item, set, next) } }], 'Photo removed')
  }, [apply])
  // ---- delete (D-113) ----
  const [deleting, setDeleting] = useState<MatItem | null>(null)
  const deleteItem = useCallback(async (id: string) => {
    if (!onDelete) throw new Error('Deleting is unavailable.')
    await onDelete(id)
    setPop(null)
    setOpen((cur) => cur === id ? null : cur)
    say('Material deleted')
  }, [onDelete, say])
  // ---- popovers ----
  const openPop = useCallback((type: PopType, id: string | null, anchor: HTMLElement, opts?: PopOpts) =>
    setPop((cur) => cur && cur.anchor === anchor && cur.type === type ? null : { type, id, anchor, ...opts }), [])
  const closePop = useCallback(() => setPop(null), [])

  // ---- panel navigation, keys ----
  const nav = useCallback((dir: number) => {
    const i = list.findIndex((x) => x.id === open), n = list[i + dir]
    if (!n) return
    setOpen(n.id)
    if (listHandle.current) listHandle.current.reveal(n.id)
    else document.querySelector(`[data-mi-card="${CSS.escape(n.id)}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [list, open])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      const inField = e.target instanceof HTMLElement && !!e.target.closest('input,textarea,select,[contenteditable=true]')
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !inField && toastRef.current?.undo) { e.preventDefault(); void undo(); return }
      // Escape closes the innermost thing first; preventDefault keeps it from also leaving full screen.
      if (e.key === 'Escape') {
        if (pop) { e.preventDefault(); setPop(null); return }
        if (open && !document.querySelector('[role="dialog"][data-state="open"]')) { e.preventDefault(); setOpen(null); return }
      }
      if (inField || e.metaKey || e.ctrlKey || e.altKey) return
      // A popover or a dialog owns the keyboard while it is open: no list shortcuts behind it.
      if (pop || (e.target instanceof HTMLElement && e.target.closest('.mi-pop,[role="dialog"]')) || document.querySelector('[role="dialog"][data-state="open"]')) return
      if (e.key === '/') { e.preventDefault(); searchRef.current?.focus() }
      if (open && (e.key === 'j' || e.key === 'ArrowDown')) { e.preventDefault(); nav(1) }
      if (open && (e.key === 'k' || e.key === 'ArrowUp')) { e.preventDefault(); nav(-1) }
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [pop, open, nav, undo])

  const toggleGroup = useCallback((k: string) => setCollapsed((old) => {
    const n = new Set(old); if (!n.delete(k)) n.add(k); return n
  }), [])
  const onAttn = useCallback((a: AttentionId) => { setAttn((cur) => cur === a ? '' : a); setStage('') }, [])
  const onStage = useCallback((s: StageId) => { setStage((cur) => cur === s ? '' : s); setAttn('') }, [])
  // ---- hover card: isolated in InfoCardHost so 450 ms dwell timers never re-render MatItems (D-103) ----
  const infoHandle = useRef<((id: string | null, anchor?: HTMLElement) => void) | null>(null)
  const hoverInfo = useCallback((id: string | null, anchor?: HTMLElement) => {
    infoHandle.current?.(id, anchor)
  }, [])
  const actions = useMemo<RowActions>(() => ({
    openPop, openPanel: setOpen, openPicture: onPicture,
    askResetItem: onResetItemWeek ? setResettingItemId : undefined,
    hoverInfo,
  }), [openPop, onPicture, onResetItemWeek, hoverInfo])
  const canRevert = useCallback((l: MatLog) => !!l.before && byId.has(l.itemId)
    && (l.kind === 'fields' || (l.before as { week?: string }).week === state.week), [byId, state.week])
  const notifyCopied = useCallback(() => { say('Note copied') }, [say])
  const ctx = useMemo<RowCtx>(() => ({
    today, week: state.week, lastWeek, changed, notes, people, activity, hasOwner, flash, open, pop, derived,
    actions, openPop, openPanel: setOpen, canRevert, askRevert: setReverting, ownerOf, onCopyNote: notifyCopied,
  }), [today, state.week, lastWeek, changed, notes, people, activity, hasOwner, flash, open, pop, derived, actions, openPop, canRevert, ownerOf, notifyCopied])
  const openItem = open ? byId.get(open) ?? null : null
  const popItem = pop?.id ? byId.get(pop.id) ?? null : null
  const resettingItem = resettingItemId ? byId.get(resettingItemId) ?? null : null

  return <div className="mi" data-view={view}>
    <Overview scope={scope} derived={derived} attn={attn} stage={stage} onAttn={onAttn} onStage={onStage}/>
    <div className="mi-toolbar">
      <label className="search-field mi-search">
        <Search size={15} aria-hidden="true"/>
        <input ref={searchRef} type="search" aria-label="Search material" placeholder="Search materials" value={query}
          onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.preventDefault(); setQuery('') } }}/>
      </label>
      {hasOwner && <HandlerSelect value={ownerOf(owner)} handlers={owners} items={items} byId={byId} changed={changedOnly ? changed : null} onChange={setOwner}/>}
      {view === 'list' && <MenuButton label="Group" value={GROUPS.find((g) => g[0] === group)![1]} active={pop?.type === 'group'} onOpen={(el) => openPop('group', null, el)}/>}
      <ChangedChip pressed={changedOnly} count={changed.size} onToggle={() => setChangedOnly((v) => !v)}/>
      {attn && <button type="button" className="mi-chip" aria-pressed="true" onClick={() => setAttn('')}>{ATTENTION.find((a) => a.id === attn)!.label}<X size={12} aria-label="Clear"/></button>}
      {stage && <button type="button" className="mi-chip" aria-pressed="true" onClick={() => setStage('')}>{STAGE[stage].label}<X size={12} aria-label="Clear"/></button>}
      {filtering && <button type="button" className="mi-link" onClick={clearFilters}>Clear filters</button>}
      <div className="mi-toolbar-actions">
        <button type="button" className="btn-secondary mi-act-btn" aria-haspopup="dialog" aria-expanded={pop?.type === 'activity'} onClick={(e) => openPop('activity', null, e.currentTarget)}>
          <Activity size={14} aria-hidden="true"/>Activity
        </button>
        {onAddItem && <button type="button" className="btn-accent mi-add-btn" data-primary onClick={() => setAdding(true)}>
          <Plus size={14} strokeWidth={2.5} aria-hidden="true"/>Add material
        </button>}
        {onToggleExpand && <button type="button" className="btn-secondary mi-expand-btn" aria-pressed={!!expanded} title={expanded ? 'Leave full screen (Esc)' : 'Full screen'} onClick={onToggleExpand}>
          {expanded ? <Minimize2 size={14} aria-hidden="true"/> : <Maximize2 size={14} aria-hidden="true"/>}<span className="mi-tb-l">{expanded ? 'Collapse' : 'Expand'}</span>
        </button>}
        {view === 'list' && group !== 'none' && <span className="mi-fold" role="group" aria-label="Sections">
          <button type="button" className="ibtn" title="Expand all sections" aria-label="Expand all sections" onClick={() => setCollapsed(new Set())}><ChevronsDown size={16} aria-hidden="true"/></button>
          <button type="button" className="ibtn" title="Collapse all sections" aria-label="Collapse all sections" onClick={() => setCollapsed(new Set(groupKeys))}><ChevronsUp size={16} aria-hidden="true"/></button>
        </span>}
      </div>
    </div>

    {items.length === 0 && !hasAppSections
      ? <div className="mi-empty">
          <span>No materials on this sheet yet. They appear here once the workbook is imported or when you add one.</span>
          {onAddItem && <button type="button" className="mi-btn" data-primary onClick={() => setAdding(true)}><Plus size={14} aria-hidden="true"/>Add material</button>}
        </div>
      : list.length === 0 && (filtering || view === 'board' || !hasAppSections)
      ? <div className="mi-empty">No materials match.<button type="button" className="mi-btn" onClick={clearFilters}>Clear filters</button></div>
      : view === 'list'
      ? <ListView list={list} group={group} tree={tree} filtering={filtering} collapsed={collapsed} ctx={ctx} handle={listHandle} onToggleGroup={toggleGroup}/>
      : <BoardView list={list} ctx={ctx} onDrop={(id, to, card) => {
          const el = document.querySelector<HTMLElement>(`[data-mi-card="${CSS.escape(id)}"]`) ?? card
          if (to === 'partial') { openPop('qty', id, el, { field: 'onsite' }); return }
          const item = byId.get(id), from = derived.get(id)?.stage
          if (item && from && isStageBackward(from, to)) { setBoardBack({ item, from, to: to as MoveStage }); return }
          if (DATED_STAGES.has(to)) { openPop('stage-date', id, el, { targetStage: to as MoveStage }); return }
          moveTo([id], to as MoveStage)
        }}/>}

    <Panel item={openItem} ctx={ctx} section={openItem ? tree.pathOf.get(openItem.id) ?? [] : []} week={state.week} remarks={state.remarks}
      onClose={() => setOpen(null)} onNav={nav} onQty={setQty}
      onToggleOmit={askOmit} onDelete={onDelete ? setDeleting : undefined} onNote={saveNote} onDetail={setDetail} onAddPhotos={addPhotos} onRemovePhoto={removePhoto}/>

    <DeleteDialog open={!!deleting} title="Delete this material?" name={deleting ? text(deleting, 'description') || codeOf(deleting) : ''}
      action="Delete material" onClose={() => setDeleting(null)} onConfirm={() => deleteItem(deleting!.id)}>
      It disappears for everyone, with its notes and activity, and the app cannot bring it back. To keep it for reference, use Omit instead.
    </DeleteDialog>

    <OmitDialog item={omitting} onClose={() => setOmitting(null)} onConfirm={() => { if (omitting) toggleOmit(omitting); setOmitting(null) }}/>

    <RevertDialog entry={reverting} item={reverting ? byId.get(reverting.itemId) ?? null : null} people={people} activity={activity} remarks={state.remarks}
      onClose={() => setReverting(null)} onConfirm={(e) => { setReverting(null); void revert(e) }}/>

    <ResetItemWeekDialog item={resettingItem} week={state.week} changedFields={resettingItem ? changed.get(resettingItem.id) : undefined}
      remarks={state.remarks} busy={resetItemBusy}
      onClose={() => { if (!resetItemBusy) setResettingItemId(null) }} onConfirm={() => void confirmResetItemWeek()}/>

    <BoardBackDialog pending={boardBack} onClose={() => setBoardBack(null)} onConfirm={() => {
      if (!boardBack) return
      const { item, to } = boardBack
      setBoardBack(null)
      moveTo([item.id], to, today, false)
    }}/>

    {onAddItem && <AddMaterialDialog open={adding} sheet={sheet} sections={tree.sections} items={items} pathOf={tree.pathOf} picOptions={owners}
      onClose={() => setAdding(false)} onAdd={handleAddItem} onAddSection={onAddSection ? handleAddSection : undefined}/>}

    {pop && <Popover pop={pop} onClose={closePop}>
      <PopBody key={`${pop.type}:${pop.id ?? ''}:${pop.team ?? ''}:${pop.targetStage ?? ''}`} pop={pop} item={popItem} today={today} owners={owners} group={group} hasOwner={hasOwner}
        week={state.week} remarks={state.remarks} notes={pop.id ? notes.get(pop.id) : undefined}
        onSub={(to, on, explicit) => { closePop(); if (popItem) moveSub(popItem, to, on, explicit) }}
        onProc={(to, on, explicit) => {
          if (to === 'partial') { setPop({ type: 'qty', id: pop.id!, anchor: pop.anchor, field: 'onsite' }); return }
          closePop(); if (popItem) moveProc(popItem, to, on, explicit)
        }}
        onBatchProc={(batchId, to, on, explicit) => { closePop(); if (popItem) moveBatchProc(popItem, batchId, to, on, explicit) }}
        onBoardMove={(to, on) => { closePop(); if (popItem) moveTo([popItem.id], to, on, true) }}
        onTimelineSub={(to, on, explicit, message) => { if (popItem) moveSub(popItem, to, on, explicit, message) }}
        onTimelineProc={(to, on, explicit, message) => { if (popItem) moveProc(popItem, to, on, explicit, message) }}
        onTimelineDate={(key, value) => { if (popItem) setDate(popItem, key, value) }}
        onTimelinePlan={(at, value) => { if (popItem) setPlan(popItem, at, value) }}
        onTimelineBatches={(change, message) => { if (popItem) editBatches(popItem, change, message) }}
        onSkipSample={(skip) => { if (popItem) skipSample(popItem, skip) }}
        onEditDates={() => { const id = pop.id!; closePop(); setOpen(id) }}
        onSetQty={(field, v) => { closePop(); if (popItem) { if (field === 'onsite') setOnsite(popItem, v, 'On site updated'); else setQty(popItem, field, v) } }}
        onOwner={(name) => { closePop(); assign([pop.id!], name) }}
        onNote={(team, body) => { closePop(); void saveNote(pop.id!, team, body) }}
        onGroup={(g) => { closePop(); setGroup(g) }}
        onClose={closePop} ownerOf={ownerOf} onCopyNote={notifyCopied}
        activity={activity} people={people} byId={byId} onOpenItem={(id) => { closePop(); setOpen(id) }}
        canRevert={canRevert} onRevert={(l) => { closePop(); setReverting(l) }}/>
    </Popover>}

    <InfoCardHost handleRef={infoHandle} byId={byId} derived={derived} pathOf={tree.pathOf} ownerOf={ownerOf} suppressed={!!pop || !!open}/>

    {/* On the body, above every popover, panel and dialog, so Undo is always in reach (D-113). Only mounted while active so idle pages pay no backdrop-filter layer. */}
    <ToastHost setRef={setToastRef} toastRef={toastRef} onUndo={undo}/>
  </div>
}

const InfoCardHost = memo(function InfoCardHost({
  handleRef, byId, derived, pathOf, ownerOf, suppressed,
}: {
  handleRef: { current: ((id: string | null, anchor?: HTMLElement) => void) | null }
  byId: Map<string, MatItem>
  derived: Map<string, Derived>
  pathOf: Map<string, SectionInfo[]>
  ownerOf: (name: string) => string
  suppressed: boolean
}) {
  const [info, setInfo] = useState<{ id: string; anchor: HTMLElement } | null>(null)
  const infoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const hoverInfo = useCallback((id: string | null, anchor?: HTMLElement) => {
    clearTimeout(infoTimer.current)
    if (id && anchor) infoTimer.current = setTimeout(() => setInfo({ id, anchor }), 450)
    else infoTimer.current = setTimeout(() => setInfo(null), 140)
  }, [])
  const keepInfo = useCallback(() => clearTimeout(infoTimer.current), [])
  useLayoutEffect(() => {
    handleRef.current = hoverInfo
    return () => { handleRef.current = null }
  }, [handleRef, hoverInfo])
  useEffect(() => () => clearTimeout(infoTimer.current), [])
  useEffect(() => {
    if (!info) return
    const hide = () => { clearTimeout(infoTimer.current); setInfo(null) }
    addEventListener('scroll', hide, true)
    addEventListener('pointerdown', hide, true)
    return () => { removeEventListener('scroll', hide, true); removeEventListener('pointerdown', hide, true) }
  }, [info])
  const infoItem = info && !suppressed ? byId.get(info.id) ?? null : null
  if (!infoItem || !info) return null
  return <InfoCard item={infoItem} d={derived.get(infoItem.id)!} anchor={info.anchor} section={pathOf.get(infoItem.id) ?? []} ownerOf={ownerOf}
    onEnter={keepInfo} onLeave={() => hoverInfo(null)}/>
})

const ToastHost = memo(function ToastHost({
  setRef, toastRef, onUndo,
}: {
  setRef: { current: ((t: Toast | null) => void) | null }
  toastRef: { current: Toast | null }
  onUndo: () => Promise<void>
}) {
  const [toast, setToast] = useState<Toast | null>(null)
  useLayoutEffect(() => {
    setRef.current = setToast
    return () => { setRef.current = null }
  }, [setRef])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => {
      setToast((cur) => {
        if (cur?.key !== toast.key) return cur
        if (toastRef.current?.key === toast.key) toastRef.current = null
        return null
      })
    }, toast.undo ? 8000 : 1800)
    return () => clearTimeout(t)
  }, [toast, toastRef])
  if (!toast) return null
  return createPortal(<div className="mi-toast" data-on="" role="status">
    <span>{toast.message}</span>
    {toast.undo && <button type="button" onClick={() => void onUndo()}><Undo2 size={13} aria-hidden="true"/>Undo</button>}
  </div>, document.body)
})

function MenuButton({ label, value, active, onOpen }: { label: string; value: string; active: boolean; onOpen: (el: HTMLElement) => void }) {
  return <button type="button" className="mi-menu" aria-haspopup="dialog" aria-expanded={active} onClick={(e) => onOpen(e.currentTarget)}>
    <span className="mi-menu-l">{label}</span>{value}<ChevronDown size={12} aria-hidden="true"/>
  </button>
}

const Overview = memo(function Overview({ scope, derived, attn, stage, onAttn, onStage }: { scope: MatItem[]; derived: Map<string, Derived>; attn: string; stage: string; onAttn: (a: AttentionId) => void; onStage: (s: StageId) => void }) {
  const [stagesOpen, setStagesOpen] = useState(false)
  const { stages, pct, attnCounts } = useMemo(() => {
    const stages = Object.fromEntries(STAGES.map((s) => [s.id, 0])) as Record<StageId, number>
    const attnCounts: Record<AttentionId, number> = { late: 0, soon: 0, consultant: 0, quiet: 0 }
    let delivered = 0
    for (const i of scope) {
      const d = derived.get(i.id)!
      stages[d.stage]++
      delivered += d.qty.total > 0 ? Math.min(1, d.qty.onsite / d.qty.total) : 0
      if (d.attn.late) attnCounts.late++
      if (d.attn.soon) attnCounts.soon++
      if (d.attn.consultant) attnCounts.consultant++
      if (d.attn.quiet) attnCounts.quiet++
    }
    return { stages, pct: Math.round(delivered / Math.max(1, scope.length) * 100), attnCounts }
  }, [scope, derived])
  return <section className="mi-overview" aria-label="Overview" data-open={stagesOpen || undefined}>
    <div className="mi-ov-bar">
      {ATTENTION.map((a) => {
        const count = attnCounts[a.id]
        return <button key={a.id} type="button" className="mi-card" data-attn={a.id} data-zero={count === 0 || undefined}
          aria-pressed={attn === a.id} title={a.hint} onClick={() => onAttn(a.id)}>
          <span className="mi-card-k"><span className="mi-dot" aria-hidden="true"/>{a.label}</span>
          <span className="mi-card-v">{NUM.format(count)}</span>
        </button>
      })}
      <div className="mi-pipe">
        <div className="mi-pipe-h">
          <b>Pipeline</b>
          <span className="mi-pipe-meta">{scope.length ? `${NUM.format(stages.onsite)} of ${NUM.format(scope.length)} on site · ${pct}% delivered` : 'No materials yet'}</span>
          <button type="button" className="mi-pipe-toggle" aria-expanded={stagesOpen} onClick={() => setStagesOpen((v) => !v)}>
            All stages{stagesOpen ? <ChevronUp size={13} aria-hidden="true"/> : <ChevronDown size={13} aria-hidden="true"/>}
          </button>
        </div>
        <div className="mi-pipe-bar" aria-hidden="true">
          {STAGES.filter((s) => stages[s.id] > 0).map((s) => <i key={s.id} data-stage={s.id} data-dim={(stage && stage !== s.id) || undefined} style={{ flexGrow: stages[s.id] }}/>)}
        </div>
      </div>
    </div>
    {stagesOpen && <div className="mi-pipe-stages" role="group" aria-label="Filter by stage">
      {STAGES.map((s) => <button key={s.id} type="button" data-stage={s.id} data-zero={stages[s.id] === 0 || undefined} aria-pressed={stage === s.id} onClick={() => onStage(s.id)}>
        <span className="mi-dot" aria-hidden="true"/>{s.label} <b>{NUM.format(stages[s.id])}</b>
      </button>)}
    </div>}
  </section>
})

interface Derived { stage: StageId; subStage: SubStage; proc: ProcStage; stones: Stone[]; current: Stone | null; next: NextStep; qty: Qty; name: string; owner: string; sub: string; search: string; photos: number; photo: string | null; late: boolean; omitted: boolean; mark: MatItem['data']['mark']
  /** The List's photo column shows the approved sample (D-103): its first photo and how many there are. */
  code: string; location: string; sample: string | null; samples: number
  /** The List row's faint third line: brand, specification and quantities ("Qty 357 pcs · 276 on site"), empty parts omitted. */
  meta: string
  /** True when the material needs no sample, so a missing sample photo is not flagged. */
  sampleSkipped: boolean
  /** Precomputed timeline groups, labels, and tooltips so virtualized row mounts allocate no dates or strings (D-94). */
  stoneGroups: { key: string; stones: Stone[] }[]
  batchCount: number
  stoneLines: Map<string, string>
  timeChip: string | null
  planTarget: PlanTarget | null
  timeRest: string
  timeTone: 'late' | 'soon' | 'now' | 'missing'
  timelineAria: string
  timelineTitle: string
  /** Attention card membership (omitted materials are always false), matching ATTENTION predicates in one pass. */
  attn: Record<AttentionId, boolean>
  /** "1 of 2 batches on site", for a material split into batches (D-89). */
  batchNote: string | null
  /** Per-batch Procurement stages when split into 2+ batches (D-91); null for single-batch materials. */
  batchStages: { id: string; index: number; stage: Exclude<ProcStage, 'partial'> }[] | null }
/**
 * Derived values per row object and day. The store replaces only the rows that change (an edit, a save, a delta load) and
 * keeps every other row object as it was, so keying on the object gives unchanged rows the same Derived object, and their
 * memoized Row and BoardCard skip re-rendering. Without it one stage change re-rendered every row (seconds on 1,000 rows).
 */
const DERIVED = new WeakMap<MatItem, { today: string; d: Derived }>()
/** The selector and date box that give a step its plan date. An approval has no plan of its own: it follows the date sent. */
function planTargetOf(s: Stone): PlanTarget {
  const focus: StepFocus = s.planAt ? { key: s.key } : { key: s.group === 'sample' ? 'sampleSub' : 'submitted', actual: true }
  return s.group === 'submission' || s.group === 'sample' ? { type: 'sub', focus } : { type: 'proc', batchId: s.batch?.id, batchIndex: s.batch?.index, focus }
}
/** The list row's faint meta parts for quantities: "Qty 357 pcs · 276 on site"; empty when neither is set. */
function qtyMeta(q: Qty): string {
  const unit = q.unit ? ` ${q.unit}` : ''
  const total = q.totalText ? `Qty ${q.totalText}` : q.total ? `Qty ${NUM.format(q.total)}${unit}` : ''
  if (total) return q.onsite > 0 ? `${total} · ${NUM.format(q.onsite)} on site` : total
  return q.onsite > 0 ? `${NUM.format(q.onsite)}${unit} on site` : ''
}
function derivedOf(i: MatItem, today: string): Derived {
  const hit = DERIVED.get(i)
  if (hit && hit.today === today) return hit.d
  const next = nextOf(i, today), name = text(i, 'description') || codeOf(i), sub = submissionOf(i), proc = procurementOf(i)
  const stage: StageId = proc === 'none' ? sub : proc
  const stones = stonesOf(i, today)
  const current = currentStone(stones)
  const groups = stoneGroups(stones)
  let batchCount = 0
  for (const g of groups) if (g.stones[0]?.batch) batchCount++
  const stoneLines = new Map<string, string>()
  const doneTitles: string[] = []
  const titleLines: string[] = []
  for (const s of stones) {
    const line = stoneLine(s, today)
    stoneLines.set(s.key, line)
    titleLines.push(line)
    if (s.done) doneTitles.push(stoneTitle(s))
  }
  const curSt = current ? stoneStatus(current, today) : null
  const curDiff = current?.due ? days(current.due, today) : null
  const missingCurrentPlan = !!current && !current.skipped && !current.due
  const timeTone: 'late' | 'soon' | 'now' | 'missing' = curSt?.tone === 'late' ? 'late' : curSt?.tone === 'soon' ? 'soon' : missingCurrentPlan ? 'missing' : 'now'
  let timeChip: string | null = null, timeRest = ''
  if (current) {
    if (current.skipped) timeRest = 'Not required'
    else if (!current.due) { timeChip = 'Set plan date'; timeRest = '' }
    else if (curDiff !== null && curDiff < 0) { timeChip = `${-curDiff}d late`; timeRest = `${dueWord(current)} ${shortDate(current.due)}` }
    else if (curDiff !== null && curDiff <= 14) { timeChip = curDiff ? `In ${curDiff}d` : 'Today'; timeRest = `${dueWord(current)} ${shortDate(current.due)}` }
    else timeRest = `${dueWord(current)} ${shortDate(current.due)}`
  } else {
    const last = stones.filter((s) => s.group === 'batch').at(-1) ?? stones.at(-1)
    timeRest = last?.date ? shortDate(last.date) : 'Complete'
  }
  const timelineAria = `Timeline: ${doneTitles.join(', ') || 'nothing done yet'}. ${current ? `Next: ${current.todo}, ${curSt!.text}` : 'Complete'}. Update`
  const timelineTitle = titleLines.join('\n')
  const mark = effectiveMark(i)
  const omitted = mark === 'omit'
  const attn: Record<AttentionId, boolean> = omitted
    ? { late: false, soon: false, consultant: false, quiet: false }
    : {
        late: next.diff !== null && next.diff < 0,
        soon: next.diff !== null && next.diff >= 0 && next.diff <= 14,
        consultant: stage === 'review' || stage === 'revise',
        quiet: stage !== 'onsite' && days(today, i.updatedAt.slice(0, 10)) > 14,
      }
  const stored = storedBatches(i)
  const batchStages = stored && stored.length > 1
    ? stored.map((b, index) => ({ id: b.id, index, stage: batchProcStage(i, b) }))
    : null
  const images = effectiveImages(i, 'image')
  const samples = effectiveImages(i, 'sample')
  const sampleStones = stones.filter((s) => s.group === 'sample')
  const code = codeOf(i), location = text(i, 'location'), qty = qtyOf(i)
  const meta = [text(i, 'brand'), text(i, 'spec'), qtyMeta(qty)].filter(Boolean).join(' · ')
  const d: Derived = {
    stage, subStage: sub, proc, stones, current, next, qty, name, owner: text(i, 'pic'),
    sub: [code, location].filter(Boolean).join(' · '),
    code, location, meta, sample: samples[0] ?? null, samples: samples.length,
    sampleSkipped: sampleStones.length > 0 && sampleStones.every((s) => s.skipped),
    search: `${codeOf(i)} ${name} ${text(i, 'brand')} ${text(i, 'location')} ${text(i, 'spec')} ${text(i, 'procRemarks')}`.toLowerCase(),
    photos: images.length + samples.length,
    photo: images[0] ?? samples[0] ?? null,
    late: attn.late,
    omitted,
    mark,
    stoneGroups: groups, batchCount, stoneLines, timeChip, planTarget: current && !omitted && timeTone === 'missing' ? planTargetOf(current) : null, timeRest, timeTone, timelineAria, timelineTitle, attn,
    batchNote: batchNote(i),
    batchStages,
  }
  DERIVED.set(i, { today, d })
  return d
}
/** How a material split into batches stands: "2 batches", "1 of 2 batches on site"; null for one batch. */
function batchNote(item: MatItem): string | null {
  const list = storedBatches(item)
  if (!list || list.length < 2) return null
  const on = list.filter((b) => batchStage(b) === 'onsite').length
  return on ? `${on} of ${list.length} batches on site` : `${list.length} batches`
}
interface RowActions {
  openPop: (type: PopType, id: string | null, anchor: HTMLElement, opts?: PopOpts) => void
  openPanel: (id: string) => void
  openPicture: (picture: MatPicture) => void
  askResetItem?: (id: string) => void
  /** Shows the material's full details in a hover card after a short dwell (D-103); `null` hides it. */
  hoverInfo: (id: string | null, anchor?: HTMLElement) => void
}
interface RowCtx {
  today: string
  week: string
  lastWeek: string
  people: Record<string, string>
  activity: MatLog[]
  changed: ReadonlyMap<string, ReadonlySet<string>>
  notes: Map<string, Note[]>
  hasOwner: boolean
  flash: ReadonlySet<string>
  open: string | null
  pop: Pop | null
  derived: Map<string, Derived>
  /** Stable across renders, so memoized rows skip re-rendering when only another row changed. */
  actions: RowActions
  openPop: RowActions['openPop']
  openPanel: (id: string) => void
  /** Whether an activity entry can be reverted (it carries what it replaced, and a note is still this week's). */
  canRevert: (entry: MatLog) => boolean
  askRevert: (entry: MatLog) => void
  /** A typed owner's display name, so every spelling of one person shows and groups as one (D-104). */
  ownerOf: (name: string) => string
  onCopyNote?: () => void
}

type Entry =
  | { kind: 'head'; key: string; no: string; name: string; title: string; depth: number }
  | { kind: 'item'; item: MatItem }

/**
 * The rows the list shows, in order. Grouped by section it follows the Sheet's nesting: every workbook section with
 * materials in it gets a header at its own depth (1 Wall Finishing > 1.1 L23 Club Lounge > 1.1.1 Stone/Marble), and
 * collapsing a section hides everything inside it.
 */
function listEntries(list: MatItem[], group: Group, tree: SectionTree, derived: Map<string, Derived>, collapsed: ReadonlySet<string>, ownerOf: (name: string) => string, filtering: boolean): Entry[] {
  const out: Entry[] = []
  const flat = (key: string, label: string, rows: MatItem[]) => {
    out.push({ kind: 'head', key, no: '', name: label, title: label, depth: 0 })
    if (!collapsed.has(key)) for (const item of rows) out.push({ kind: 'item', item })
  }
  if (group === 'none') { for (const item of list) out.push({ kind: 'item', item }); return out }
  if (group !== 'section') {
    const keyOf = group === 'stage' ? (i: MatItem) => derived.get(i.id)!.stage : (i: MatItem) => ownerOf(derived.get(i.id)!.owner) || 'Unassigned'
    const map = new Map<string, MatItem[]>()
    for (const i of list) { const k = keyOf(i); const g = map.get(k) ?? []; g.push(i); map.set(k, g) }
    const order = group === 'stage' ? STAGES.map((s) => s.id).filter((k) => map.has(k)) : [...map.keys()]
    for (const k of order) flat(`${group}:${k}`, group === 'stage' ? STAGE[k as StageId].label : k, map.get(k)!)
    return out
  }
  const direct = new Map<string, MatItem[]>(), count = new Map<string, number>()
  const loose: MatItem[] = []
  for (const i of list) {
    const path = tree.pathOf.get(i.id)
    if (!path) { loose.push(i); continue }
    const leaf = path.at(-1)!.id
    const rows = direct.get(leaf) ?? []
    rows.push(i)
    direct.set(leaf, rows)
    for (const s of path) count.set(s.id, (count.get(s.id) ?? 0) + 1)
  }
  const visibleEmpty = new Set<string>()
  if (!filtering) {
    const parentOf = new Map(tree.sections.map((s) => [s.id, s.parent]))
    for (const s of tree.sections) {
      if (!s.appCreated) continue
      let cur: string | null = s.id
      while (cur && !visibleEmpty.has(cur)) {
        visibleEmpty.add(cur)
        cur = parentOf.get(cur) ?? null
      }
    }
  }
  const children = new Map<string | null, typeof tree.sections>()
  for (const s of tree.sections) { const c = children.get(s.parent) ?? []; c.push(s); children.set(s.parent, c) }
  if (loose.length) flat('section:none', 'No section', loose)
  const walk = (s: (typeof tree.sections)[number], trail: string) => {
    const n = count.get(s.id) ?? 0
    if (!n && !visibleEmpty.has(s.id)) return
    const key = `section:${s.id}`, title = trail ? `${trail} › ${s.label}` : s.label
    out.push({ kind: 'head', key, no: s.no, name: s.name || (s.no ? '' : 'Section'), title, depth: s.depth })
    if (collapsed.has(key)) return
    for (const item of direct.get(s.id) ?? []) out.push({ kind: 'item', item })
    for (const c of children.get(s.id) ?? []) walk(c, title)
  }
  for (const s of children.get(null) ?? []) walk(s, '')
  return out
}

interface ListHandle { reveal: (id: string) => void; revealSection: (sectionId: string) => void }
/**
 * Above this many rows the List mounts only what is on screen (plus a margin), at the Sheet's own threshold. At 120 a search
 * that matched about a hundred materials mounted all of them on one keystroke (D-123).
 */
const LIST_VIRTUAL_THRESHOLD = 40
const STICKY_CTX_H = 36

const ListView = memo(function ListView({ list, group, tree, filtering, collapsed, ctx, handle, onToggleGroup }: {
  list: MatItem[]; group: Group; tree: SectionTree; filtering: boolean; collapsed: ReadonlySet<string>; ctx: RowCtx
  handle: { current: ListHandle | null }; onToggleGroup: (key: string) => void
}) {
  const { derived } = ctx
  const { ownerOf } = ctx
  const entries = useMemo(() => listEntries(list, group, tree, derived, collapsed, ownerOf, filtering), [list, group, tree, derived, collapsed, ownerOf, filtering])
  const ancestorsOf = useMemo(() => {
    const out: { entry: HeadEntry; index: number }[][] = []
    const stack: { entry: HeadEntry; index: number }[] = []
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!
      if (e.kind === 'head') {
        while (stack.length && stack.at(-1)!.entry.depth >= e.depth) stack.pop()
        out.push([...stack])
        stack.push({ entry: e, index: i })
      } else {
        out.push([...stack])
      }
    }
    return out
  }, [entries])
  const columns = 8
  const tableRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const headRef = useRef<HTMLDivElement>(null)
  const scrollerRef = useRef<HTMLElement | null>(null)
  const virtual = entries.length > LIST_VIRTUAL_THRESHOLD
  // Where the rows start inside the page scroller (below the overview, the toolbar and the column header), how much of the
  // top the sticky toolbar and column header cover, and the toolbar's height (the column header sticks just under it).
  // Observe only the siblings above, the column header, and the scroller itself — never `table`, whose height changes on
  // every virtualized row measurement during scroll (D-94).
  const [frame, setFrame] = useState({ margin: 0, cover: 0, toolbar: 0 })
  useLayoutEffect(() => {
    const table = tableRef.current, body = listRef.current, scroller = table?.closest<HTMLElement>('.mi') ?? null
    scrollerRef.current = scroller
    if (!table || !body || !scroller) return
    const toolbarEl = scroller.querySelector<HTMLElement>('.mi-toolbar')
    const measure = () => {
      const toolbar = toolbarEl?.offsetHeight ?? 0, head = headRef.current?.offsetHeight ?? 0
      const margin = Math.round(body.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop)
      const cover = toolbar + head
      setFrame((f) => f.margin === margin && f.cover === cover && f.toolbar === toolbar ? f : { margin, cover, toolbar })
    }
    measure()
    const ro = new ResizeObserver(measure)
    for (let el = table.previousElementSibling; el; el = el.previousElementSibling) ro.observe(el)
    if (headRef.current) ro.observe(headRef.current)
    ro.observe(scroller)
    return () => ro.disconnect()
  }, [])
  // The column header sits outside the rows' sideways scroller (so it can stick to the page scroller), and follows it.
  const syncHead = (e: { currentTarget: HTMLDivElement }) => {
    if (headRef.current) headRef.current.style.transform = `translateX(${-e.currentTarget.scrollLeft}px)`
  }
  // oxlint-disable-next-line react/incompatible-library -- React Compiler is not enabled; this virtualizer is not memoized.
  const virtualizer = useVirtualizer({
    count: virtual ? entries.length : 0,
    getScrollElement: () => scrollerRef.current ?? listRef.current?.closest<HTMLElement>('.mi') ?? null,
    estimateSize: (i) => entries[i]?.kind === 'head' ? ((entries[i] as { depth: number }).depth === 0 ? 40 : 36) : 70,
    getItemKey: (i) => { const e = entries[i]!; return e.kind === 'head' ? e.key : e.item.id },
    scrollMargin: frame.margin,
    scrollPaddingStart: frame.cover + STICKY_CTX_H + 8,
    overscan: 6,
    initialRect: { width: 1200, height: 800 },
    useFlushSync: false,
  })
  const shown = virtual ? virtualizer.getVirtualItems() : null
  const padTop = shown?.length ? shown[0]!.start - frame.margin : 0
  const padBottom = shown?.length ? Math.max(0, virtualizer.getTotalSize() - (shown.at(-1)!.end - frame.margin)) : 0
  const measure = virtual ? virtualizer.measureElement : undefined
  const latest = useRef({ entries, ancestorsOf, frame, group, virtual, virtualizer })
  useLayoutEffect(() => { latest.current = { entries, ancestorsOf, frame, group, virtual, virtualizer } })
  const [frozenTrail, setFrozenTrail] = useState<{ entry: HeadEntry; index: number }[]>([])
  const frozenKeyRef = useRef('')
  const syncFrozen = useCallback(() => {
    const { entries: all, ancestorsOf: anc, frame: f, group: g, virtual: isVirt, virtualizer: vz } = latest.current
    const scroller = scrollerRef.current
    const body = listRef.current
    if (g === 'none' || !scroller || !body || all.length === 0) {
      if (frozenKeyRef.current) { frozenKeyRef.current = ''; setFrozenTrail([]) }
      return
    }
    let next: { entry: HeadEntry; index: number }[] = []
    if (isVirt) {
      // The virtualizer's own offset, not `scroller.scrollTop`: its scroll listener has just re-rendered the rows, and reading
      // scrollTop here forced a full layout inside every scroll event (D-123).
      const stickyTop = (vz.scrollOffset ?? scroller.scrollTop) + f.cover
      if (stickyTop > f.margin) {
        const targetY = stickyTop + STICKY_CTX_H
        const v = vz.getVirtualItems().find((it) => it.end > targetY)
        if (v) next = anc[v.index] ?? []
      }
    } else {
      const coverBottom = scroller.getBoundingClientRect().top + f.cover
      if (body.getBoundingClientRect().top < coverBottom) {
        const targetY = coverBottom + STICKY_CTX_H
        const kids = body.children
        for (let i = 0; i < kids.length && i < all.length; i++) {
          const el = kids[i] as HTMLElement
          if (el.getBoundingClientRect().bottom > targetY) {
            next = anc[i] ?? []
            break
          }
        }
      }
    }
    const nextKey = next.map((h) => h.entry.key).join('\0')
    if (nextKey !== frozenKeyRef.current) {
      frozenKeyRef.current = nextKey
      setFrozenTrail(next)
    }
  }, [])
  useLayoutEffect(() => { syncFrozen() }, [entries, frame, group, virtual, syncFrozen])
  useEffect(() => {
    const scroller = scrollerRef.current ?? tableRef.current?.closest<HTMLElement>('.mi') ?? null
    if (!scroller) return
    scroller.addEventListener('scroll', syncFrozen, { passive: true })
    return () => scroller.removeEventListener('scroll', syncFrozen)
  }, [syncFrozen])
  const jumpToHeader = useCallback((entryIndex: number) => {
    const { virtual: isVirt, virtualizer: vz, frame: f } = latest.current
    if (isVirt) { vz.scrollToIndex(entryIndex, { align: 'start' }); return }
    const scroller = scrollerRef.current
    const el = listRef.current?.children[entryIndex] as HTMLElement | undefined
    if (!scroller || !el) return
    const top = Math.max(0, scroller.scrollTop + el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - f.cover - 4)
    if (typeof scroller.scrollTo === 'function') scroller.scrollTo({ top, behavior: 'smooth' })
    else scroller.scrollTop = top
  }, [])
  useEffect(() => {
    handle.current = {
      reveal: (id) => {
        const { entries: all, virtual: v, virtualizer: vz } = latest.current
        if (!v) { document.querySelector(`[data-mi-row="${CSS.escape(id)}"]`)?.scrollIntoView?.({ block: 'nearest' }); return }
        const index = all.findIndex((e) => e.kind === 'item' && e.item.id === id)
        if (index >= 0) vz.scrollToIndex(index, { align: 'auto' })
      },
      revealSection: (sectionId) => {
        const { entries: all, virtual: v, virtualizer: vz } = latest.current
        const key = `section:${sectionId}`
        if (!v) { document.querySelector(`[data-mi-sec="${CSS.escape(key)}"]`)?.scrollIntoView?.({ block: 'nearest' }); return }
        const index = all.findIndex((e) => e.kind === 'head' && e.key === key)
        if (index >= 0) vz.scrollToIndex(index, { align: 'auto' })
      },
    }
    return () => { handle.current = null }
  }, [handle])
  const rowsOnScreen = shown ? shown.map((v) => ({ e: entries[v.index]!, index: v.index })) : entries.map((e, index) => ({ e, index }))
  const leafHead = frozenTrail.at(-1)
  return <div ref={tableRef} className="mi-list" role="table" aria-label="Materials"
    aria-rowcount={virtual ? entries.length + 1 : undefined} style={{ ['--mi-stick' as string]: `${frame.toolbar}px` }}>
    <div className="mi-lh-wrap" role="rowgroup">
      <div className="mi-lh-clip">
        <div ref={headRef} className="mi-grid mi-lh" role="row" aria-rowindex={virtual ? 1 : undefined}>
          <span role="columnheader"><span className="sr-only">Photo</span></span><span role="columnheader">Material</span>
          <span role="columnheader" className="mi-c-sub">Submission</span><span role="columnheader" className="mi-c-proc">Procurement</span>
          <span role="columnheader" className="mi-c-time">Timeline</span><span role="columnheader" className="mi-c-qty">Quantity</span>
          <span role="columnheader" className="mi-c-note">Purchase notes</span><span role="columnheader" className="mi-c-note" title="Project Management notes">PM notes</span>
        </div>
      </div>
      {frozenTrail.length > 0 && leafHead && (
        <div className="mi-sticky-ctx" role="region" aria-label="Current section">
          <div className="mi-sticky-trail">
            {frozenTrail.map((h, i) => {
              const isLeaf = i === frozenTrail.length - 1
              return <span key={h.entry.key} className="mi-sticky-item">
                {i > 0 && <ChevronRight size={12} className="mi-sticky-sep" aria-hidden="true"/>}
                <button type="button" className="mi-sticky-seg" data-depth={Math.min(h.entry.depth, 3)} data-leaf={isLeaf || undefined}
                  title={h.entry.title} onClick={() => jumpToHeader(h.index)}>
                  {h.entry.no && <span className="mi-lv-no">{h.entry.no}</span>}{' '}
                  <span className="mi-sticky-name mi-lv-pill">{h.entry.name}</span>
                </button>
              </span>
            })}
          </div>
          <button type="button" className="mi-sticky-fold" aria-label={`Collapse ${leafHead.entry.name}`}
            title={`Collapse ${leafHead.entry.name}`}
            onClick={() => { onToggleGroup(leafHead.entry.key); jumpToHeader(leafHead.index) }}>
            <ChevronUp size={13} aria-hidden="true"/>
          </button>
        </div>
      )}
    </div>
    <div ref={listRef} className="mi-list-body" role="rowgroup" onScroll={syncHead}>
    {padTop > 0 && <div className="mi-vpad" style={{ height: padTop }} aria-hidden="true"/>}
    {rowsOnScreen.map(({ e, index }) => e.kind === 'head'
      ? <SectionRow key={e.key} entry={e} columns={columns} expanded={!collapsed.has(e.key)}
          index={virtual ? index : undefined} measure={measure} onToggle={onToggleGroup}/>
      : <Row key={e.item.id} item={e.item} d={derived.get(e.item.id)!} notes={ctx.notes.get(e.item.id)} week={ctx.week} lastWeek={ctx.lastWeek}
          changed={ctx.changed.has(e.item.id)} sel={ctx.open === e.item.id} flash={ctx.flash.has(e.item.id)}
          popType={ctx.pop?.id === e.item.id ? ctx.pop.type : undefined} popKey={ctx.pop?.id === e.item.id ? ctx.pop.field ?? ctx.pop.team ?? ctx.pop.batchId : undefined} actions={ctx.actions}
          index={virtual ? index : undefined} measure={measure}/>)}
    {padBottom > 0 && <div className="mi-vpad" style={{ height: padBottom }} aria-hidden="true"/>}
    </div>
  </div>
})

type HeadEntry = Extract<Entry, { kind: 'head' }>
const SectionRow = memo(function SectionRow({ entry: e, columns, expanded, index, measure, onToggle }: {
  entry: HeadEntry; columns: number; expanded: boolean; index?: number; measure?: (el: HTMLElement | null) => void; onToggle: (key: string) => void
}) {
  // Project Progress section hierarchy (D-90): level 0 is a soft gray band, nested levels are crisp white. Chevron, plain
  // number and the name in its level-coloured pill step in together by depth (D-116), with no counter (D-113) and no late indicator.
  return <div ref={measure} data-index={index} data-mi-sec={e.key} aria-rowindex={index === undefined ? undefined : index + 2}
    role="row" className="mi-gh" data-depth={Math.min(e.depth, 3)}><div role="rowheader" aria-colspan={columns} className="mi-grp" style={{ ['--depth' as string]: e.depth }}>
    <button type="button" className="mi-grp-btn" aria-expanded={expanded} title={e.title} onClick={() => onToggle(e.key)}>
      <ChevronDown className="mi-chev" size={12} aria-hidden="true"/>
      {e.no && <span className="mi-lv-no">{e.no}</span>}{' '}
      <span className="mi-grp-name mi-lv-pill">{e.name}</span>
    </button>
  </div></div>
})

/** Shared IntersectionObserver so offscreen Board cards defer Storage URL signing until scrolled near the viewport. */
const photoObserverCbs = new WeakMap<Element, () => void>()
let photoObserver: IntersectionObserver | null = null
function observePhoto(el: Element, onVisible: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') { onVisible(); return () => {} }
  if (!photoObserver) {
    photoObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        const cb = photoObserverCbs.get(entry.target)
        if (cb) {
          photoObserverCbs.delete(entry.target)
          photoObserver?.unobserve(entry.target)
          cb()
        }
      }
    }, { rootMargin: '200px' })
  }
  photoObserverCbs.set(el, onVisible)
  photoObserver.observe(el)
  return () => {
    photoObserverCbs.delete(el)
    photoObserver?.unobserve(el)
  }
}

/** A material photo: the workbook thumbnail or an uploaded one. Falls back to the placeholder icon if it cannot load. */
const Photo = memo(function Photo({ src: ref, size = 44, enabled = true }: { src: string; size?: number; enabled?: boolean }) {
  const src = useMatImageSrc(ref, enabled)
  const [failed, setFailed] = useState<string | null>(null)
  if (!src || failed === src) return <ImageIcon size={16} aria-hidden="true"/>
  return <img src={src} width={size} height={size} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailed(src)}/>
})

interface RowProps {
  item: MatItem; d: Derived; notes: Note[] | undefined; week: string; lastWeek: string; changed: boolean; sel: boolean; flash: boolean
  /** The open popover on this row, and which quantity, note team or batch it is for. */
  popType: PopType | undefined; popKey: QtyField | Team | string | undefined; actions: RowActions
  /** Set when the List is virtualized: the entry index the virtualizer measures this row under. */
  index?: number; measure?: (el: HTMLElement | null) => void
}
/** Memoized on plain props: opening a popover on one row re-renders that row, not all of them. */
const Row = memo(function Row({ item, d, notes, week, lastWeek, changed, sel, flash, popType, popKey, actions, index, measure }: RowProps) {
  const { subStage: sub, proc, qty: q, name } = d
  const cell = (type: PopType, opts?: PopOpts) => (e: ReactMouseEvent<HTMLButtonElement>) => { e.stopPropagation(); actions.openPop(type, item.id, e.currentTarget, opts) }
  // Opens the status selector at the missing date, from the status cell it belongs to (D-113).
  const setPlan = (e: ReactMouseEvent<HTMLButtonElement>) => {
    e.stopPropagation()
    const t = d.planTarget!, row = e.currentTarget.closest('[data-mi-row]')
    const cells = row?.querySelectorAll<HTMLElement>(t.type === 'sub' ? '.mi-c-sub button' : '.mi-c-proc button')
    actions.openPop(t.type, item.id, cells?.[t.batchIndex ?? 0] ?? cells?.[0] ?? e.currentTarget, { batchId: t.batchId, focus: t.focus })
  }
  // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- A click anywhere on the row is a pointer shortcut; the name button is the keyboard path to the same panel.
  return <div ref={measure} data-index={index} aria-rowindex={index === undefined ? undefined : index + 2} className="mi-grid mi-row" role="row" data-mi-row={item.id} data-sel={sel || undefined}
    data-flash={flash || undefined} data-mark={d.mark}
    onClick={(e) => { if (!(e.target as HTMLElement).closest('button,input')) actions.openPanel(item.id) }}>
    <span className="mi-lead" role="cell">
      {/* The approved sample (D-103): what the consultant signed off, not the submission image. */}
      {d.sample
        ? <button type="button" className="mi-thumb" aria-label={`View approved sample of ${name}`} onClick={(e) => { e.stopPropagation(); actions.openPicture({ ref: d.sample!, alt: `${name} · approved sample`, itemId: item.id }) }}>
            <Photo src={d.sample} size={52}/>{d.samples > 1 && <span className="mi-thumb-n" aria-hidden="true">{d.samples}</span>}
          </button>
        : d.photo
        ? <button type="button" className="mi-thumb" data-unapproved={!(d.omitted || d.sampleSkipped) || undefined}
            aria-label={`View submitted photo of ${name}${d.omitted || d.sampleSkipped ? '' : ', sample approval missing'}`}
            title={d.omitted || d.sampleSkipped ? undefined : 'Submitted photo · missing sample approval'}
            onClick={(e) => { e.stopPropagation(); actions.openPicture({ ref: d.photo!, alt: `${name} · submitted`, itemId: item.id }) }}>
            <Photo src={d.photo} size={52}/>{!(d.omitted || d.sampleSkipped) && <span className="mi-thumb-tag" aria-hidden="true">Unapproved</span>}
          </button>
        : d.omitted || d.sampleSkipped
        ? <span className="mi-thumb" data-empty aria-hidden="true"><ImageIcon size={16}/></span>
        : <span className="mi-nosample" title="No approved sample photo yet">Missing sample approval</span>}
    </span>
    <span className="mi-name" role="cell" onPointerEnter={(e) => { if (e.pointerType === 'mouse') actions.hoverInfo(item.id, e.currentTarget) }}
      onPointerLeave={() => actions.hoverInfo(null)}>
      <button type="button" className="mi-t" title={name} onClick={(e) => { e.stopPropagation(); actions.hoverInfo(null); actions.openPanel(item.id) }}>{name}</button>
      <span className="mi-s" data-tagged={(d.omitted || changed) || undefined}>
        {d.omitted && <span className="mi-omit-tag" title="Omitted: out of scope, not counted as late">Omitted</span>}
        {changed && <span className="mi-chg-tag" title="Changed in the app this week">Changed</span>}
        {changed && actions.askResetItem && <button type="button" className="mi-chg-reset" aria-label="Reset this week's changes"
          title="Reset this week's changes for this material" onClick={(e) => { e.stopPropagation(); actions.askResetItem!(item.id) }}>
          <RotateCcw size={10} aria-hidden="true"/>Reset
        </button>}
        <span className="mi-sub" title={d.sub || undefined}>{d.code && <b>{d.code}</b>}{d.code && d.location && <span aria-hidden="true"> · </span>}{d.location}</span>
        {d.meta && <span className="mi-meta" title={d.meta}>{d.meta}</span>}
      </span>
    </span>
    <span role="cell" className="mi-c-sub"><button type="button" className="mi-cell mi-stage-cell" aria-haspopup="dialog" aria-expanded={popType === 'sub'} aria-label={`Submission: ${stageLabel(sub)}. Change`} onClick={cell('sub')}><StagePill stage={sub}/></button></span>
    <span role="cell" className="mi-c-proc">{d.batchStages
      ? <span className="mi-proc-batches">
          {d.batchStages.map((b) => <button key={b.id} type="button" className="mi-cell mi-stage-cell mi-batch-btn" aria-haspopup="dialog" aria-expanded={popType === 'proc' && popKey === b.id}
            aria-label={`Batch ${b.index + 1} procurement: ${stageLabel(b.stage)}. Change`} onClick={cell('proc', { batchId: b.id })}>
            <span className="mi-btag" aria-hidden="true">B{b.index + 1}</span><StagePill stage={b.stage}/>
          </button>)}
        </span>
      : <button type="button" className="mi-cell mi-stage-cell" aria-haspopup="dialog" aria-expanded={popType === 'proc'} aria-label={`Procurement: ${stageLabel(proc)}. Change`} onClick={cell('proc')}><StagePill stage={proc}/></button>}</span>
    <span role="cell" className="mi-c-time"><span className="mi-time-wrap"><button type="button" className="mi-cell mi-time" aria-haspopup="dialog" aria-expanded={popType === 'next'}
      aria-label={d.timelineAria} title={d.timelineTitle} onClick={cell('next')}>
      {/* The step still to do, in its own words ("Place order"), so nothing reads as done before it is (D-69). */}
      <TimeSummary d={d} omitted={d.omitted}/>
    </button>
      {d.planTarget && <button type="button" className="mi-tm-chip mi-tm-set" data-tone="missing" aria-haspopup="dialog"
        aria-label={`Set plan date: ${d.current!.todo}`} onClick={setPlan}>Set plan date</button>}
    </span></span>
    <span role="cell" className="mi-c-qty"><span className="mi-qstats">
      {QTY_FIELDS.map(([k, short]) => {
        const exact = k === 'total' ? q.totalText ?? NUM.format(q.total) : NUM.format(q[k])
        const shown = k === 'total' && q.totalText ? q.totalText : boxNumber(q[k])
        return <button key={k} type="button" className="mi-qbox" data-k={k} data-some={(k === 'onsite' && q.onsite > 0) || undefined}
          data-text={(k === 'total' && !!q.totalText) || undefined}
          aria-haspopup="dialog" aria-expanded={popType === 'qty' && popKey === k} aria-label={`${QTY_LABEL[k]}: ${exact} ${q.unit}. Change`.replace(/ +\./, '.')}
          title={`${QTY_LABEL[k]}: ${exact} ${q.unit}`.trim()} onClick={cell('qty', { field: k })}>
          <small>{short}</small><b>{shown}{k === 'total' && q.unit && !q.totalText && <i className="mi-qunit">{q.unit}</i>}</b>
        </button>
      })}
    </span></span>
    {(['purchase', 'pm'] as Team[]).map((team) => {
      const own = notes?.filter((n) => n.team === team) ?? []
      return <span key={team} role="cell" className="mi-c-note"><button type="button" className="mi-cell mi-note" data-empty={!own.length || undefined} aria-haspopup="dialog" aria-expanded={popType === 'note' && popKey === team}
        aria-label={`${TEAM_LABEL[team]} notes: ${own.length ? own.map((n) => `${weekWithWindow(n.week, week, lastWeek)}, ${n.body}`).join('. ') : 'none'}. ${own.some((n) => n.week === week) ? 'Edit' : 'Add'} this week's note`}
        onClick={cell('note', { team })}>
        {/* An empty cell is a small "Add note" pill (D-73), not a full-width grey hover band. */}
        {own.length ? <LatestNote note={own[0]!} week={week} lastWeek={lastWeek}/> : <span className="mi-add"><Plus size={12} strokeWidth={2.4} aria-hidden="true"/>Add note</span>}
      </button></span>
    })}
  </div>
})

function BoardView({ list, ctx, onDrop }: { list: MatItem[]; ctx: RowCtx; onDrop: (id: string, to: StageId, card: HTMLElement) => void }) {
  const reduced = useMotionReduced()
  const gx = useMotionValue(0), gy = useMotionValue(0)
  const [drag, setDrag] = useState<{ id: string; w: number } | null>(null)
  const [over, setOver] = useState<StageId | null>(null)
  const { derived } = ctx
  const columns = useMemo(() => buildBoardColumns(list, derived), [list, derived])
  // The drag in progress (its window listeners) and the settle springs, so a new drag or an unmount can stop them.
  const active = useRef<{ stop: () => void } | null>(null)
  const settle = useRef<AnimationPlaybackControls[]>([])
  const generation = useRef(0)
  useEffect(() => () => { active.current?.stop(); for (const a of settle.current) a.stop() }, [])
  const start = (e: ReactPointerEvent<HTMLDivElement>, id: string) => {
    if (e.button !== 0 || active.current) return
    for (const a of settle.current) a.stop()
    settle.current = []
    const gen = ++generation.current, pointer = e.pointerId
    const card = e.currentTarget, r = card.getBoundingClientRect(), ox = e.clientX - r.left, oy = e.clientY - r.top, sx = e.clientX, sy = e.clientY
    let lifted = false, target: StageId | null = null
    // The columns' boxes, read once at lift and again only if something scrolls: hit-testing the page on every pointer
    // move (elementsFromPoint) can force a layout per frame while the ghost is moving.
    let cols: { id: StageId; r: DOMRect }[] = []
    const measureCols = () => { cols = [...document.querySelectorAll<HTMLElement>('[data-mi-col]')].map((el) => ({ id: el.dataset.miCol as StageId, r: el.getBoundingClientRect() })) }
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return
      if (!lifted) { if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return; lifted = true; measureCols(); gx.jump(r.left); gy.jump(r.top); setDrag({ id, w: r.width }) }
      gx.set(ev.clientX - ox); gy.set(ev.clientY - oy)
      const col = cols.find((c) => ev.clientX >= c.r.left && ev.clientX <= c.r.right && ev.clientY >= c.r.top && ev.clientY <= c.r.bottom)?.id ?? null
      if (target !== col) { target = col; setOver(target) }
    }
    const stop = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); removeEventListener('scroll', measureCols, true); active.current = null }
    function up(ev: PointerEvent) {
      if (ev.pointerId !== pointer) return
      stop()
      if (!lifted) { if (ev.type === 'pointerup') ctx.actions.openPanel(id); return }
      setOver(null)
      const stageNow = derived.get(id)?.stage
      if (ev.type === 'pointerup' && stageNow && target && target !== stageNow) onDrop(id, target, card)
      // Settle the lifted card onto wherever the row now lives, carrying the release velocity.
      requestAnimationFrame(() => {
        if (gen !== generation.current) return
        const home = document.querySelector<HTMLElement>(`[data-mi-card="${CSS.escape(id)}"]`)?.getBoundingClientRect() ?? r
        const opts = { type: 'spring' as const, duration: reduced ? 0.01 : 0.38, bounce: 0.14 }
        const a = animate(gx, home.left, { ...opts, velocity: gx.getVelocity() }), b = animate(gy, home.top, { ...opts, velocity: gy.getVelocity() })
        settle.current = [a, b]
        void Promise.all([a.finished, b.finished]).then(() => { if (gen === generation.current) setDrag(null) })
      })
    }
    active.current = { stop }
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up); addEventListener('scroll', measureCols, true)
  }
  const dragged = drag ? list.find((i) => i.id === drag.id) : undefined
  // Stable handlers for the memoized columns: hovering a new column during a drag re-renders the two columns whose
  // highlight changed, not all eight with every card in them (which stalled the ghost at each column crossing).
  const startRef = useRef(start)
  useLayoutEffect(() => { startRef.current = start })
  const onStart = useCallback((e: ReactPointerEvent<HTMLDivElement>, id: string) => startRef.current(e, id), [])
  const openPanel = ctx.actions.openPanel
  const ghostStage = drag ? derived.get(drag.id)?.stage : undefined
  return <div className="mi-board">
    {STAGES.map((s) => <BoardColumn key={s.id} stage={s.id} label={s.label} rows={columns[s.id]} over={over === s.id} ghost={ghostStage === s.id ? drag!.id : undefined}
      derived={derived} changed={ctx.changed} today={ctx.today} onStart={onStart} onOpen={openPanel}/>)}
    {drag && dragged && <motion.div className="mi-kc mi-ghost" style={{ x: gx, y: gy, width: drag.w }} aria-hidden="true"><BoardCard item={dragged} d={derived.get(dragged.id)!} changed={ctx.changed.has(dragged.id)} today={ctx.today}/></motion.div>}
  </div>
}
const BoardColumn = memo(function BoardColumn({ stage, label, rows, over, ghost, derived, changed, today, onStart, onOpen }: {
  stage: StageId; label: string; rows: MatItem[]; over: boolean; ghost: string | undefined; derived: Map<string, Derived>
  changed: ReadonlyMap<string, ReadonlySet<string>>; today: string
  onStart: (e: ReactPointerEvent<HTMLDivElement>, id: string) => void; onOpen: (id: string) => void
}) {
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>, id: string) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(id) } }
  return <section className="mi-col" data-mi-col={stage} data-over={over || undefined} aria-label={`${label}, ${rows.length}`}>
    <h3><span className="mi-stage" data-stage={stage}><StageIcon stage={stage} size={16}/><span>{label}</span></span><span className="mi-col-n">{rows.length}</span></h3>
    {rows.map((item) => <div key={item.id} className="mi-kc" role="button" tabIndex={0} aria-label={`${derived.get(item.id)!.name}. Open details`} data-mi-card={item.id} data-ghosted={ghost === item.id || undefined}
      onPointerDown={(e) => onStart(e, item.id)} onKeyDown={(e) => onKey(e, item.id)}>
      <BoardCard item={item} d={derived.get(item.id)!} changed={changed.has(item.id)} today={today}/>
    </div>)}
  </section>
}, (a, b) => a.stage === b.stage && a.label === b.label && a.rows === b.rows
  && a.over === b.over && a.ghost === b.ghost && a.today === b.today
  && a.onStart === b.onStart && a.onOpen === b.onOpen
  && a.rows.every((item) => a.derived.get(item.id) === b.derived.get(item.id) && a.changed.has(item.id) === b.changed.has(item.id)))
const BoardCard = memo(function BoardCard({ item, d, changed, today }: { item: MatItem; d: Derived; changed: boolean; today: string }) {
  const { qty: q, owner, current } = d
  const phRef = useRef<HTMLSpanElement>(null)
  const needsGate = !!d.photo && isStorageRef(d.photo) && typeof IntersectionObserver !== 'undefined'
  const [photoVisible, setPhotoVisible] = useState(!needsGate)
  useEffect(() => {
    if (photoVisible || !needsGate) return
    const el = phRef.current
    if (!el) return
    return observePhoto(el, () => setPhotoVisible(true))
  }, [photoVisible, needsGate, d.photo])
  // The material's first photo beside its name, as in the List; the card itself stays the drag handle, so the photo is not a button.
  return <>
    <span className="mi-kc-h">
      <span ref={phRef} className="mi-kc-ph" data-empty={!d.photo || undefined} aria-hidden="true">
        {d.photo ? <Photo src={d.photo} size={36} enabled={photoVisible}/> : <ImageIcon size={15}/>}{d.photos > 1 && <span className="mi-thumb-n">{d.photos}</span>}
      </span>
      <span className="mi-kc-tx">
        <span className="mi-t">{d.name}</span>
        <span className="mi-s">{d.omitted && <span className="mi-omit-tag">Omitted</span>}{changed && <span className="mi-chg-tag">Changed</span>}{codeOf(item)} · {NUM.format(q.onsite)}/{q.totalText ?? NUM.format(q.total)} {q.unit}</span>
      </span>
    </span>
    <span className="mi-kc-f">{owner ? <Avatar name={owner}/> : <span/>}<span className="mi-s">{current ? <><span className="mi-kc-step">{current.todo}</span> <StoneStatus stone={current} today={today}/></> : <span className="mi-due" data-tone="done">All on site</span>}</span></span>
  </>
})

/**
 * A material's full details on hover (D-103): the List row shows the name, code and location; this shows everything else
 * the workbook holds for it without opening the panel. Pointer only, so it never gets in the way of the keyboard path.
 */
function InfoCard({ item, d, anchor, section, ownerOf, onEnter, onLeave }: {
  item: MatItem; d: Derived; anchor: HTMLElement; section: SectionInfo[]; ownerOf: (name: string) => string; onEnter: () => void; onLeave: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !anchor.isConnected) return
    const r = anchor.getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight
    const right = r.right + 10 + w <= innerWidth - 8
    const left = right ? r.right + 10 : Math.max(8, Math.min(r.left, innerWidth - w - 8))
    const top = right ? Math.min(Math.max(8, r.top - 6), innerHeight - h - 8) : r.bottom + 6 + h <= innerHeight - 8 ? r.bottom + 6 : Math.max(8, r.top - h - 6)
    setPos({ left, top })
  }, [anchor, item])
  const q = d.qty
  const rows: [string, string][] = [
    ['Location', d.location], ['Brand', text(item, 'brand')], ['Specification', text(item, 'spec')], ['Source', text(item, 'source')],
    ['Quantity', qtyMeta(q)],
    ['Owner', ownerOf(d.owner)], ['Section', section.map((x) => x.label).join(' › ')],
  ]
  return <div ref={ref} className="mi-info" role="tooltip" style={pos ? { left: pos.left, top: pos.top } : { visibility: 'hidden' }}
    onPointerEnter={onEnter} onPointerLeave={onLeave}>
    <div className="mi-info-h">
      {d.code && <span className="mi-info-code">{d.code}</span>}
      <span className="mi-info-t">{d.name}</span>
    </div>
    <dl className="mi-info-kv">
      {rows.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
    </dl>
    <div className="mi-info-f">
      <StagePill stage={d.subStage}/>
      <StagePill stage={d.proc}/>
      {d.omitted && <span className="mi-omit-tag">Omitted</span>}
    </div>
  </div>
}

/* ---------------- popover: anchored to its trigger, grows from it ---------------- */
const POP_WIDTH: Partial<Record<PopType, number>> = { note: 380, qty: 280, sub: 456, proc: 456, 'stage-date': 300, activity: 520, next: 444 }
const POP_LABEL: Record<PopType, string> = {
  sub: 'Change submission stage', proc: 'Change procurement stage', 'stage-date': 'Stage completion date', next: 'Timeline', qty: 'Change quantity', owner: 'Change owner', note: 'This week\'s note',
  group: 'Group by', activity: 'Recent activity',
}
function Popover({ pop, onClose, children }: { pop: Pop; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const lastRect = useRef<DOMRect | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number; origin: string } | null>(null)
  const width = Math.min(POP_WIDTH[pop.type] ?? 250, innerWidth - 16)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    lastRect.current = pop.anchor.isConnected ? pop.anchor.getBoundingClientRect() : null
    // Placed again when its content grows (past notes, split batches), keeping its last anchor rect if the trigger swapped out.
    const place = () => {
      let r: DOMRect | null = null
      if (pop.anchor.isConnected) {
        r = pop.anchor.getBoundingClientRect()
        if (r.width > 0 || r.height > 0) lastRect.current = r
      } else if (pop.id && pop.type === 'proc') {
        const live = document.querySelector<HTMLElement>(`.mi-panel .mi-ph-bitem`) ?? document.querySelector<HTMLElement>(`[data-mi-row="${CSS.escape(pop.id)}"] .mi-c-proc button`)
        if (live) { r = live.getBoundingClientRect(); if (r.width > 0 || r.height > 0) lastRect.current = r }
      }
      const rect = r && (r.width > 0 || r.height > 0) ? r : lastRect.current
      if (!rect) return
      // Its real width: the date and move-back steps are narrower than the list of stages (D-113).
      const h = el.offsetHeight, w = el.offsetWidth || width
      const left = Math.min(Math.max(8, rect.left), innerWidth - w - 8)
      const below = rect.bottom + 6 + h <= innerHeight - 8 || rect.top - h - 6 < 8
      const top = below ? Math.min(rect.bottom + 6, Math.max(8, innerHeight - 8 - h)) : rect.top - h - 6
      const next = { left, top: Math.max(8, top), origin: `${Math.min(w, Math.max(0, rect.left + rect.width / 2 - left))}px ${below ? '0' : '100%'}` }
      setPos((cur) => cur && cur.left === next.left && cur.top === next.top && cur.origin === next.origin ? cur : next)
    }
    place()
    const ro = new ResizeObserver(place)
    ro.observe(el)
    return () => ro.disconnect()
  }, [pop, width])
  // Focus moves in once per popover, not again each time it is placed.
  const focusedFor = useRef<Pop | null>(null)
  useEffect(() => {
    if (!pos || focusedFor.current === pop) return
    focusedFor.current = pop
    const first = ref.current?.querySelector<HTMLElement>('[data-planfocus]') ?? ref.current?.querySelector<HTMLElement>('[data-autofocus]') ?? ref.current?.querySelector<HTMLElement>('button,input,textarea')
    first?.focus({ preventScroll: true })
  }, [pos, pop])
  const pointerInside = useRef(false)
  const dragGrace = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(dragGrace.current), [])
  useEffect(() => {
    // The Undo toast belongs to whatever is open: using it leaves the popover in place (D-113).
    const outside = (t: Node | null) => !!t && !ref.current?.contains(t) && (!pop.anchor.isConnected || !pop.anchor.contains(t)) && !(t instanceof Element && t.closest('.mi-toast'))
    const down = (e: PointerEvent) => {
      const t = e.target as Node | null
      if (t && ref.current?.contains(t)) {
        clearTimeout(dragGrace.current)
        pointerInside.current = true
        return
      }
      pointerInside.current = false
      if (outside(t)) onClose()
    }
    const up = () => {
      if (!pointerInside.current) return
      clearTimeout(dragGrace.current)
      dragGrace.current = setTimeout(() => { pointerInside.current = false }, 150)
    }
    const scroll = (e: Event) => {
      if (ref.current?.contains(e.target as Node) || pointerInside.current) return
      onClose()
    }
    // Tabbing out of the popover (to another row's cell, say) closes it, as a click outside does.
    const blur = (e: FocusEvent) => { const t = e.relatedTarget as Node | null; if (t && outside(t)) onClose() }
    const el = ref.current
    addEventListener('pointerdown', down, true); addEventListener('pointerup', up, true); addEventListener('pointercancel', up, true)
    addEventListener('scroll', scroll, true); addEventListener('resize', onClose); el?.addEventListener('focusout', blur)
    return () => {
      removeEventListener('pointerdown', down, true); removeEventListener('pointerup', up, true); removeEventListener('pointercancel', up, true)
      removeEventListener('scroll', scroll, true); removeEventListener('resize', onClose); el?.removeEventListener('focusout', blur)
    }
  }, [pop, onClose])
  useEffect(() => () => { if (pop.anchor.isConnected && (document.activeElement === document.body || ref.current?.contains(document.activeElement))) pop.anchor.focus?.({ preventScroll: true }) }, [pop])
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || (e.target as HTMLElement).closest('input')) return
    const opts = [...(ref.current?.querySelectorAll<HTMLElement>('.mi-opt') ?? [])]
    if (!opts.length) return
    e.preventDefault()
    const i = opts.indexOf(document.activeElement as HTMLElement)
    opts[(i + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length]!.focus()
  }
  // Focusable, so a press on its text leaves focus here. Otherwise it goes to the page's focusable <main>, which reads as tabbing out.
  // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Arrow keys move between the menu options inside this dialog.
  return <div ref={ref} className="mi-pop" role="dialog" tabIndex={-1} aria-label={POP_LABEL[pop.type]} data-type={pop.type} data-on={pos ? '' : undefined} onKeyDown={onKey}
    style={{ width, left: pos?.left ?? -9999, top: pos?.top ?? 0, transformOrigin: pos?.origin }}>{children}</div>
}
function Opt({ on, onClick, children, autoFocus }: { on?: boolean; onClick: () => void; children: ReactNode; autoFocus?: boolean }) {
  return <button type="button" className="mi-opt" onClick={onClick} data-autofocus={autoFocus || undefined} aria-current={on || undefined}>{children}<span className="mi-opt-chk">{on && <Check size={13} aria-hidden="true"/>}</span></button>
}

interface PopBodyProps {
  pop: Pop; item: MatItem | null; today: string; owners: string[]; group: Group; week: string; remarks: Record<string, string>; hasOwner: boolean
  /** The popover's material's notes, every team and week, for the note popover's "Past notes". */
  notes: Note[] | undefined
  onSub: (to: SubStage, on?: string, explicit?: boolean) => void
  onProc: (to: ProcStage, on?: string, explicit?: boolean) => void
  onBatchProc: (batchId: string, to: BatchProcStage, on?: string, explicit?: boolean) => void
  onBoardMove: (to: MoveStage, on: string) => void
  onEditDates: () => void
  onTimelineSub: (to: SubStage, on?: string, explicit?: boolean, message?: string) => void
  onTimelineProc: (to: Exclude<ProcStage, 'partial'>, on?: string, explicit?: boolean, message?: string) => void
  onTimelineDate: (key: EditableColKey, value: string) => void; onTimelinePlan: (at: DateTarget, value: string) => void
  onTimelineBatches: (change: (list: Batch[]) => Batch[], message: string) => void; onSkipSample: (skip: boolean) => void
  onSetQty: (field: QtyField, v: number) => void; onOwner: (name: string) => void; onNote: (team: Team, body: string) => void
  onGroup: (g: Group) => void
  onClose: () => void; ownerOf: (name: string) => string; onCopyNote: () => void
  activity: MatLog[]; people: Record<string, string>; byId: Map<string, MatItem>; onOpenItem: (id: string) => void
  canRevert: (entry: MatLog) => boolean; onRevert: (entry: MatLog) => void
}
function PopBody(p: PopBodyProps) {
  const { pop, item } = p
  const team: Team = pop.team ?? 'purchase'
  // Keyed by popover type, row and team (see MatItems), so a draft never carries over to another material or team.
  const [body, setBody] = useState(() => item ? p.remarks[remarkKey(item.id, team, p.week)] ?? '' : '')
  const stepActions = (it: MatItem) => makeTimelineActions(it, {
    onDate: p.onTimelineDate, onPlan: p.onTimelinePlan, onSub: p.onTimelineSub,
    onProc: p.onTimelineProc, onBatches: p.onTimelineBatches, onSkipSample: p.onSkipSample,
  })
  if (pop.type === 'sub' && item) {
    return <SubPop key={item.id} item={item} today={p.today} onSub={p.onSub} act={stepActions(item)} focus={pop.focus}/>
  }
  if (pop.type === 'proc' && item) {
    return <ProcPop key={`${item.id}:${pop.batchId ?? ''}`} item={item} today={p.today} initialBatch={pop.batchId}
      onProc={p.onProc} onBatchProc={p.onBatchProc} act={stepActions(item)} focus={pop.focus}/>
  }
  if (pop.type === 'stage-date' && item && pop.targetStage) {
    const target = pop.targetStage
    return <StageDateStep stage={target} today={p.today} initial={stageRecordedDate(item, target)}
      prompt={STAGE_DATE_PROMPT[target] ?? 'When was this stage completed?'}
      onConfirm={(on) => p.onBoardMove(target, on)}/>
  }
  if (pop.type === 'next' && item) {
    return <TimelinePop key={item.id} item={item} today={p.today} onEditDates={p.onEditDates}/>
  }
  if (pop.type === 'qty' && item) {
    const q = qtyOf(item), field = pop.field ?? 'onsite', rem = Math.max(0, q.total - q.onsite)
    return <div className="mi-pad">
      {field === 'total' && <p className="mi-boq-hint"><Lock size={12} aria-hidden="true"/>Contract quantity. Changing it asks you to confirm.</p>}
      <SetOnsite key={`${item.id}:${field}`} label={QTY_LABEL[field]} value={q[field]} unit={q.unit} guard={field === 'total'} onSet={(v) => p.onSetQty(field, v)}/>
      <p className="mi-faint mi-small">{field !== 'onsite' ? `On site ${NUM.format(q.onsite)} · total ${q.totalText ?? NUM.format(q.total)}`
        : q.totalText ? `${NUM.format(q.onsite)} on site · total in the workbook: ${q.totalText}`
        : `${NUM.format(q.onsite)} of ${NUM.format(q.total)} on site · ${NUM.format(rem)} to go`}</p>
    </div>
  }
  if (pop.type === 'owner' && item) {
    return <OwnerPop key={item.id} current={p.ownerOf(text(item, 'pic'))} owners={p.owners} onOwner={p.onOwner} onClose={p.onClose}/>
  }
  if (pop.type === 'note' && item) {
    // The team is the column the note was opened from (D-78), so the popover has no team switch.
    const saved = p.remarks[remarkKey(item.id, team, p.week)] ?? ''
    const dirty = body.trim() !== saved.trim()
    const save = () => p.onNote(team, body)
    // The two latest notes before this week, whatever their age (D-80), oldest first so the page reads down to this week.
    const earlier = (p.notes ?? []).filter((n) => n.team === team && n.week !== p.week).slice(0, 2).reverse()
    const name = text(item, 'description') || codeOf(item)
    return <div className="mi-np">
      <div className="mi-np-head">
        <span className="mi-np-t">{TEAM_LABEL[team]} notes</span>
        <span className="mi-np-m" title={name}>{name}</span>
      </div>
      {earlier.length ? <ol className="mi-np-hist" aria-label={`Earlier ${TEAM_LABEL[team]} notes`}>
        {earlier.map((n) => <li key={n.week}>
          <div className="mi-wk"><WeekLabel week={n.week} current={p.week}/>{n.by && <span className="mi-np-by"> · {n.by}</span>}</div>
          <div className="mi-b">{n.body}</div>
          <CopyNoteButton text={n.body} label={`Copy ${weekName(n.week, p.week)} note`} onCopied={p.onCopyNote}/>
        </li>)}
      </ol> : <p className="mi-np-none">No earlier notes.</p>}
      <div className="mi-np-now"><span>This week</span><span className="mi-np-wk">{weekWindow(p.week)}</span></div>
      <textarea className="mi-compose" aria-label={`${TEAM_LABEL[team]} note for this week`} placeholder="What happened this week?" value={body} maxLength={2000} data-autofocus
        onChange={(e) => setBody(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save() } }}/>
      <div className="mi-np-foot">
        <span className="mi-np-keys" aria-hidden="true"><kbd>↵</kbd> Save<span className="mi-np-dot">·</span><kbd>⇧</kbd><kbd>↵</kbd> New line</span>
        <button type="button" className="mi-btn" data-primary disabled={!dirty} onClick={save}>{saved && !body.trim() ? 'Remove note' : 'Save'}</button>
      </div>
    </div>
  }
  if (pop.type === 'group') return <><div className="mi-pop-t">Group by</div>{GROUPS.filter(([g]) => p.hasOwner || g !== 'owner').map(([g, l]) => <Opt key={g} on={p.group === g} autoFocus={p.group === g} onClick={() => p.onGroup(g)}><span>{l}</span></Opt>)}</>
  if (pop.type === 'activity') return <>
    <div className="mi-pop-t mi-af-title">
      <div><b>Activity</b><span>Last two weeks</span></div>
    </div>
    <ActivityFeed entries={p.activity} people={p.people} byId={p.byId} showItem filterable
      canRevert={p.canRevert} onRevert={p.onRevert} onOpenItem={p.onOpenItem}/>
  </>
  return null
}

/**
 * Completion-date step shown inside Submission, Procurement, and Board-drop popovers (D-100):
 * instead of assuming today, asks when the stage was completed with 1-click Today / Yesterday and a date picker.
 */
function StageDateStep({ stage, badge, today, initial, prompt, onBack, onConfirm }: {
  stage: ChipStage; badge?: string; today: string; initial?: string; prompt: string; onBack?: () => void; onConfirm: (iso: string) => void
}) {
  const yesterday = addDaysIso(today, -1)
  const [picked, setPicked] = useState(() => (initial && realYear(initial) ? initial : today))
  const valid = realYear(picked)
  return <div className="mi-sd">
    <div className="mi-sd-top">
      {onBack && <button type="button" className="mi-sd-back" onClick={onBack} aria-label="Back to stages"><ArrowLeft size={13} aria-hidden="true"/>Back</button>}
      <StagePill stage={stage}/>
      {badge && <span className="mi-sd-badge">{badge}</span>}
    </div>
    <p className="mi-sd-q">{prompt}</p>
    <div className="mi-sd-quick">
      <button type="button" className="mi-sd-qbtn" data-autofocus onClick={() => onConfirm(today)}>
        <b>Today</b><span>{shortDate(today)}</span>
      </button>
      <button type="button" className="mi-sd-qbtn" onClick={() => onConfirm(yesterday)}>
        <b>Yesterday</b><span>{shortDate(yesterday)}</span>
      </button>
    </div>
    <form className="mi-sd-custom" onSubmit={(e) => { e.preventDefault(); if (valid) onConfirm(picked) }}>
      <div className="mi-sd-row">
        <input type="date" className="mi-field" aria-label="Completion date" value={picked}
          onChange={(e) => setPicked(e.target.value)}/>
        <button type="submit" className="mi-btn" data-primary disabled={!valid}>Save</button>
      </div>
    </form>
  </div>
}

/**
 * Confirmation step shown inside Submission and Procurement popovers when moving a stage backward (D-101).
 */
function StageBackConfirm({ from, to, badge, warning, onBack, onConfirm }: {
  from: ChipStage; to: ChipStage; badge?: string; warning: string; onBack: () => void; onConfirm: () => void
}) {
  return <div className="mi-sd mi-sb" role="group" aria-label="Move stage backward?">
    <div className="mi-sd-top">
      <button type="button" className="mi-sd-back" onClick={onBack} aria-label="Back to stages"><ArrowLeft size={13} aria-hidden="true"/>Back</button>
      {badge && <span className="mi-sd-badge">{badge}</span>}
    </div>
    <p className="mi-sd-q">Move stage backward?</p>
    <div className="mi-sb-flow">
      <StagePill stage={from}/>
      <ArrowRight size={13} className="mi-sb-arrow" aria-label="to"/>
      <StagePill stage={to}/>
    </div>
    <p className="mi-sb-warn">{warning}</p>
    <div className="mi-sb-acts">
      <button type="button" className="mi-btn" onClick={onBack}>Cancel</button>
      <button type="button" className="mi-btn" data-danger data-autofocus onClick={onConfirm}>Move back</button>
    </div>
  </div>
}

async function copyText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
      return true
    }
  } catch {
    // Fall back to execCommand when Clipboard API is unavailable or blocked.
  }
  const ta = document.createElement('textarea')
  ta.value = value
  ta.setAttribute('readonly', '')
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try { ok = document.execCommand('copy') } catch { ok = false }
  ta.remove()
  return ok
}

function CopyNoteButton({ text: noteBody, label, onCopied }: { text: string; label: string; onCopied?: () => void }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const onCopy = async (e: ReactMouseEvent<HTMLButtonElement>) => {
    e.stopPropagation()
    if (!(await copyText(noteBody))) return
    setCopied(true)
    onCopied?.()
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(false), 1500)
  }
  return <button type="button" className="mi-np-copy" data-copied={copied || undefined}
    aria-label={copied ? 'Copied' : label} title={copied ? 'Copied' : 'Copy note'} onClick={(e) => void onCopy(e)}>
    {copied ? <Check size={13} aria-hidden="true"/> : <Copy size={13} aria-hidden="true"/>}
  </button>
}

function OwnerPop({ current, owners, onOwner, onClose }: {
  current: string; owners: string[]; onOwner: (name: string) => void; onClose: () => void
}) {
  const [pending, setPending] = useState<string | null>(null)
  const confirmBtn = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (pending) confirmBtn.current?.focus({ preventScroll: true })
  }, [pending])
  const currentKey = ownerKey(current)
  if (pending) {
    const switching = !!currentKey
    return <div className="mi-sd mi-sb" role="group" aria-label={switching ? 'Switch owner?' : 'Assign owner?'}>
      <div className="mi-sd-top">
        <button type="button" className="mi-sd-back" onClick={() => setPending(null)} aria-label="Back to owners"><ArrowLeft size={13} aria-hidden="true"/>Back</button>
      </div>
      <p className="mi-sd-q">{switching ? 'Switch owner?' : 'Assign owner?'}</p>
      <div className="mi-sb-flow mi-owner-flow">
        {switching ? <span className="mi-who"><Avatar name={current}/><span>{current}</span></span> : <span className="mi-faint">Unassigned</span>}
        <ArrowRight size={13} className="mi-sb-arrow" aria-label="to"/>
        <span className="mi-who"><Avatar name={pending}/><span>{pending}</span></span>
      </div>
      <div className="mi-sb-acts">
        <button type="button" className="mi-btn" onClick={() => setPending(null)}>Cancel</button>
        <button ref={confirmBtn} type="button" className="mi-btn" data-primary onClick={() => onOwner(pending)}>
          {switching ? 'Switch owner' : 'Assign owner'}
        </button>
      </div>
    </div>
  }
  return <>
    <div className="mi-pop-t">Owner</div>
    {owners.map((o) => <Opt key={o} on={ownerKey(o) === currentKey} autoFocus={ownerKey(o) === currentKey} onClick={() => {
      if (ownerKey(o) === currentKey) onClose()
      else setPending(o)
    }}><Avatar name={o}/><span>{o}</span></Opt>)}
    {!owners.length && <p className="mi-pad mi-faint">No owners on this sheet yet.</p>}
  </>
}

/** The step due now, or the next one in each batch once ordered: the steps whose missing plan date is flagged in red. */
function stepsDue(item: MatItem, today: string): ReadonlySet<Stone> {
  if (effectiveMark(item) === 'omit') return new Set()
  const stones = stonesOf(item, today), current = currentStone(stones)
  const out = new Set<Stone>(current ? [current] : [])
  if (stones.some((s) => s.key === 'ordered' && s.done)) {
    for (const g of stoneGroups(stones)) {
      const next = g.stones[0]!.batch ? g.stones.find((s) => !s.done && !s.skipped) : undefined
      if (next) out.add(next)
    }
  }
  return out
}

/** One step's dates beside its stage (D-111), in the popover's two columns: the plan date, and the actual date once it has
 * happened. A dash holds the place wherever there is no date to enter, so every row fills both columns. */
function StepDates({ step: s, act, warn, always, focus }: { step: Stone | undefined; act: TimelineActions; warn?: boolean; always?: boolean; focus?: StepFocus }) {
  const target = s && focus?.key === s.key ? (focus.actual ? 'actual' : 'plan') : null
  const none = <span className="mi-stepd-none" aria-hidden="true">–</span>
  return <span className="mi-stepd">
    <span className="mi-stepd-c">{s?.planAt
      ? <TimelineDate label={`${stoneTitle(s)} plan date`} value={s.plan} empty="+ Plan" warn={warn && !s.done} target={target === 'plan'} onSave={(v) => act.onPlan(s, v)}/>
      : none}</span>
    <span className="mi-stepd-c">{s?.doneAt && (s.done || always)
      ? <TimelineDate label={`${stoneTitle(s)} actual date`} value={s.date} empty="+ Actual" target={target === 'actual'} onSave={(v) => act.onActual(s, v)}/>
      : none}</span>
  </span>
}

/** A popover's title over its stages, naming the two date columns. */
function StageHead({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="mi-pop-t mi-stagehead">
    <span className="mi-stagehead-t">{title}{children}</span>
    <span className="mi-stepd" aria-hidden="true"><span className="mi-stepd-c">Plan</span><span className="mi-stepd-c">Actual</span></span>
  </div>
}

/** The selector lists Not required first (D-117). Only the listing: SUB_STAGES stays in track order, which decides what counts as moving back. */
const SUB_LISTED: readonly SubStage[] = ['notreq', ...SUB_STAGES.filter((id) => id !== 'notreq')]

function SubPop({ item, today, onSub, act, focus }: { item: MatItem; today: string; onSub: (to: SubStage, on?: string, explicit?: boolean) => void; act: TimelineActions; focus?: StepFocus }) {
  const current: SubStage = submissionOf(item)
  const [picking, setPicking] = useState<SubStage | null>(null)
  const [backing, setBacking] = useState<SubStage | null>(null)
  if (backing) {
    return <StageBackConfirm from={current} to={backing} warning={subBackWarning(current, backing)}
      onBack={() => setBacking(null)} onConfirm={() => onSub(backing, today, false)}/>
  }
  if (picking) {
    return <StageDateStep stage={picking} today={today} initial={stageRecordedDate(item, picking)}
      prompt={STAGE_DATE_PROMPT[picking] ?? 'When was this completed?'}
      onBack={() => setPicking(null)} onConfirm={(on) => onSub(picking, on, true)}/>
  }
  const stones = stonesOf(item, today), due = stepsDue(item, today), omitted = effectiveMark(item) === 'omit'
  const step = (key: string) => stones.find((s) => s.key === key)!
  const dated: Partial<Record<SubStage, Stone>> = { review: step('submitted'), approved: step('approved') }
  const sample = [step('sampleSub'), step('sample')]
  const noSample = sample.every((s) => s.skipped), canSkip = !omitted && !sample.some((s) => s.done)
  return <>
    <StageHead title="Submission"/>
    {SUB_LISTED.map((id) => {
      const s = dated[id]
      return <div key={id} className="mi-stagerow" data-stage={id}>
        <Opt on={id === current} autoFocus={id === current} onClick={() => {
          if (isSubBackward(current, id)) setBacking(id)
          else if (DATED_STAGES.has(id)) setPicking(id)
          else onSub(id)
        }}>
          <span className="mi-opt-stage"><StagePill stage={id}/></span>
        </Opt>
        <StepDates step={s?.skipped ? undefined : s} act={act} warn={!!s && due.has(s)} focus={focus}/>
      </div>
    })}
    <div className="mi-sample" role="group" aria-label="Sample">
      <div className="mi-sample-h">
        <span>Sample</span>
        {noSample && <span className="mi-faint">Not required</span>}
        {canSkip && <button type="button" className="mi-sample-skip" onClick={() => act.onSkip(sample[0]!)}>{noSample ? 'Require' : 'Skip'}</button>}
      </div>
      {!noSample && sample.map((s) => <div key={s.key} className="mi-stagerow mi-sample-r">
        <span className="mi-sample-t">{s.title}</span>
        <StepDates step={s} act={act} warn={due.has(s)} focus={focus} always/>
      </div>)}
    </div>
  </>
}

/** The batch a split material opens on: the first one still to arrive. */
const openBatchId = (batches: Batch[]) => (batches.find((b) => batchStage(b) !== 'onsite') ?? batches[0]!).id

function ProcPop({ item, today, initialBatch, onProc, onBatchProc, act, focus }: {
  item: MatItem; today: string; initialBatch?: string; focus?: StepFocus
  onProc: (to: ProcStage, on?: string, explicit?: boolean) => void
  onBatchProc: (batchId: string, to: BatchProcStage, on?: string, explicit?: boolean) => void
  act: TimelineActions
}) {
  const { batches, stored } = batchesOf(item)
  const many = batches.length > 1
  const [scope, setScope] = useState<string>(() => batches.find((b) => b.id === initialBatch)?.id ?? openBatchId(batches))
  const [picking, setPicking] = useState<{ to: Exclude<ProcStage, 'none' | 'partial'>; batchId: string | null; shared: boolean } | null>(null)
  const [backing, setBacking] = useState<{ from: ProcStage; to: Exclude<ProcStage, 'partial'>; batchId: string | null } | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  // A split material is always worked one batch at a time; there is no all-batches view (D-112).
  const activeBatch = many ? batches.find((b) => b.id === scope) ?? batches.find((b) => b.id === openBatchId(batches))! : null
  const activeIndex = activeBatch ? batches.indexOf(activeBatch) : -1
  const q = qtyOf(item), qtys = many ? batchQty(batches, orderBase(q)) : []
  const whole: ProcStage = procurementOf(item)
  const current: ProcStage = activeBatch ? batchProcStage(item, activeBatch) : whole
  const ids: readonly ProcStage[] = many ? PROC_STAGES.filter((id) => id !== 'partial') : PROC_STAGES
  const omitted = effectiveMark(item) === 'omit'
  const stones = stonesOf(item, today), due = stepsDue(item, today)
  /** The timeline step a stage reaches: the order for the whole material, the rest per batch. */
  const stepOf = (id: ProcStage): Stone | undefined => {
    if (id === 'ordered') return stones.find((s) => s.key === 'ordered')
    const at = BATCH_STEPS.find((x) => x.stage === id), batch = activeBatch ?? batches[0]!
    return at ? stones.find((s) => s.key === `${batch.id}:${at.key}`) : undefined
  }
  const pick = (id: ProcStage) => {
    // Partly on site is set by quantity.
    if (id === 'partial') { onProc(id); return }
    // Not ordered takes the order back, so it applies to the whole material from any batch.
    if (id === 'none') {
      if (isProcBackward(current, id)) setBacking({ from: whole, to: id, batchId: null })
      else onProc(id)
      return
    }
    // One order covers every batch, so its date is asked for the material as a whole.
    if (isProcBackward(current, id)) setBacking({ from: current, to: id, batchId: activeBatch?.id ?? null })
    else setPicking({ to: id, batchId: activeBatch?.id ?? null, shared: many && id === 'ordered' })
  }
  const badgeFor = (batchId: string | null, shared = false) => !many ? undefined
    : shared || !batchId ? `All ${batches.length} batches` : `Batch ${batches.findIndex((b) => b.id === batchId) + 1}`

  if (backing) {
    return <StageBackConfirm from={backing.from} to={backing.to} badge={badgeFor(backing.batchId)} warning={procBackWarning(backing.to)}
      onBack={() => setBacking(null)}
      onConfirm={() => {
        if (backing.batchId) onBatchProc(backing.batchId, backing.to as BatchProcStage, today, false)
        else onProc(backing.to, today, false)
      }}/>
  }

  if (picking) {
    return <StageDateStep stage={picking.to} badge={badgeFor(picking.batchId, picking.shared)} today={today}
      initial={stageRecordedDate(item, picking.to, picking.batchId ?? undefined)}
      prompt={STAGE_DATE_PROMPT[picking.to] ?? 'When was this completed?'}
      onBack={() => setPicking(null)}
      onConfirm={(on) => {
        if (picking.batchId) onBatchProc(picking.batchId, picking.to as BatchProcStage, on, true)
        else onProc(picking.to, on, true)
      }}/>
  }

  const removeIndex = removing ? batches.findIndex((b) => b.id === removing) : -1
  if (removeIndex >= 0) {
    const qty = qtys[removeIndex] ?? 0
    return <div className="mi-sd mi-sb" role="group" aria-label={`Remove Batch ${removeIndex + 1}?`}>
      <div className="mi-sd-top">
        <button type="button" className="mi-sd-back" onClick={() => setRemoving(null)} aria-label="Back to stages"><ArrowLeft size={13} aria-hidden="true"/>Back</button>
      </div>
      <p className="mi-sd-q">Remove Batch {removeIndex + 1}?</p>
      <p className="mi-sb-warn">{qty > 0 && `${NUM.format(qty)}${q.unit ? ` ${q.unit}` : ''}. `}{batches.length === 2
        ? 'Its recorded dates will be removed and this material will return to a single batch.'
        : 'Its quantity and recorded dates will be removed. The remaining batches will stay.'}</p>
      <div className="mi-sb-acts">
        <button type="button" className="mi-btn" onClick={() => setRemoving(null)}>Cancel</button>
        <button type="button" className="mi-btn" data-danger data-autofocus onClick={() => {
          setScope(openBatchId(batches.filter((b) => b.id !== removing)))
          act.onBatch(removing!, null); setRemoving(null)
        }}>Remove batch</button>
      </div>
    </div>
  }

  const addBatch = () => {
    const next = withNewBatch(item)
    // Splitting opens the first batch still to arrive; adding another opens the new one.
    setScope(many ? next.at(-1)!.id : openBatchId(next))
    act.onAddBatch()
  }
  const add = !omitted && <button type="button" className="mi-split-btn" onClick={addBatch}><Plus size={14} strokeWidth={2.6} aria-hidden="true"/>{many ? 'Add batch' : 'Split batches'}</button>

  return <>
    <StageHead title="Procurement">
      {activeBatch && q.total > 0 && <span className="mi-proc-q">{NUM.format(qtys[activeIndex]!)}{q.unit ? ` ${q.unit}` : ''}</span>}
    </StageHead>
    {activeBatch && <BatchTabs item={item} batches={batches} active={activeBatch.id} onSelect={setScope}/>}
    {ids.map((id) => {
      const s = stepOf(id)
      return <div key={id} className="mi-stagerow" data-stage={id} title={activeBatch && (id === 'none' || id === 'ordered') ? 'One order for all batches' : undefined}>
        <Opt on={id === current} autoFocus={id === current} onClick={() => pick(id)}>
          <span className="mi-opt-stage"><StagePill stage={id}/></span>
        </Opt>
        <StepDates step={s} act={act} warn={!!s && due.has(s)} focus={focus}/>
      </div>
    })}
    {!activeBatch ? add && <div className="mi-proc-foot">
      <span className="mi-spacer"/>
      {add}
    </div> : !omitted && <div className="mi-proc-foot">
      <span className="mi-stepd-k">Quantity</span>
      <BatchQty key={`${item.id}:${activeBatch.id}`} value={qtys[activeIndex]!} set={typeof activeBatch.qty === 'number'} unit={q.unit}
        onSave={(v) => act.onBatch(activeBatch.id, { qty: v })}/>
      <span className="mi-spacer"/>
      {stored && <button type="button" className="mi-proc-rm" aria-label={`Remove batch ${activeIndex + 1}`} onClick={() => setRemoving(activeBatch.id)}>Remove batch</button>}
      {add}
    </div>}
  </>
}

/** A split material's batches: one equal segment each, marked with the hue of the stage it has reached. */
function BatchTabs({ item, batches, active, onSelect }: { item: MatItem; batches: Batch[]; active: string; onSelect: (id: string) => void }) {
  const list = useRef<HTMLDivElement>(null)
  // Fades whichever side has more batches than fit.
  const edges = () => {
    const el = list.current
    if (!el) return
    el.toggleAttribute('data-more-start', el.scrollLeft > 4)
    el.toggleAttribute('data-more-end', el.scrollLeft + el.clientWidth < el.scrollWidth - 4)
  }
  // Keeps the selected batch in view when there are more than fit.
  useLayoutEffect(() => {
    const el = list.current, tab = el?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!el || !tab) return
    const left = tab.offsetLeft, right = left + tab.offsetWidth
    if (left < el.scrollLeft) el.scrollLeft = left - 2
    else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth + 2
    edges()
  }, [active, batches.length])
  const move = (e: ReactKeyboardEvent<HTMLButtonElement>, i: number) => {
    const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!by) return
    e.preventDefault()
    const to = (i + by + batches.length) % batches.length
    onSelect(batches[to]!.id)
    list.current?.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus()
  }
  return <div ref={list} className="mi-proc-tabs" role="tablist" aria-label="Batch" onScroll={edges}>
    {batches.map((b, i) => {
      const stage = batchProcStage(item, b), on = b.id === active
      return <button key={b.id} type="button" role="tab" aria-selected={on} tabIndex={on ? 0 : -1} title={stageLabel(stage)}
        onClick={() => onSelect(b.id)} onKeyDown={(e) => move(e, i)}>
        <span className="mi-dot" data-stage={stage} aria-hidden="true"/>Batch {i + 1}
      </button>
    })}
  </div>
}

function SetOnsite({ label = 'Total on site', value, unit, onSet, guard }: { label?: string; value: number; unit: string; onSet: (v: number) => void; guard?: boolean }) {
  const [v, setV] = useState(String(value))
  const [asking, setAsking] = useState(false)
  const x = Number(v.replace(/,/g, ''))
  const ok = v.trim() !== '' && Number.isFinite(x) && x >= 0
  // Total by BOQ (guard) asks first (D-80): it is the contract quantity, not a progress figure.
  const set = () => { if (ok && x !== value) { if (guard) setAsking(true); else onSet(x) } }
  if (asking) return <BoqConfirm from={value} to={x} unit={unit} onCancel={() => setAsking(false)} onConfirm={() => onSet(x)}/>
  return <form onSubmit={(e) => { e.preventDefault(); set() }}>
    <label className="mi-l" htmlFor="mi-set">{label}{unit ? ` (${unit})` : ''}</label>
    <div className="mi-row2"><input id="mi-set" className="mi-field" inputMode="decimal" value={v} data-autofocus onFocus={(e) => e.currentTarget.select()} onChange={(e) => setV(e.target.value)}/>
      <button type="submit" className="mi-btn" data-primary disabled={!ok || x === value}>Set</button></div>
  </form>
}
/** The four quantities, as the List shows them in a 2×2 grid and as their popover names them (D-69). */
type QtyField = 'total' | 'po' | 'shd' | 'onsite'
/** Short labels for the one-line quantity boxes (D-79); the full names (QTY_LABEL) are in each box's tooltip and name. */
const QTY_FIELDS: [QtyField, string][] = [['total', 'BOQ'], ['po', 'Ordered'], ['shd', 'SHD'], ['onsite', 'On site']]
/** Each 2×2 box is about 94–116 px wide: from 1,000,000 up a value is written compactly (1.28M); the tooltip and popover keep it exact. */
const COMPACT = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 3 })
const boxNumber = (v: number) => Math.abs(v) >= 1e6 ? COMPACT.format(v) : NUM.format(v)
const QTY_LABEL: Record<QtyField, string> = { total: 'Total by BOQ', po: 'Ordered', shd: 'Approved SHD', onsite: 'On site' }
/**
 * One team's note for its List column (D-80): the latest note, up to four lines (D-129). It stays until a newer note replaces it;
 * the popover shows the two before it.
 */
function LatestNote({ note, week, lastWeek }: { note: Note; week: string; lastWeek: string }) {
  return <span className="mi-nl-one" data-old={note.week !== week || undefined}
    title={`${weekWithWindow(note.week, week, lastWeek)}${note.by ? ` · ${note.by}` : ''}\n${note.body}`}>{note.body}</span>
}
/**
 * A crisp Apple date pill (D-90): shows the formatted date ("10 Jul 2026") or a quiet placeholder ("Set plan" / "Add date"),
 * opens the native calendar on click, and saves as soon as a complete 20xx date is chosen (never mid-keystroke). Filled pills
 * expose an inline clear button on hover/focus.
 */
function TimelineDate({ label, value, empty, warn, prominent, target, onSave }: {
  label: string; value: string; empty: string; warn?: boolean; prominent?: boolean; target?: boolean; onSave: (v: string) => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState(value)
  useEffect(() => { setDraft(value) }, [value])
  const filled = !!value && realYear(value)
  return <span className="mi-dp" data-filled={filled || undefined} data-warn={(warn && !filled) || undefined} data-prominent={prominent || undefined}>
    <span className="mi-dp-face" aria-hidden="true">
      <CalendarDays size={prominent ? 13 : 12} strokeWidth={2.2}/>
      <span>{filled ? fullDate(value) : empty}</span>
    </span>
    <input ref={ref} type="date" className="mi-dp-in" aria-label={label} value={draft} data-planfocus={target || undefined}
      onClick={() => { try { ref.current?.showPicker() } catch { /* older browsers open it themselves */ } }}
      onChange={(e) => {
        const next = e.target.value
        setDraft(next)
        if ((next === '' || realYear(next)) && next !== value) onSave(next)
      }}/>
    {filled && <button type="button" className="mi-dp-x" aria-label={`Clear ${label}`} onClick={(e) => { e.stopPropagation(); onSave('') }}><X size={10} strokeWidth={2.5} aria-hidden="true"/></button>}
  </span>
}

/* ---------------- detail panel: non-modal, slides in from the right and leaves the same way ---------------- */
interface PanelProps {
  item: MatItem | null; ctx: RowCtx; section: SectionInfo[]; week: string; remarks: Record<string, string>
  onClose: () => void; onNav: (dir: number) => void
  onQty: (item: MatItem, key: CellKey, value: number) => void
  onToggleOmit: (item: MatItem) => void
  onDelete?: (item: MatItem) => void
  onNote: (id: string, team: Team, body: string) => Promise<void>
  onDetail: (item: MatItem, key: EditableColKey, value: string, label: string) => void
  onAddPhotos: (item: MatItem, set: ImageSet, nextRefs: string[], uploadedRefs: string[]) => Promise<void>
  onRemovePhoto: (item: MatItem, set: ImageSet, index: number) => void
}
function Panel(props: PanelProps) {
  const { item, onClose } = props
  const reduced = useMotionReduced()
  const x = useMotionValue(9999)
  const ref = useRef<HTMLElement>(null)
  const [shown, setShown] = useState<MatItem | null>(item)
  const anim = useRef<AnimationPlaybackControls | null>(null)
  const live = useRef(item)
  // The release velocity of a flick that closed the panel, so the exit spring carries it.
  const exitVelocity = useRef<number | null>(null)
  // Where focus was when the panel opened, to return it there when the panel closes.
  const opener = useRef<HTMLElement | null>(null)
  // Declared before the open/close effect, so it already holds this render's item when that effect runs.
  useEffect(() => { live.current = item })
  useEffect(() => () => anim.current?.stop(), [])
  const width = () => (ref.current?.offsetWidth ?? 520) + 24
  const spring = (to: number, velocity = x.getVelocity(), bounce = 0) =>
    animate(x, to, { type: 'spring', duration: reduced ? 0.01 : 0.42, bounce, velocity })
  useEffect(() => {
    if (item) {
      if (!shown) {
        x.jump(width())
        opener.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
      }
      setShown(item)
      anim.current?.stop(); anim.current = spring(0)
    } else if (shown) {
      if (ref.current?.contains(document.activeElement) && opener.current?.isConnected) opener.current.focus({ preventScroll: true })
      anim.current?.stop(); anim.current = spring(width(), exitVelocity.current ?? x.getVelocity())
      exitVelocity.current = null
      void anim.current.finished.then(() => { if (!live.current) setShown(null) })
    }
  }, [item?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (item) setShown(item) }, [item])
  // Opening from closed moves focus into the panel, so keyboard users land on what they opened.
  const wasShown = useRef(false)
  useEffect(() => {
    if (shown && !wasShown.current) ref.current?.focus({ preventScroll: true })
    wasShown.current = !!shown
  }, [shown])
  // Drag the header to the right to dismiss: 1:1, rubber-band to the left, momentum decides.
  // The running spring keeps going until the pointer has really moved, and a closing panel cannot be grabbed.
  const grab = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !live.current || (e.target as HTMLElement).closest('button,input,textarea,a')) return
    const el = e.currentTarget, sx = e.clientX, pointer = e.pointerId
    const panelW = ref.current?.offsetWidth ?? 520
    let moved = false, base = 0
    el.setPointerCapture(pointer)
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return
      const dx = ev.clientX - sx
      if (!moved) {
        if (Math.abs(dx) < 6) return
        moved = true
        anim.current?.stop()
        base = x.get() - dx
      }
      const raw = base + dx
      x.set(raw < 0 ? -(-raw * panelW * 0.55) / (panelW + 0.55 * -raw) : raw)
    }
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up)
      if (!moved) return
      const v = x.getVelocity(), projected = x.get() + (v / 1000) * 0.998 / (1 - 0.998)
      if (projected > panelW * 0.45) { exitVelocity.current = v; onClose() }
      else { anim.current = spring(0, v, Math.abs(v) > 300 ? 0.15 : 0) }
    }
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up)
  }
  if (!shown) return null
  return <motion.aside ref={ref} className="mi-panel" tabIndex={-1} style={{ x }} aria-label={`${text(shown, 'description') || codeOf(shown)} details`}>
    <PanelBody {...props} item={shown} onGrab={grab}/>
  </motion.aside>
}

function PanelBody({ item, ctx, section, week, remarks, onClose, onNav, onQty, onToggleOmit, onDelete, onNote, onDetail, onAddPhotos, onRemovePhoto, onGrab }: PanelProps & { item: MatItem; onGrab: (e: ReactPointerEvent<HTMLDivElement>) => void }) {
  const sub = submissionOf(item), proc = procurementOf(item), q = qtyOf(item), owner = ctx.ownerOf(text(item, 'pic'))
  const [edge, setEdge] = useState(false)
  const [uploading, setUploading] = useState<ImageSet | null>(null)
  const [photoError, setPhotoError] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState<ImageSet | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  useEffect(() => { if (bodyRef.current) bodyRef.current.scrollTop = 0; setPhotoError(null); setDragOver(null) }, [item.id])
  const history = useMemo(() => ctx.activity.filter((l) => l.itemId === item.id).slice(0, 12), [ctx.activity, item.id])
  const itemById = useMemo(() => new Map([[item.id, item]]), [item])
  const itemStones = ctx.derived.get(item.id)?.stones ?? stonesOf(item, ctx.today)
  const omitted = effectiveMark(item) === 'omit'
  const bnote = batchNote(item)
  const storedList = storedBatches(item)
  const multiBatches = storedList && storedList.length > 1
    ? storedList.map((b, index) => ({ id: b.id, index, stage: batchProcStage(item, b) }))
    : null
  const pct = (v: number) => q.total > 0 ? Math.round(Math.min(1, v / q.total) * 100) : 0
  // The submitted image and the approved sample are different things: one is what was proposed, the other what the
  // consultant signed off. They are shown as two labelled groups, never mixed in one strip.
  const sets = [
    { key: 'image' as const, title: 'Submission image', hint: 'What was submitted', refs: effectiveImages(item, 'image') },
    { key: 'sample' as const, title: 'Approved sample', hint: 'What the consultant approved', refs: effectiveImages(item, 'sample') },
  ]
  const photos = sets[0]!.refs.length + sets[1]!.refs.length
  const name = text(item, 'description') || codeOf(item)
  const uploadFiles = async (set: ImageSet, files: File[]) => {
    if (files.length === 0 || uploading) return
    const target = item
    const current = effectiveImages(target, set)
    if (current.length >= MAX_IMAGES_PER_SET) {
      setPhotoError(`You can attach at most ${MAX_IMAGES_PER_SET} photos per group.`)
      return
    }
    setPhotoError(null)
    setUploading(set)
    const uploaded: string[] = []
    try {
      let count = current.length
      for (const file of files) {
        if (count >= MAX_IMAGES_PER_SET) {
          setPhotoError(`You can attach at most ${MAX_IMAGES_PER_SET} photos per group.`)
          break
        }
        const ref = await uploadMatImage(target.id, set, file)
        uploaded.push(ref)
        count += 1
      }
      if (uploaded.length > 0) {
        await onAddPhotos(target, set, [...current, ...uploaded], uploaded)
      }
    } catch (err) {
      if (uploaded.length > 0) void deleteMatImages(uploaded)
      setPhotoError(err instanceof Error && err.message ? err.message : 'Could not upload photo.')
    } finally {
      setUploading(null)
    }
  }
  const onFilePick = (set: ImageSet) => (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    if (files.length) void uploadFiles(set, files)
  }
  const onCardDrop = (set: ImageSet) => (e: DragEvent<HTMLElement>) => {
    e.preventDefault()
    setDragOver((cur) => cur === set ? null : cur)
    const files = Array.from(e.dataTransfer?.files ?? [])
    if (files.length) void uploadFiles(set, files)
  }
  const popBtn = (type: PopType, opts?: PopOpts) => (e: ReactMouseEvent<HTMLButtonElement>) => ctx.openPop(type, item.id, e.currentTarget, opts)
  return <>
    <div className="mi-ph" onPointerDown={onGrab}>
      <span className="mi-handle" aria-hidden="true"/>
      <div className="mi-ph-top"><span>{codeOf(item)}</span>{section.length > 0 && <><span aria-hidden="true">·</span><span className="mi-ph-sec" title={section.map((x) => x.label).join(' › ')}>{section.at(-1)!.label}</span></>}<span className="mi-spacer"/>
        <button type="button" className="mi-ibtn" aria-label="Previous material" title="Previous (K)" onClick={() => onNav(-1)}><ChevronUp size={15} aria-hidden="true"/></button>
        <button type="button" className="mi-ibtn" aria-label="Next material" title="Next (J)" onClick={() => onNav(1)}><ChevronDown size={15} aria-hidden="true"/></button>
        <button type="button" className="mi-ibtn" aria-label="Close" title="Close (Esc)" onClick={onClose}><X size={15} aria-hidden="true"/></button>
      </div>
      <h2 title={text(item, 'description') || undefined}>{text(item, 'description') || codeOf(item)}</h2>
      {/* One quiet row (D-103): the owner as a pill, who last edited it, and the material's two actions at the same height. */}
      <div className="mi-ph-byline">
        {ctx.hasOwner && <button type="button" className="mi-ph-owner-btn" data-empty={!owner || undefined} aria-haspopup="dialog" aria-label={`Owner: ${owner || 'none'}. Change`} onClick={popBtn('owner')}>
          {owner ? <><Avatar name={owner}/><span>{owner}</span></> : <span>Assign owner</span>}</button>}
        <span className="mi-ph-meta">{item.updatedBy
          ? <>Edited by <b>{ctx.people[item.updatedBy] ?? 'someone'}</b> · {ago(item.updatedAt)}</>
          : ctx.changed.has(item.id) ? 'Changed this week' : `Updated ${shortDate(item.updatedAt.slice(0, 10))}`}</span>
        <span className="mi-ph-acts">
          {ctx.changed.has(item.id) && ctx.actions.askResetItem && <button type="button" className="mi-ph-act" data-tone="reset"
            onClick={() => ctx.actions.askResetItem!(item.id)} title="Revert this week's edits and notes for this material">
            <RotateCcw size={13} aria-hidden="true"/>Reset week
          </button>}
          <button type="button" className="mi-ph-act" data-tone={omitted ? 'restore' : 'omit'} onClick={() => onToggleOmit(item)}
            title={omitted ? 'Restore this material to active tracking' : 'Mark this material as omitted (out of scope)'}>
            {omitted ? <><RotateCcw size={13} aria-hidden="true"/>Restore</> : <><Ban size={13} aria-hidden="true"/>Omit</>}
          </button>
          {onDelete && <button type="button" className="mi-ph-act" data-tone="delete" onClick={() => onDelete(item)} title="Delete this material">
            <Trash2 size={13} aria-hidden="true"/>Delete
          </button>}
        </span>
      </div>
      {/* Each status in its own labelled card (D-88, D-91): single capsule normally, or per-batch pills when split. */}
      <div className="mi-ph-stages">
        <button type="button" className="mi-ph-stage" aria-haspopup="dialog" aria-label={`Submission: ${stageLabel(sub)}. Change`} onClick={popBtn('sub')}>
          <span className="mi-ph-k">Submission<ChevronDown size={12} aria-hidden="true"/></span>
          <StagePill stage={sub}/>
        </button>
        {multiBatches
          ? <div className="mi-ph-stage mi-ph-batches">
              <span className="mi-ph-k">Procurement<span>{bnote}</span></span>
              <div className="mi-ph-blist">
                {multiBatches.map((b) => <button key={b.id} type="button" className="mi-ph-bitem" aria-haspopup="dialog"
                  aria-label={`Batch ${b.index + 1} procurement: ${stageLabel(b.stage)}. Change`} onClick={popBtn('proc', { batchId: b.id })}>
                  <span className="mi-btag" aria-hidden="true">B{b.index + 1}</span>
                  <StagePill stage={b.stage}/>
                </button>)}
              </div>
            </div>
          : <button type="button" className="mi-ph-stage" aria-haspopup="dialog" aria-label={`Procurement: ${stageLabel(proc)}. Change`} onClick={popBtn('proc')}>
              <span className="mi-ph-k">Procurement<ChevronDown size={12} aria-hidden="true"/></span>
              <StagePill stage={proc}/>
            </button>}
      </div>
    </div>
    <div className="mi-edge" data-on={edge || undefined}/>
    <div className="mi-pbody" ref={bodyRef} onScroll={(e) => setEdge(e.currentTarget.scrollTop > 2)}>
      <div className="mi-sec mi-photos">
        <h4>Photos<span className="mi-spacer"/><span className="mi-faint">{photos > 0 ? `${photos} ${photos === 1 ? 'photo' : 'photos'}` : 'No photos'}</span></h4>
        <div className="mi-photo-grid">
          {sets.map((set) => {
            const busy = uploading === set.key
            const disabled = !!uploading || set.refs.length >= MAX_IMAGES_PER_SET
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Drag-and-drop file target; click and keyboard users use the file input label inside.
            return <section key={set.key} className="mi-photo-card" data-set={set.key}
              data-dragover={dragOver === set.key || undefined} aria-label={set.title}
              onDragOver={(e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); setDragOver(set.key) } }}
              onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver((cur) => cur === set.key ? null : cur) }}
              onDrop={onCardDrop(set.key)}>
              <header className="mi-photo-ch">
                <span className="mi-photo-k" data-set={set.key}>{set.title}</span>
                <span className="mi-faint">{set.refs.length ? (set.refs.length >= MAX_IMAGES_PER_SET ? `${set.refs.length}/${MAX_IMAGES_PER_SET}` : set.refs.length) : 'None'}</span>
              </header>
              {set.refs.length > 0 ? <ul className="mi-gallery">
                {set.refs.map((ref, i) => <li key={`${ref}:${i}`}>
                  <button type="button" className="mi-gallery-btn" data-set={set.key} aria-label={`View ${set.title.toLowerCase()} ${i + 1} of ${set.refs.length}`}
                    onClick={() => ctx.actions.openPicture({ ref, alt: `${name} · ${set.title.toLowerCase()}`, itemId: item.id })}>
                    <Photo src={ref}/>
                  </button>
                  <button type="button" className="mi-gallery-x" aria-label={`Remove ${set.title.toLowerCase()} ${i + 1}`} title="Remove photo"
                    disabled={!!uploading} onClick={() => onRemovePhoto(item, set.key, i)}>
                    <X size={11} strokeWidth={2.5} aria-hidden="true"/>
                  </button>
                </li>)}
                {set.refs.length < MAX_IMAGES_PER_SET && <li>
                  <label className="mi-photo-add-tile" aria-disabled={disabled || undefined}>
                    <ImagePlus size={16} aria-hidden="true"/>
                    <span>{busy ? 'Uploading…' : 'Add'}</span>
                    <input type="file" className="sr-only" accept="image/jpeg,image/png,image/webp" multiple
                      aria-label={`Add ${set.title} photo`} disabled={disabled} onChange={onFilePick(set.key)}/>
                  </label>
                </li>}
              </ul> : <label className="mi-photo-drop" aria-disabled={disabled || undefined}>
                <ImagePlus size={16} aria-hidden="true"/>
                <b>{busy ? 'Uploading…' : 'Add photo'}</b>
                <span>{set.hint}</span>
                <input type="file" className="sr-only" accept="image/jpeg,image/png,image/webp" multiple
                  aria-label={`Add ${set.title} photo`} disabled={disabled} onChange={onFilePick(set.key)}/>
              </label>}
            </section>
          })}
        </div>
        {photoError && <p className="mi-photo-err" role="alert">{photoError}</p>}
      </div>
      {omitted && <div className="mi-omit-banner" role="note">
        <div className="mi-omit-banner-tx">
          <b>Omitted</b>
          <span>Out of scope. Excluded from late, due, and missing-plan counts; timeline kept for reference.</span>
        </div>
        <button type="button" className="mi-omit-restore" onClick={() => onToggleOmit(item)}>Restore material</button>
      </div>}
      <div className="mi-sec">
        <h4>Timeline<span className="mi-spacer"/><span className="mi-faint">{omitted ? 'Kept for reference' : timelineCountLabel(itemStones)}</span></h4>
        <div className="mi-tl"><TimelineView item={item} today={ctx.today} omitted={omitted} variant="panel"/></div>
      </div>
      <div className="mi-sec">
        <h4>Quantity{q.unit ? ` · ${q.unit}` : ''}</h4>
        <QtyBar q={q} large/>
        <div className="mi-legend"><span><i data-k="onsite"/>On site {pct(q.onsite)}%</span><span><i data-k="shd"/>Approved SHD {pct(q.shd)}%</span><span><i data-k="po"/>Ordered {pct(q.po)}%</span></div>
        <div className="mi-qgrid">
          {([['total', 'Total by BOQ'], ['po', 'Ordered'], ['shd', 'Approved SHD'], ['onsite', 'On site']] as [CellKey, string][]).map(([k, l]) =>
            <QtyField key={`${item.id}:${k}`} label={l} value={q[k as 'total']} guard={k === 'total'} onSave={(v) => onQty(item, k, v)}/>)}
        </div>
      </div>
      <PanelNotes itemId={item.id} week={week} lastWeek={ctx.lastWeek} remarks={remarks} itemNotes={ctx.notes.get(item.id)}
        onNote={onNote} onCopyNote={ctx.onCopyNote}/>
      <div className="mi-sec">
        <h4>Activity</h4>
        <ActivityFeed entries={history} people={ctx.people} byId={itemById} canRevert={ctx.canRevert} onRevert={ctx.askRevert}/>
      </div>
      <div className="mi-sec">
        <h4>Details<span className="mi-spacer"/><span className="mi-faint">Click a value to edit</span></h4>
        {/* An inset card (D-88): one row per field, label on the left. Since D-144 each value edits in place, so the separate
            Material Source sheet is no longer needed here. */}
        <div className="mi-kv-card">
          <dl className="mi-kv">
            {detailFields(item).map(([label, key, kind]) => <DetailField key={`${item.id}:${key}`} label={label} kind={kind}
              value={text(item, key)} onSave={(v) => onDetail(item, key, v, label)}/>)}
            <div className="mi-kv-row" data-readonly>
              <dt>Submission</dt>
              <dd title="Change it with Submission at the top of this panel">{text(item, 'msStatus') || <span className="mi-faint">Not set</span>}</dd>
            </div>
          </dl>
        </div>
      </div>
    </div>
  </>
}

/** Isolated Notes composer and history so typing in Notes does not re-render TimelineView, ActivityFeed, Photos, or QtyFields. */
const PanelNotes = memo(function PanelNotes({ itemId, week, lastWeek, remarks, itemNotes, onNote, onCopyNote }: {
  itemId: string; week: string; lastWeek: string; remarks: Record<string, string>; itemNotes: Note[] | undefined
  onNote: (id: string, team: Team, body: string) => Promise<void>; onCopyNote?: () => void
}) {
  const [team, setTeam] = useState<Team>('purchase')
  const thisWeek = remarks[remarkKey(itemId, team, week)] ?? ''
  const [draft, setDraft] = useState(thisWeek)
  useEffect(() => { setDraft(thisWeek) }, [itemId, team, thisWeek])
  const thread = useMemo(() => (itemNotes ?? []).filter((n) => n.team === team && n.week !== week), [itemNotes, team, week])
  const thisWeekBy = useMemo(() => (itemNotes ?? []).find((n) => n.team === team && n.week === week)?.by, [itemNotes, team, week])
  return <div className="mi-sec">
    <h4>Notes<span className="mi-spacer"/><span className="mi-seg" role="group" aria-label="Team">
      {(['purchase', 'pm'] as Team[]).map((t) => <button key={t} type="button" aria-pressed={team === t} onClick={() => setTeam(t)}>{TEAM_LABEL[t]}</button>)}
    </span></h4>
    {/* This week's note as one composer card (D-88): the week and author on top, the text, then the keys and Save. */}
    <div className="mi-nc" data-team={team}>
      <div className="mi-nc-top"><span className="mi-nc-wk">This week</span><span className="mi-faint">{weekWindow(week)}</span>
        {thisWeekBy && thisWeek.trim() && <><span className="mi-spacer"/><span className="mi-faint">Written by {thisWeekBy}</span></>}</div>
      <textarea className="mi-compose" aria-label={`${TEAM_LABEL[team]} note for this week`} placeholder={`What happened this week? (${TEAM_LABEL[team]})`} value={draft} maxLength={2000}
        onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void onNote(itemId, team, draft) } }}/>
      <div className="mi-nc-foot"><span className="mi-np-keys" aria-hidden="true"><kbd>↵</kbd> Save<span className="mi-np-dot">·</span><kbd>⇧</kbd><kbd>↵</kbd> New line</span><span className="mi-spacer"/>
        <button type="button" className="mi-btn" data-primary disabled={draft.trim() === thisWeek.trim()} onClick={() => void onNote(itemId, team, draft)}>{thisWeek.trim() && !draft.trim() ? 'Remove note' : 'Save'}</button></div>
    </div>
    <div className="mi-nh">
      <div className="mi-nh-t">Earlier weeks<span className="mi-faint">Kept as they were written</span></div>
      {thread.length ? <ol className="mi-nh-list" aria-label={`Earlier ${TEAM_LABEL[team]} notes`}>
        {thread.map((n) => <li key={n.week}>
          <div className="mi-wk"><WeekLabel week={n.week} current={week} lastWeek={lastWeek}/>{n.by && <span className="mi-faint"> · {n.by}</span>}</div>
          <div className="mi-nh-body">
            <div className="mi-b">{n.body}</div>
            <CopyNoteButton text={n.body} label={`Copy ${weekName(n.week, week, lastWeek)} note`} onCopied={onCopyNote}/>
          </div>
        </li>)}
      </ol> : <p className="mi-nh-none">No earlier {TEAM_LABEL[team]} notes.</p>}
    </div>
  </div>
})

type DetailKind = 'text' | 'long' | 'mono'
/** The Details card's fields, in the order the workbook lists them. The owner is the pill in the header. */
function detailFields(item: MatItem): [string, EditableColKey, DetailKind][] {
  return [
    ['Description', 'description', 'long'],
    ['Code', 'code', 'mono'],
    ['No.', 'no', 'text'],
    ['Brand', 'brand', 'text'],
    ['Location', 'location', 'text'],
    ['Specification', 'spec', 'long'],
    ['BP02 approval', 'bp02', 'text'],
    [item.sheet === 'mep' ? 'Source' : 'Source location', 'source', 'text'],
  ]
}

/** One Details row: reads as text, edits in place, saves when you leave it or press Enter. Esc puts the value back. */
function DetailField({ label, value, kind, onSave }: { label: string; value: string; kind: DetailKind; onSave: (v: string) => void }) {
  const [v, setV] = useState(value)
  const [error, setError] = useState<string | null>(null)
  const cancelled = useRef(false)
  const id = useId()
  const long = kind === 'long'
  const max = long ? MAX_LONG_TEXT : MAX_SHORT_TEXT
  useEffect(() => { setV(value); setError(null) }, [value])
  const commit = () => {
    if (cancelled.current) { cancelled.current = false; return }
    let next: string
    try { next = parseTextInput(v, max) } catch (err) { setError(err instanceof Error ? err.message : 'Too long.'); return }
    setError(null)
    if (next !== value) onSave(next)
    else setV(value)
  }
  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); cancelled.current = true; setV(value); setError(null); e.currentTarget.blur() }
    else if (e.key === 'Enter' && !(long && e.shiftKey)) { e.preventDefault(); e.currentTarget.blur() }
  }
  const field = {
    id, value: v, maxLength: max, placeholder: 'Add', spellCheck: kind !== 'mono', 'aria-invalid': error ? true : undefined,
    onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { setV(e.target.value); setError(null) },
    onBlur: commit, onKeyDown,
  }
  return <div className="mi-kv-row" data-long={long || undefined}>
    <dt><label htmlFor={id}>{label}</label></dt>
    <dd>
      {long ? <textarea rows={1} {...field}/> : <input className={kind === 'mono' ? 'mi-kv-mono' : undefined} {...field}/>}
      {error && <span className="mi-kv-err" role="alert">{error}</span>}
    </dd>
  </div>
}

function QtyField({ label, value, onSave, guard }: { label: string; value: number; onSave: (v: number) => void; guard?: boolean }) {
  const [v, setV] = useState(NUM.format(value))
  // Saves only what was typed: tabbing through the field never rounds a stored 12.345 to 12.35.
  const [dirty, setDirty] = useState(false)
  const [asking, setAsking] = useState<number | null>(null)
  // A guarded field (Total by BOQ) is locked until the change is confirmed (D-104): it reads like the others but cannot
  // be typed into, and clicking it asks first. After "Edit BOQ" the next value typed saves, then it locks again.
  const [unlocked, setUnlocked] = useState(false)
  const [unlocking, setUnlocking] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const locked = !!guard && !unlocked
  useEffect(() => { setV(NUM.format(value)); setDirty(false); setAsking(null); setUnlocked(false) }, [value])
  const commit = () => {
    const x = Number(v.replace(/,/g, ''))
    if (dirty && Number.isFinite(x) && x >= 0 && x !== value) { if (guard && !unlocked) setAsking(x); else onSave(x) }
    else setV(NUM.format(value))
    setDirty(false)
    setUnlocked(false)
  }
  const ask = () => { if (locked) setUnlocking(true) }
  const editBtn = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (unlocking) editBtn.current?.focus({ preventScroll: true }) }, [unlocking])
  return <div className="mi-qcell" data-guard={guard || undefined} data-locked={locked || undefined}>
    <label><span className="mi-k">{guard && <Lock size={10} aria-hidden="true"/>}{label}</span>
      <input ref={input} inputMode="decimal" value={v} readOnly={locked}
        onClick={ask} onChange={(e) => { setV(e.target.value); setDirty(true) }} onBlur={commit}
        onKeyDown={(e) => {
          if (locked && (e.key === 'Enter' || e.key.length === 1)) { e.preventDefault(); ask(); return }
          if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLInputElement).blur() }
        }}/>
    </label>
    {unlocking && <div className="mi-boq" role="group" aria-label="Change Total by BOQ?">
      <div className="mi-boq-t">Change Total by BOQ?</div>
      <p>This is the contract quantity from the BOQ. Change it only after a BOQ revision.</p>
      <div className="mi-row2">
        <button type="button" className="mi-btn" onClick={() => setUnlocking(false)}>Cancel</button>
        <button type="button" className="mi-btn" data-primary ref={editBtn} onClick={() => {
          setUnlocking(false); setUnlocked(true)
          requestAnimationFrame(() => { input.current?.focus(); input.current?.select() })
        }}>Edit BOQ</button>
      </div>
    </div>}
    {asking !== null && <BoqConfirm from={value} to={asking} unit="" onCancel={() => { setAsking(null); setV(NUM.format(value)) }} onConfirm={() => { onSave(asking); setAsking(null) }}/>}
  </div>
}
/** Asks before Total by BOQ changes (D-80): from and to, why it matters, and an explicit "Change BOQ". */
function BoqConfirm({ from, to, unit, onCancel, onConfirm }: { from: number; to: number; unit: string; onCancel: () => void; onConfirm: () => void }) {
  const go = useRef<HTMLButtonElement>(null)
  useEffect(() => { go.current?.focus({ preventScroll: true }) }, [])
  return <div className="mi-boq" role="group" aria-label="Change Total by BOQ?">
    <div className="mi-boq-t">Change Total by BOQ?</div>
    <div className="mi-boq-ft"><s>{NUM.format(from)}</s><ArrowRight size={13} aria-label="to"/><b>{NUM.format(to)}</b>{unit && <span className="mi-faint">{unit}</span>}</div>
    <p>This is the contract quantity from the BOQ. Change it only after a BOQ revision.</p>
    <div className="mi-row2"><button type="button" className="mi-btn" onClick={onCancel}>Cancel</button><button ref={go} type="button" className="mi-btn" data-primary onClick={onConfirm}>Change BOQ</button></div>
  </div>
}

/** An activity entry's undo control: a labelled button, the same word the toast uses after any edit. */
function UndoButton({ label, onClick }: { label: string; onClick: () => void }) {
  return <button type="button" className="mi-revert" title="Undo this change" aria-label={`Undo: ${label}`} onClick={onClick}>
    <Undo2 size={13} aria-hidden="true"/>Undo
  </button>
}

/**
 * Asks before an activity entry is undone (D-71, D-100). Shows human-readable Now → After undo rows using `revertDiffs`,
 * and confirming removes the reverted entry from Activity without creating a second activity row.
 */
function RevertDialog({ entry, item, people, activity, remarks, onClose, onConfirm }: {
  entry: MatLog | null; item: MatItem | null; people: Record<string, string>; activity: MatLog[]; remarks: Record<string, string>
  onClose: () => void; onConfirm: (entry: MatLog) => void
}) {
  const before = (entry?.before ?? {}) as Record<string, unknown>
  const changes = entry && item ? revertDiffs(entry, item, remarks) : []
  const later = entry ? activity.filter((l) => l.itemId === entry.itemId && l.at > entry.at
    && (entry.kind === 'remark' ? l.kind === 'remark' && l.detail.team === before.team : l.kind === 'fields' && Object.keys(l.detail).some((k) => k in before))) : []
  const laterNames = [...new Set(later.map((l) => l.by ? people[l.by] ?? 'Someone' : 'Someone'))]
  const who = entry?.by ? people[entry.by] ?? 'Someone' : 'Someone'
  return <Dialog.Root open={!!entry} onOpenChange={(o) => { if (!o) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="mi-confirm-scrim"/>
      <Dialog.Content className="mi-confirm" aria-describedby="mi-confirm-d">
        <Dialog.Title className="mi-confirm-t">Undo this change?</Dialog.Title>
        {entry && <div id="mi-confirm-d">
          <p className="mi-confirm-what"><b>{who}</b> {describeLog(entry, item)} <span className="mi-faint">· {ago(entry.at)}</span></p>
          <p className="mi-confirm-item">{item ? text(item, 'description') || codeOf(item) : ''}</p>
          {changes.length ? <table className="mi-confirm-table">
            <thead><tr><th scope="col"><span className="sr-only">Field</span></th><th scope="col">Now</th><th scope="col" aria-hidden="true"/><th scope="col">After undo</th></tr></thead>
            <tbody>{changes.map((r) => <tr key={r.key}>
              <th scope="row">{r.label}</th><td className="mi-confirm-now">{r.from}</td>
              <td className="mi-confirm-arrow" aria-hidden="true"><ArrowRight size={13}/></td><td className="mi-confirm-after">{r.to}</td>
            </tr>)}</tbody>
          </table> : <p className="mi-confirm-none">Nothing to undo: every field already has the value it had before this change.</p>}
          {changes.length > 0 && later.length > 0 && <p className="mi-confirm-warn">
            {laterNames.join(', ')} changed {keysWord(changes.length)} again afterwards. Undo replaces that newer value too.</p>}
        </div>}
        <div className="mi-confirm-actions">
          <Dialog.Close className="mi-btn">Cancel</Dialog.Close>
          <button type="button" className="mi-btn" data-primary data-autofocus disabled={!changes.length} onClick={() => entry && onConfirm(entry)}>Undo change</button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
const keysWord = (n: number) => n === 1 ? 'this field' : 'these fields'

/** Confirms resetting this week's edits, notes, and activity for a single material (D-101). */
function ResetItemWeekDialog({ item, week, changedFields, remarks, busy, onClose, onConfirm }: {
  item: MatItem | null; week: string; changedFields: ReadonlySet<string> | undefined
  remarks: Record<string, string>; busy: boolean; onClose: () => void; onConfirm: () => void
}) {
  const name = item ? text(item, 'description') || codeOf(item) : ''
  const code = item ? codeOf(item) : ''
  const hasPurchaseNote = item ? !!(remarks[remarkKey(item.id, 'purchase', week)] ?? '').trim() : false
  const hasPmNote = item ? !!(remarks[remarkKey(item.id, 'pm', week)] ?? '').trim() : false
  const fieldCount = changedFields ? [...changedFields].filter((k) => k !== 'purchaseRemarks' && k !== 'pmRemarks').length : 0
  const noteCount = (hasPurchaseNote ? 1 : 0) + (hasPmNote ? 1 : 0)
  return <Dialog.Root open={!!item} onOpenChange={(o) => { if (!o) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="mi-confirm-scrim"/>
      <Dialog.Content className="mi-confirm" aria-describedby="mi-reset-item-d">
        <Dialog.Title className="mi-confirm-t">Reset this week&apos;s changes?</Dialog.Title>
        {item && <div id="mi-reset-item-d">
          <p className="mi-confirm-item">{name}{code && code !== name ? ` · ${code}` : ''}</p>
          <p className="mi-confirm-what">
            Reverts {fieldCount > 0 ? <b>{fieldCount} {fieldCount === 1 ? 'changed field' : 'changed fields'}</b> : null}
            {fieldCount > 0 && noteCount > 0 ? ' and ' : null}
            {noteCount > 0 ? <b>{noteCount} {noteCount === 1 ? 'note' : 'notes'}</b> : null}
            {fieldCount === 0 && noteCount === 0 ? 'this material' : null} back to the start of the week of {shortDate(week)}.
          </p>
          <p className="mi-confirm-warn">This undoes edits and notes saved this week for this material and clears its activity from this week. It cannot be undone.</p>
        </div>}
        <div className="mi-confirm-actions">
          <Dialog.Close className="mi-btn" disabled={busy}>Cancel</Dialog.Close>
          <button type="button" className="mi-btn" data-danger data-autofocus disabled={busy} onClick={onConfirm}>
            {busy ? 'Resetting…' : 'Reset item'}
          </button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

/** Confirms omitting a material (D-105): what it means, and that Restore brings it back. */
function OmitDialog({ item, onClose, onConfirm }: { item: MatItem | null; onClose: () => void; onConfirm: () => void }) {
  const name = item ? text(item, 'description') || codeOf(item) : ''
  const code = item ? codeOf(item) : ''
  return <Dialog.Root open={!!item} onOpenChange={(o) => { if (!o) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="mi-confirm-scrim"/>
      <Dialog.Content className="mi-confirm" aria-describedby="mi-omit-d">
        <Dialog.Title className="mi-confirm-t">Omit this material?</Dialog.Title>
        {item && <div id="mi-omit-d">
          <p className="mi-confirm-item">{name}{code && code !== name ? ` · ${code}` : ''}</p>
          <p className="mi-confirm-what">It is marked out of scope: it stops counting as late or due, and its timeline is kept for reference. Restore brings it back at any time.</p>
        </div>}
        <div className="mi-confirm-actions">
          <Dialog.Close className="mi-btn">Cancel</Dialog.Close>
          <button type="button" className="mi-btn mi-omit-go" data-autofocus onClick={onConfirm}>Omit material</button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

/** Confirms dragging a Board card backward to an earlier stage (D-101). */
function BoardBackDialog({ pending, onClose, onConfirm }: {
  pending: { item: MatItem; from: StageId; to: MoveStage } | null; onClose: () => void; onConfirm: () => void
}) {
  const name = pending ? text(pending.item, 'description') || codeOf(pending.item) : ''
  return <Dialog.Root open={!!pending} onOpenChange={(o) => { if (!o) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="mi-confirm-scrim"/>
      <Dialog.Content className="mi-confirm" aria-describedby="mi-board-back-d">
        <Dialog.Title className="mi-confirm-t">Move stage backward?</Dialog.Title>
        {pending && <div id="mi-board-back-d">
          <p className="mi-confirm-item">{name}</p>
          <div className="mi-sb-flow">
            <StagePill stage={pending.from}/>
            <ArrowRight size={13} className="mi-sb-arrow" aria-label="to"/>
            <StagePill stage={pending.to}/>
          </div>
          <p className="mi-confirm-warn">{boardBackWarning(pending.from, pending.to)}</p>
        </div>}
        <div className="mi-confirm-actions">
          <Dialog.Close className="mi-btn">Cancel</Dialog.Close>
          <button type="button" className="mi-btn" data-danger data-autofocus onClick={onConfirm}>Move back</button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

/* ---------------- activity feed (D-73, D-100): clear plain-English summaries, grouped by day ---------------- */
type ActFilter = 'all' | 'fields' | 'remark'
const ACT_FILTERS: [ActFilter, string][] = [['all', 'All'], ['fields', 'Changes'], ['remark', 'Notes']]
const CAT_LABEL: Record<ReturnType<typeof logCategory>, string> = {
  stage: 'Stage', plan: 'Plan', qty: 'Qty', note: 'Note', omit: 'Omit', add: 'Added', edit: 'Edit',
}
const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const WEEKDAY = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
/** "Today", "Yesterday", or "Mon 24 Nov" for the day an entry was made, in local time. */
function dayLabel(at: string, todayKey: string, yesterdayKey: string) {
  const d = new Date(at), key = localDay(d)
  if (key === todayKey) return 'Today'
  return key === yesterdayKey ? 'Yesterday' : WEEKDAY.format(d)
}

/** What one entry changed: human-readable diff rows (no internal percentage noise or "(workbook)" jargon), or the note's text. */
function ActDetail({ entry, item }: { entry: MatLog; item: MatItem }) {
  const d = entry.detail, before = (entry.before ?? null) as Record<string, unknown> | null
  if (d._created) return null
  if (entry.kind === 'remark') {
    const body = typeof d.body === 'string' ? d.body.trim() : '', old = typeof before?.body === 'string' ? before.body.trim() : ''
    return <div className="mi-ae-note" data-team={d.team === 'pm' ? 'pm' : 'purchase'}>
      <span className="mi-ae-team">{d.team === 'pm' ? 'PM' : 'Purchase'}</span>
      {body ? <q>{body}</q> : old ? <s title="The note that was cleared">{old}</s> : <span className="mi-faint">Note cleared</span>}
    </div>
  }
  const diffs = logDiffs(entry, item)
  if (!diffs.length) return null
  const shown = diffs.slice(0, 4)
  return <ul className="mi-ae-changes">
    {shown.map((r) => <li key={r.key}>
      <span className="mi-ae-k">{r.label}</span>
      <span className="mi-ae-v">
        {r.from !== null && <><span className="mi-ae-from">{r.from}</span><ArrowRight size={11} aria-label="to"/></>}
        <span className="mi-ae-to">{r.to}</span>
      </span>
    </li>)}
    {diffs.length > shown.length && <li className="mi-faint">and {diffs.length - shown.length} more</li>}
  </ul>
}
/** How many material groups the feed shows before "Show more" (D-80). */
const ACT_PAGE = 30
/**
 * Who changed what, newest first, under day headings (D-73, D-80, D-100). Each entry has a clear category tag and plain-English
 * description without internal field names. Undo restores the previous state cleanly and removes the entry from the log.
 */
const ActivityFeed = memo(function ActivityFeed({ entries, people, byId, showItem, filterable, canRevert, onRevert, onOpenItem }: {
  entries: MatLog[]; people: Record<string, string>; byId: Map<string, MatItem>; showItem?: boolean; filterable?: boolean
  canRevert: (entry: MatLog) => boolean; onRevert: (entry: MatLog) => void; onOpenItem?: (id: string) => void
}) {
  const [filter, setFilter] = useState<ActFilter>('all')
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(ACT_PAGE)
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const nameOf = useCallback((l: MatLog) => l.by ? people[l.by] ?? 'Someone' : 'Someone', [people])
  const q = useDeferredValue(query).trim().toLowerCase()
  const counts = useMemo(() => {
    let fields = 0, remark = 0
    for (const l of entries) {
      if (l.kind === 'fields') fields++
      else if (l.kind === 'remark') remark++
    }
    return { all: entries.length, fields, remark }
  }, [entries])
  const list = useMemo(() => entries.filter((l) => {
    if (filter !== 'all' && l.kind !== filter) return false
    if (!q) return true
    const item = byId.get(l.itemId)
    const hay = `${nameOf(l)} ${describeLog(l, item)} ${item ? `${text(item, 'description')} ${codeOf(item)}` : ''} ${typeof l.detail.body === 'string' ? l.detail.body : ''}`.toLowerCase()
    return hay.includes(q)
  }), [entries, filter, q, byId, nameOf])
  type Group = { key: string; itemId: string; rows: MatLog[] }
  const { days, total } = useMemo(() => {
    const now = new Date()
    const todayKey = localDay(now)
    const yesterdayDate = new Date(now)
    yesterdayDate.setDate(yesterdayDate.getDate() - 1)
    const yesterdayKey = localDay(yesterdayDate)
    const out: { label: string; groups: Group[] }[] = []
    let groupByItem = new Map<string, Group>()
    let count = 0
    for (const l of list) {
      const label = dayLabel(l.at, todayKey, yesterdayKey)
      let day = out.at(-1)
      if (day?.label !== label) {
        day = { label, groups: [] }
        out.push(day)
        groupByItem = new Map()
      }
      const g = showItem ? groupByItem.get(l.itemId) : undefined
      if (g) {
        g.rows.push(l)
      } else {
        const next: Group = { key: `${label}:${l.itemId}:${l.id}`, itemId: l.itemId, rows: [l] }
        day.groups.push(next)
        if (showItem) groupByItem.set(l.itemId, next)
        count++
      }
    }
    return { days: out, total: count }
  }, [list, showItem])
  const shownDays = useMemo(() => {
    let budget = limit
    const out: typeof days = []
    for (const d of days) {
      if (budget <= 0) break
      const groups = d.groups.slice(0, budget)
      budget -= groups.length
      out.push({ ...d, groups })
    }
    return out
  }, [days, limit])
  const toggle = (key: string) => setOpen((old) => { const next = new Set(old); if (next.has(key)) next.delete(key); else next.add(key); return next })
  const when = (at: string, label: string) => label === 'Today' ? ago(at) : TIME.format(new Date(at))
  const entry = (l: MatLog, label: string, withItem: boolean) => {
    const known = l.by ? people[l.by] ?? null : null, name = known ?? 'Someone', item = byId.get(l.itemId)
    const summary = describeLog(l, item)
    const cat = logCategory(l)
    return <li key={l.id} className="mi-ae">
      <Avatar name={known}/>
      <div className="mi-ae-main">
        <div className="mi-ae-head">
          <span className="mi-ae-who"><span className="mi-ae-cat" data-cat={cat}>{CAT_LABEL[cat]}</span><b>{name}</b> {summary}</span>
          <time dateTime={l.at} title={new Date(l.at).toLocaleString('en-GB')}>{when(l.at, label)}</time>
        </div>
        {withItem && item && <button type="button" className="mi-ae-item" onClick={() => onOpenItem?.(item.id)} title="Open this material">
          <span>{text(item, 'description') || codeOf(item)}</span><small>{codeOf(item)}</small></button>}
        {item && <ActDetail entry={l} item={item}/>}
      </div>
      {canRevert(l) ? <UndoButton label={`${name} ${summary}`} onClick={() => onRevert(l)}/> : <span/>}
    </li>
  }
  return <div className="mi-af">
    {filterable && <div className="mi-af-bar">
      <label className="mi-af-search"><Search size={14} aria-hidden="true"/>
        <input type="search" aria-label="Search activity" placeholder="Search material, person, action or note" value={query} onChange={(e) => { setQuery(e.target.value); setLimit(ACT_PAGE) }}/>
      </label>
      <span className="mi-seg" role="group" aria-label="Show">
        {ACT_FILTERS.map(([f, label], i) => <button key={f} type="button" aria-pressed={filter === f} data-autofocus={i === 0 || undefined} onClick={() => { setFilter(f); setLimit(ACT_PAGE) }}>
          {label}<span className="mi-af-n">{counts[f]}</span></button>)}
      </span>
    </div>}
    {shownDays.length ? shownDays.map((day) => <section key={day.label} className="mi-af-day" aria-label={day.label}>
      <h5 className="mi-af-dh">{day.label}</h5>
      <ul className="mi-af-list">
        {day.groups.map((g) => {
          if (g.rows.length === 1) return entry(g.rows[0]!, day.label, !!showItem)
          const item = byId.get(g.itemId), isOpen = open.has(g.key)
          const names = [...new Set(g.rows.map(nameOf))]
          const title = item ? text(item, 'description') || codeOf(item) : 'Material'
          const latest = describeLog(g.rows[0]!, item)
          return <li key={g.key} className="mi-ag" data-open={isOpen || undefined}>
            <button type="button" className="mi-ag-head" aria-expanded={isOpen} onClick={() => toggle(g.key)}>
              <ChevronRight className="mi-ag-chev" size={14} aria-hidden="true"/>
              <span className="mi-ag-t"><b>{title}</b>
                <small>{latest} · {g.rows.length} changes · {names.slice(0, 2).join(', ')}{names.length > 2 ? ` +${names.length - 2}` : ''}</small></span>
              <time dateTime={g.rows[0]!.at}>{when(g.rows[0]!.at, day.label)}</time>
            </button>
            {isOpen && <ul className="mi-af-list mi-ag-list">
              {item && <li className="mi-ag-open"><button type="button" className="mi-ae-item" onClick={() => onOpenItem?.(item.id)} title="Open this material">
                <span>Open material</span><small>{codeOf(item)}</small></button></li>}
              {g.rows.map((l) => entry(l, day.label, false))}
            </ul>}
          </li>
        })}
      </ul>
    </section>) : <p className="mi-pad mi-faint mi-small">{q ? 'No activity matches this search.' : entries.length ? 'Nothing of this kind in the last two weeks.' : 'No changes in the last two weeks.'}</p>}
    {total > limit && <button type="button" className="mi-af-more" onClick={() => setLimit((n) => n + ACT_PAGE)}>Show {Math.min(ACT_PAGE, total - limit)} more</button>}
    {filterable && entries.length > 0 && <p className="mi-af-keep">Activity is kept for two weeks. Undoing removes the entry cleanly.</p>}
  </div>
})

/* ---------------- timeline (D-90, D-100): unified stages across List cell, Popover and Detail Panel ---------------- */
interface TimelineActions {
  /** Sets a step's plan date ('' clears it). */
  onPlan: (s: Stone, value: string) => void
  /** Sets the date a step happened ('' clears it). */
  onActual: (s: Stone, value: string) => void
  onSkip: (s: Stone) => void
  onAddBatch: () => void
  /** Changes one batch (its quantity), or removes it (null). */
  onBatch: (id: string, change: Partial<Batch> | null) => void
}
function makeTimelineActions(
  item: MatItem,
  cb: {
    onDate: (key: EditableColKey, value: string) => void
    onPlan: (at: DateTarget, value: string) => void
    onSub: (to: SubStage, on?: string, explicit?: boolean, message?: string) => void
    onProc: (to: Exclude<ProcStage, 'partial'>, on?: string, explicit?: boolean, message?: string) => void
    onBatches: (change: (list: Batch[]) => Batch[], message: string) => void
    onSkipSample: (skip: boolean) => void
  },
): TimelineActions {
  const batchStep = (s: Stone, value: string, message: string) => {
    const at = s.batch!
    cb.onBatches((list) => list.map((b) => b.id === at.id ? setBatchStep(b, at.step, value) : b), message)
  }
  return {
    onPlan: (s, value) => { if (s.planAt) cb.onPlan(s.planAt, value) },
    onActual: (s, value) => {
      if (!s.doneAt) return
      if ('col' in s.doneAt) {
        if (!value && s.done) {
          // Clearing the date takes the step back; the toast says both, and offers Undo (D-113).
          const cleared = (area: string, to: StageId | 'none') => `Date cleared · ${area}: ${stageLabel(to)}`
          if (s.key === 'submitted') { cb.onSub('notsub', undefined, false, cleared('Submission', 'notsub')); return }
          if (s.key === 'approved') { cb.onSub('review', undefined, false, cleared('Submission', 'review')); return }
          if (s.key === 'ordered') { cb.onProc('none', undefined, false, cleared('Procurement', 'none')); return }
        }
        if (s.batch && !s.batch.stored && s.batch.step === 'arr' && value && !s.done) {
          batchStep(s, value, 'Date saved')
          return
        }
        cb.onDate(s.doneAt.col, value)
      } else {
        batchStep(s, value || (s.done ? DONE : ''), value ? 'Date saved' : 'Date cleared')
      }
    },
    onSkip: (s) => s.group === 'submission' ? cb.onSub(s.skipped ? 'notsub' : 'notreq') : cb.onSkipSample(!s.skipped),
    onAddBatch: () => cb.onBatches(() => withNewBatch(item).map(cleanBatch), 'Batch added'),
    onBatch: (id, change) => cb.onBatches((list) => change ? list.map((b) => b.id === id ? { ...b, ...change } : b) : list.filter((b) => b.id !== id),
      change ? 'Batch quantity saved' : 'Batch removed'),
  }
}

/** Each phase's symbol in the timeline (D-104): the document submitted, the sample swatch, the order, the delivery truck. */
function PhaseIcon({ first }: { first: Stone }) {
  const Icon = first.batch ? Truck : first.group === 'submission' ? FileText : first.group === 'sample' ? SwatchBook : ShoppingCart
  return <Icon size={13} strokeWidth={2.2}/>
}
function groupTitle(first: Stone) {
  const b = first.batch
  if (!b) return first.group === 'submission' ? 'Submission' : first.group === 'sample' ? 'Sample' : 'Order'
  return b.count > 1 ? `Batch ${b.index + 1}` : 'Production & Delivery'
}
function timelineCountLabel(stones: Stone[]): string {
  const active = stones.filter((s) => !s.skipped)
  const done = active.filter((s) => s.done).length
  return active.length > 0 && done === active.length ? 'All stages done' : `${done} of ${active.length} stages`
}
function groupBadge(g: { stones: Stone[] }, item: MatItem, batch: Batch | null): { label: string; tone?: string } {
  const first = g.stones[0]!
  if (batch) {
    const st = batchProcStage(item, batch)
    return { label: stageLabel(st), tone: st === 'none' || st === 'ordered' ? undefined : st }
  }
  if (first.group === 'submission') {
    const sub = submissionOf(item)
    return { label: STAGE[sub].label, tone: sub === 'approved' ? 'onsite' : sub === 'revise' ? 'late' : sub === 'review' ? 'production' : undefined }
  }
  if (first.group === 'sample') {
    if (g.stones.every((s) => s.skipped)) return { label: 'Skipped' }
    if (g.stones.every((s) => s.done)) return { label: 'Approved', tone: 'onsite' }
    if (g.stones[0]!.done) return { label: 'Submitted', tone: 'production' }
    return { label: 'Not started' }
  }
  return first.done ? { label: 'Ordered', tone: 'shipping' } : { label: 'Not ordered' }
}
/** Plain variance badge for a completed step: "84d late", "97d early", "On time", or null when there is no plan date. */
function stepVariance(s: Stone): { text: string; tone: 'late' | 'early' } | null {
  if (!s.done || !s.date || !s.plan) return null
  const v = days(s.date, s.plan)
  if (v > 0) return { text: `${v}d late`, tone: 'late' }
  if (v < 0) return { text: `${-v}d early`, tone: 'early' }
  return { text: 'On time', tone: 'early' }
}

/** The Timeline popover (D-103, D-111): a header, the shared read-only TimelineView, and the way into the panel. */
function TimelinePop({ item, today, onEditDates }: { item: MatItem; today: string; onEditDates: () => void }) {
  const stones = stonesOf(item, today), omitted = effectiveMark(item) === 'omit'
  const activeCount = stones.filter((s) => !s.skipped).length
  const doneCount = stones.filter((s) => !s.skipped && s.done).length
  const name = text(item, 'description') || codeOf(item)
  return <div className="mi-tlp-wrap">
    <div className="mi-tlp-head">
      <div className="mi-tlp-htx">
        <span className="mi-tlp-title">Timeline</span>
        <span className="mi-tlp-sub" title={name}>{name}</span>
      </div>
      <span className="mi-tlp-prog" data-done={(!omitted && doneCount === activeCount && activeCount > 0) || undefined} data-omit={omitted || undefined}>
        {omitted ? 'Omitted' : `${doneCount} / ${activeCount}`}
      </span>
    </div>
    <div className="mi-tlp-scroll">
      <TimelineView item={item} today={today} omitted={omitted} variant="pop"/>
    </div>
    <div className="mi-tlp-foot">
      <span className="mi-spacer"/>
      <button type="button" className="mi-tx-btn" data-tone="link" data-autofocus onClick={onEditDates}>Open details<ArrowRight size={13} aria-hidden="true"/></button>
    </div>
  </div>
}

/**
 * One timeline for the popover and the panel (D-103), for looking only (D-111): stages and dates are changed from the
 * Submission and Procurement popovers. Finished phases fold to one line; the step to do now is a tinted row.
 */
const TimelineView = memo(function TimelineView({ item, today, omitted, variant }: { item: MatItem; today: string; omitted: boolean; variant: 'pop' | 'panel' }) {
  const stones = stonesOf(item, today), current = omitted ? null : currentStone(stones), sub = submissionOf(item)
  const ordered = stones.some((s) => s.key === 'ordered' && s.done)
  const { batches } = batchesOf(item), many = batches.length > 1, q = qtyOf(item), qtys = batchQty(batches, orderBase(q))
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set())
  const unfold = (key: string) => setUnfolded((old) => { const n = new Set(old); if (!n.delete(key)) n.add(key); return n })
  const planText = (s: Stone, warn: boolean) => <span className="mi-tx-static" data-warn={warn || undefined}>
    {s.plan ? `${s.planAt ? 'Plan' : 'Expected'} ${fullDate(s.plan)}` : s.due ? `Due ${fullDate(s.due)}` : 'No plan date'}
  </span>
  return <div className="mi-tx" data-variant={variant}>
    {stoneGroups(stones).map((g) => {
      const first = g.stones[0]!, b = first.batch, batch = b ? batches[b.index]! : null
      const title = groupTitle(first), badge = groupBadge(g, item, batch)
      const allSkipped = g.stones.every((s) => s.skipped)
      const allDone = !allSkipped && g.stones.every((s) => s.done || s.skipped)
      const open = !allDone || unfolded.has(g.key)
      const groupNow = !omitted && b && ordered ? g.stones.find((s) => !s.done && !s.skipped) : undefined
      const hasNow = !!current && g.stones.includes(current)
      const showBadge = allSkipped || (badge.label !== 'Not ordered' && badge.label !== 'Not started')
      const lastDate = [...g.stones].reverse().find((s) => s.date)?.date ?? null
      const state = allSkipped ? 'skip' : allDone ? 'done' : hasNow || groupNow ? 'now' : 'idle'
      const head = <>
        <span className="mi-tx-mark" data-state={state} aria-hidden="true"><PhaseIcon first={first}/></span>
        <span className="mi-tx-gt">
          <span className="mi-tx-gn">{title}</span>
          {showBadge && <span className="mi-tg-st" data-st={allSkipped ? undefined : badge.tone}>{allSkipped ? 'Not required' : badge.label}</span>}
        </span>
      </>
      return <section key={g.key} className="mi-tx-g" data-state={state} aria-label={title}>
        <div className="mi-tx-gh">
          {allDone
            ? <button type="button" className="mi-tx-fold" aria-expanded={open} onClick={() => unfold(g.key)}>
                {head}
                <span className="mi-tx-r">
                  {lastDate && <span className="mi-tx-date">{shortDate(lastDate)}</span>}
                  <ChevronRight size={14} className="mi-tx-chev" aria-hidden="true"/>
                </span>
              </button>
            : <>
                {head}
                {batch && many && <span className="mi-tx-r"><span className="mi-tx-static">{NUM.format(qtys[b!.index]!)}{q.unit ? ` ${q.unit}` : ''}</span></span>}
              </>}
        </div>
        {open && !allSkipped && <ol className="mi-tx-steps">
          {g.stones.map((s) => {
            const isNow = s === current || s === groupNow
            const st = stoneStatus(s, today)
            const late = isNow && s.due && st.tone === 'late' ? -days(s.due, today) : null
            const soon = isNow && s.due && st.tone === 'soon' ? days(s.due, today) : null
            const isRevise = s.key === 'approved' && sub === 'revise'
            if (s.done) {
              const v = stepVariance(s)
              return <li key={s.key} className="mi-tx-s" data-state="done">
                <div className="mi-tx-row" title={s.plan ? `Planned ${fullDate(s.plan)}` : undefined}>
                  <span className="mi-tx-dot" aria-hidden="true"><Check size={9} strokeWidth={3.4}/></span>
                  <span className="mi-tx-t">{stoneTitle(s)}</span>
                  <span className="mi-tx-r">
                    {v && <span className="mi-tx-var" data-tone={v.tone}>{v.text}</span>}
                    <span className="mi-tx-date">{s.date ? shortDate(s.date) : 'Done'}</span>
                  </span>
                </div>
              </li>
            }
            if (s.skipped) return <li key={s.key} className="mi-tx-s" data-state="skip">
              <div className="mi-tx-row"><span className="mi-tx-dot" aria-hidden="true"/><span className="mi-tx-t">{stoneTitle(s)}</span>
                <span className="mi-tx-r"><span className="mi-tx-static">Not required</span></span></div>
            </li>
            const tone = late !== null ? 'late' : soon !== null ? 'soon' : 'now'
            const name = !isNow ? stoneTitle(s) : s.batch && s.batch.count > 1 ? BATCH_STEPS.find((x) => x.key === s.batch!.step)!.todo : s.todo
            return <li key={s.key} className="mi-tx-s" data-state={isNow ? 'now' : 'next'} data-tone={isNow ? tone : undefined}>
              <div className="mi-tx-row">
                <span className="mi-tx-dot" aria-hidden="true"/>
                <span className="mi-tx-t">
                  <span>{name}</span>
                  {isNow && <>
                    {isRevise && <span className="mi-tx-chip" data-tone="late">Revise</span>}
                    {late !== null && <span className="mi-tx-chip" data-tone="late">{late}d late</span>}
                    {soon !== null && <span className="mi-tx-chip" data-tone="soon">{soon ? `In ${soon}d` : 'Today'}</span>}
                    {!isRevise && late === null && soon === null && <span className="mi-tx-chip" data-tone="now">Next</span>}
                  </>}
                </span>
                <span className="mi-tx-r">{planText(s, isNow && !s.plan && !!s.planAt)}</span>
              </div>
            </li>
          })}
        </ol>}
      </section>
    })}
  </div>
})
/** A batch's quantity in its header, typed in place; an unset one shows its share of the order in grey. */
function BatchQty({ value, set, unit, onSave }: { value: number; set: boolean; unit: string; onSave: (v: number) => void }) {
  const [v, setV] = useState(NUM.format(value))
  const [dirty, setDirty] = useState(false)
  useEffect(() => { setV(NUM.format(value)); setDirty(false) }, [value])
  const commit = () => {
    const x = Number(v.replace(/,/g, ''))
    if (dirty && Number.isFinite(x) && x >= 0 && x !== value) onSave(x)
    else setV(NUM.format(value))
    setDirty(false)
  }
  return <label className="mi-tg-q" data-set={set || undefined}>
    <input inputMode="decimal" aria-label="Batch quantity" value={v} size={Math.max(2, v.length)} onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => { setV(e.target.value); setDirty(true) }} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLInputElement).blur() } }}/>
    {unit && <span>{unit}</span>}
  </label>
}
