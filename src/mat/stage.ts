import { colPatchValue, effective, effectiveCol, effectiveMark, formatCol, isIsoDate, n } from './formulas'
import { PCT_CELLS } from './types'
import type { Batch, CellKey, EditableColKey, FieldKey, FieldValue, MatData, MatEdits, MatItem, Scalar } from './types'

/**
 * The item-centric view of a material (D-57): one derived stage and one next step per row,
 * computed from the workbook columns rather than stored. Every action writes plain column
 * and cell edits through `setFields`, so the Sheet view and the export see the same values.
 */
export const STAGES = [
  { id: 'notsub', label: 'Not submitted' },
  { id: 'review', label: 'Under review' },
  { id: 'revise', label: 'Revise' },
  { id: 'approved', label: 'Approved' },
  { id: 'notreq', label: 'Not required' },
  { id: 'ordered', label: 'Ordered' },
  { id: 'production', label: 'In production' },
  { id: 'waiting', label: 'Waiting for shipment' },
  { id: 'shipping', label: 'Shipping' },
  { id: 'partial', label: 'Partly on site' },
  { id: 'onsite', label: 'On site' },
] as const
export type StageId = (typeof STAGES)[number]['id']
export const STAGE: Record<StageId, (typeof STAGES)[number]> = Object.fromEntries(STAGES.map((s) => [s.id, s])) as never

/**
 * The two tracks a material moves along (D-64). Submission is the consultant's side (submitted, approved), Procurement the
 * purchase side (ordered, shipped, on site). They are shown as two columns and moved independently; the single `stageOf` is
 * the furthest of the two, for the board, the pipeline and the overview counts. D-69 adds Not required to Submission, and
 * Production, Waiting for shipment and Shipping (formerly Delivering) to Procurement.
 */
export const SUB_STAGES = ['notsub', 'review', 'revise', 'approved', 'notreq'] as const
export type SubStage = (typeof SUB_STAGES)[number]
export const PROC_STAGES = ['none', 'ordered', 'production', 'waiting', 'shipping', 'partial', 'onsite'] as const
export type ProcStage = (typeof PROC_STAGES)[number]
export const PROC_NONE = { id: 'none', label: 'Not ordered' } as const

const DAY = 864e5
const toDay = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10))
/** Whole days from `b` to `a` (positive when `a` is later). */
export const days = (a: string, b: string) => Math.round((toDay(a) - toDay(b)) / DAY)
export const addDaysIso = (iso: string, count: number) => new Date(toDay(iso) + count * DAY).toISOString().slice(0, 10)
export const todayIso = (now = new Date()) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`

const date = (item: MatItem, col: EditableColKey) => {
  const v = effectiveCol(item, col)
  return isIsoDate(v) ? v : null
}
const text = (item: MatItem, col: EditableColKey) => formatCol(effectiveCol(item, col)).trim()

/** `totalText`: the workbook's own words when the total is not a number ("As per BOQ", "TBC"), else null. */
export interface Qty { total: number; po: number; shd: number; onsite: number; unit: string; totalText: string | null }
export function qtyOf(item: MatItem): Qty {
  const e = effective(item)
  const t = e.total
  return { total: n(t), po: n(e.po), shd: n(e.shd), onsite: n(e.onsite), unit: text(item, 'unit'), totalText: typeof t === 'string' && t.trim() ? t.trim() : null }
}

/** The workbook's procurement percentages: "Production in progress", "Waiting for shipment" (a formula: production less
 * shipped and arrived) and "Shipping on the way". The three procurement stages between Ordered and on site read them (D-69). */
const pctOf = (item: MatItem, key: 'production' | 'waiting' | 'shipping') => n(effective(item)[key])

/**
 * A material that needs no submission (D-69): the status says "Not required" (or the workbook's "Not Submit, Exist in BP02"),
 * or the submission date column holds "N/A". An approval still wins: an approved material is approved.
 */
const NOT_REQUIRED = /^(not required|not submit\s+exist in bp0?2)/i
export const NOT_REQUIRED_STATUS = 'Not Required'
const isNa = (value: string) => /^(n\/?a|not required)$/i.test(value)

export function submissionOf(item: MatItem): SubStage {
  const status = text(item, 'msStatus')
  if (date(item, 'msApproved') || /^approved/i.test(status)) return 'approved'
  if (NOT_REQUIRED.test(status) || (!date(item, 'msActual') && isNa(text(item, 'msActual')))) return 'notreq'
  if (/revise|reject/i.test(status)) return 'revise'
  if (date(item, 'msActual') || /under review/i.test(status)) return 'review'
  return 'notsub'
}
/**
 * The Procurement stage (D-69, D-89). Split into batches, it is the furthest any batch has got: every batch on site is On site,
 * some on site is Partly on site, otherwise the furthest of Shipping, Waiting for shipment, Production and Ordered. Delivered as
 * one, it is read from the workbook's order date and quantities and its production, waiting and shipping percentages.
 */
export function procurementOf(item: MatItem): ProcStage {
  const stored = storedBatches(item)
  if (!stored) return workbookProcurement(item)
  const q = qtyOf(item), st = stored.map(batchStage)
  if (st.every((s) => s === 'onsite')) return 'onsite'
  if (st.includes('onsite') || q.onsite > 0) return 'partial'
  for (const s of ['shipping', 'waiting', 'production'] as const) if (st.includes(s)) return s
  return !date(item, 'poActual') && q.po <= 0 ? 'none' : 'ordered'
}
function workbookProcurement(item: MatItem): ProcStage {
  const q = qtyOf(item)
  if (q.total > 0 ? q.onsite >= q.total : !!date(item, 'arrActual')) return 'onsite'
  if (q.onsite > 0) return 'partial'
  if (!date(item, 'poActual') && q.po <= 0) return 'none'
  if (pctOf(item, 'shipping') > 0) return 'shipping'
  if (pctOf(item, 'waiting') > 0) return 'waiting'
  if (pctOf(item, 'production') > 0) return 'production'
  return 'ordered'
}

/** The five percentage cells the Sheet shows per material (types.ts `PCT_CELLS`). */
export type PctCell = (typeof PCT_CELLS)[number]
/** A row's percentages: a number, or the workbook's own text ("N/A") for an omitted material. */
export type PctValues = Record<PctCell, Scalar>

const pctCache = new WeakMap<MatData, WeakMap<MatEdits, PctValues>>()

/**
 * The percentages the Sheet shows, derived from the Procurement status and the batches rather than read from the
 * workbook (D-98). `procurementOf` and `workbookProcurement` still read the raw `effective()` percentages, so the
 * status is decided from the workbook and these values follow it; they never feed back into it.
 */
export function stagePercentages(item: MatItem): PctValues {
  let byEdits = pctCache.get(item.data)
  if (byEdits) {
    const hit = byEdits.get(item.edits)
    if (hit) return hit
  } else {
    byEdits = new WeakMap()
    pctCache.set(item.data, byEdits)
  }
  const out = computeStagePercentages(item)
  byEdits.set(item.edits, out)
  return out
}

const sheetPctCache = new WeakMap<MatData, WeakMap<MatEdits, PctValues>>()

/**
 * The percentages shown in the Sheet: manual overrides in `edits` take precedence over the status-derived values
 * (`stagePercentages`), and are overwritten whenever a Procurement status change happens.
 */
export function sheetPercentages(item: MatItem): PctValues {
  let byEdits = sheetPctCache.get(item.data)
  if (byEdits) {
    const hit = byEdits.get(item.edits)
    if (hit) return hit
  } else {
    byEdits = new WeakMap()
    sheetPctCache.set(item.data, byEdits)
  }
  const derived = stagePercentages(item)
  const out: PctValues = { ...derived }
  for (const cell of PCT_CELLS) {
    const edit = item.edits[cell]
    if (edit !== undefined && edit !== null && edit !== derived[cell]) out[cell] = edit
  }
  byEdits.set(item.edits, out)
  return out
}

const sheetValCache = new WeakMap<MatData, WeakMap<MatEdits, Record<CellKey, Scalar>>>()

/** Every cell value as shown in the Sheet: workbook/edited quantities plus `sheetPercentages`. */
export function sheetValues(item: MatItem): Record<CellKey, Scalar> {
  let byEdits = sheetValCache.get(item.data)
  if (byEdits) {
    const hit = byEdits.get(item.edits)
    if (hit) return hit
  } else {
    byEdits = new WeakMap()
    sheetValCache.set(item.data, byEdits)
  }
  const out: Record<CellKey, Scalar> = { ...effective(item), ...sheetPercentages(item) }
  byEdits.set(item.edits, out)
  return out
}

function editsWithout(edits: MatEdits, key: CellKey): MatEdits {
  const next = { ...edits }
  delete next[key]
  return next
}

function previewPatch(item: MatItem, patch: Patch): MatItem {
  const edits = { ...item.edits } as Record<string, FieldValue | undefined>
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === undefined) delete edits[k]
    else edits[k] = v
  }
  return { ...item, edits: edits as MatEdits }
}

/**
 * True when `cell` carries a manual override in the Sheet (ignoring status-written percentage keys that already match
 * what the current Procurement status derives).
 */
export function isSheetOverride(item: MatItem, cell: CellKey): boolean {
  const edit = item.edits[cell]
  if (edit === undefined || edit === null) return false
  if (!(PCT_CELLS as readonly string[]).includes(cell)) return true
  const cur = sheetPercentages(item)[cell as PctCell]
  const without = sheetPercentages({ ...item, edits: editsWithout(item.edits, cell) })[cell as PctCell]
  return cur !== without
}

/** Value to save for a Sheet percentage edit: null when matching the underlying derived/workbook value so no redundant override stays. */
export function pctEditValue(item: MatItem, cell: PctCell, value: FieldValue): FieldValue {
  if (value === null) return null
  const without = sheetPercentages({ ...item, edits: editsWithout(item.edits, cell) })[cell]
  return value === without ? null : value
}

/** Clears manual Sheet percentage overrides when a direct field/date/quantity edit moves the material's Procurement stage. */
export function clearPctOverridesOnStatusChange(item: MatItem, patch: Patch): Patch {
  if (procurementOf(previewPatch(item, patch)) === procurementOf(item)) return patch
  for (const k of PCT_CELLS) {
    if (!(k in patch) && item.edits[k] !== undefined && item.edits[k] !== null) patch[k] = null
  }
  return patch
}

function stagePctValues(proc: ProcStage, arrived: number): { production: number; waiting: number; shipping: number } {
  if (proc === 'waiting') return { production: 1, waiting: 1, shipping: 0 }
  if (proc === 'shipping') return { production: 1, waiting: 0, shipping: 0 }
  if (proc === 'partial') return { production: 1, waiting: 1 - arrived, shipping: 1 }
  if (proc === 'onsite') return { production: 1, waiting: 0, shipping: 1 }
  return { production: 0, waiting: 0, shipping: 0 }
}

function computeStagePercentages(item: MatItem): PctValues {
  const raw = effective(item)
  // Omitted materials keep exactly what the workbook shows.
  if (effectiveMark(item) === 'omit') return Object.fromEntries(PCT_CELLS.map((c) => [c, raw[c]])) as PctValues
  const q = qtyOf(item), proc = procurementOf(item)
  const placed = q.total > 0 ? Math.min(1, q.po / q.total) : proc === 'none' ? 0 : 1
  const arrived = q.total > 0 ? Math.min(1, Math.max(0, q.onsite) / q.total) : proc === 'onsite' ? 1 : 0
  const out: PctValues = { placed, production: 0, waiting: 0, shipping: 0, arrived: 0 }
  const stored = storedBatches(item)
  if (stored && stored.length > 1) {
    // Truly split into 2+ batches: the shares of `batchesPatch`, so the Sheet and the saved cells cannot drift.
    Object.assign(out, batchPctShares(stored.map(batchStage)))
  } else {
    if (proc === 'none') out.placed = 0
    Object.assign(out, stagePctValues(proc, arrived))
    if (proc === 'partial') out.arrived = arrived
    else if (proc === 'onsite') { out.placed = 1; out.arrived = 1 }
  }
  return out
}
/** Whether the sample step is skipped: its approval or submission column says "N/A" or "Not required". */
export function sampleSkipped(item: MatItem): boolean {
  return !date(item, 'ssApproved') && (isNa(text(item, 'ssApproved')) || isNa(text(item, 'ssActual')))
}
/** Marks the sample step as not required ("N/A") or clears those markers so it is required again. */
export function sampleSkipPatch(item: MatItem, skip: boolean): Patch {
  const patch: Patch = {}
  if (skip) {
    if (!isNa(text(item, 'ssApproved'))) col(item, 'ssApproved', 'N/A', patch)
    return patch
  }
  if (isNa(text(item, 'ssApproved'))) col(item, 'ssApproved', '', patch)
  if (isNa(text(item, 'ssActual'))) col(item, 'ssActual', '', patch)
  return patch
}
export function stageOf(item: MatItem): StageId {
  const proc = procurementOf(item)
  return proc === 'none' ? submissionOf(item) : proc
}

/** `expected`: the date is derived (sample approval 14 days after sample submission), not a plan column. */
export interface NextStep { label: string; date: string | null; diff: number | null; done: boolean; expected: boolean }
const NEXT = new WeakMap<MatItem, { today: string; next: NextStep }>()
/**
 * What has to happen next and when it is due (D-89): the timeline's current step, leaving out the sample (it runs beside the
 * main flow) and, once the order is placed, submission steps nobody recorded. A step with no plan date of its own is due by the
 * next plan date in its track (submission by the approval plan, production start by the production finish plan, and so on, down
 * to the arrival plan), so the Late and Due counts do not wait for every date to be entered.
 */
export function nextOf(item: MatItem, today: string): NextStep {
  const hit = NEXT.get(item)
  if (hit && hit.today === today) return hit.next
  const cur = mainStone(stonesOf(item, today))
  const next: NextStep = cur
    ? { label: cur.todo, date: cur.due || null, diff: cur.due ? days(cur.due, today) : null, done: false, expected: !!cur.expected }
    : { label: 'Complete', date: null, diff: null, done: true, expected: false }
  NEXT.set(item, { today, next })
  return next
}

export const ATTENTION = [
  { id: 'late', label: 'Late', hint: 'Next step is past its plan date', test: (i: MatItem, t: string) => { const x = nextOf(i, t); return x.diff !== null && x.diff < 0 } },
  { id: 'soon', label: 'Due in 14 days', hint: 'Submit, approve, order or deliver', test: (i: MatItem, t: string) => { const x = nextOf(i, t); return x.diff !== null && x.diff >= 0 && x.diff <= 14 } },
  { id: 'quiet', label: 'No changes for 2+ wks', hint: 'Open, nobody has touched it', test: (i: MatItem, t: string) => stageOf(i) !== 'onsite' && days(t, i.updatedAt.slice(0, 10)) > 14 },
] as const
export type AttentionId = (typeof ATTENTION)[number]['id']

type Patch = Partial<Record<FieldKey, FieldValue>>
const col = (item: MatItem, key: EditableColKey, value: string, patch: Patch) => { patch[key] = colPatchValue(item, key, value) }
/** A cell edit relative to its imported value: null when it matches (including 0 matching blank), so the override goes away. */
export function cellPatch(item: MatItem, key: CellKey, value: number): FieldValue {
  const src = item.data.cells[key]
  if (!src) return value === 0 ? null : value
  if ('v' in src && (src.v === value || (value === 0 && (src.v === null || src.v === '')))) return null
  return value
}

/** Stages a person moves a material to directly; Partly on site comes from setting the quantity on site (`onsitePatch`). */
export type MoveStage = Exclude<StageId, 'partial'>

/**
 * Status-patch rule (stateless, no edit-origin tracking):
 * 1. An explicit status move ALWAYS reaches its target status: it may change the cells that decide the stage
 *    (clearing msApproved/msActual when moving Submission back; setting onsite to total for On site; clearing
 *    onsite, poActual/po, or arrActual when no numeric total exists, when moving back before those stages).
 * 2. Every other cell a status move touches is fill-only: it writes only when empty and never overwrites a
 *    non-empty value entered in the Sheet (existing PO/arrival/plan dates, PO qty when it already holds the
 *    stage, or custom msStatus text in the same stage family). Stamping "today" never overwrites an existing date.
 * 3. When a stage-deciding cell already satisfies the target stage (e.g. Ordered with poActual or po > 0 set,
 *    or On site with onsite >= total), leave it as it is.
 *
 * Moves the Submission track only: the submission and approval dates and the status. Procurement is left as it is, so marking
 * an ordered material "Under review" again does not cancel its order. When `explicitDate` is true (the user picked a date),
 * the target stage's date is updated to `on` even if a date was already recorded.
 */
export function submissionPatch(item: MatItem, to: SubStage, on: string, explicitDate = false): Patch {
  const patch: Patch = {}
  const keep = (key: EditableColKey) => date(item, key) ?? on
  const clearDate = (key: EditableColKey) => { if (date(item, key)) col(item, key, '', patch) }
  const status = text(item, 'msStatus')
  if (to === 'notsub') {
    if (date(item, 'msActual') || isNa(text(item, 'msActual'))) col(item, 'msActual', '', patch)
    clearDate('msApproved')
    if (!status || /^(approved|revise|reject|under review)/i.test(status) || NOT_REQUIRED.test(status)) {
      const srcStatus = formatCol(item.data.cols.msStatus).trim()
      col(item, 'msStatus', srcStatus ? 'Not Yet Submit' : '', patch)
    }
  }
  // A resubmission or explicit date choice takes the date given; otherwise a first submission keeps a date already recorded.
  if (to === 'review') {
    col(item, 'msActual', explicitDate || submissionOf(item) === 'revise' ? on : keep('msActual'), patch)
    clearDate('msApproved')
    if (!/under review/i.test(status)) col(item, 'msStatus', 'Under Review', patch)
  }
  if (to === 'revise') {
    col(item, 'msActual', keep('msActual'), patch)
    clearDate('msApproved')
    if (!/revise|reject/i.test(status)) col(item, 'msStatus', 'Revise & Resubmit', patch)
  }
  // Not required: the status says so (the Sheet's status column shows it); an approval date would still read as approved, so it goes.
  if (to === 'notreq') {
    clearDate('msApproved')
    if (submissionOf(item) !== 'notreq' || date(item, 'msApproved')) col(item, 'msStatus', NOT_REQUIRED_STATUS, patch)
  }
  if (to === 'approved') {
    col(item, 'msActual', keep('msActual'), patch)
    col(item, 'msApproved', explicitDate ? on : keep('msApproved'), patch)
    if (!/^approved/i.test(status)) col(item, 'msStatus', 'Approved', patch)
  }
  return patch
}

function applyOrderPatch(item: MatItem, to: Exclude<ProcStage, 'partial'>, on: string, explicitDate: boolean, patch: Patch) {
  const q = qtyOf(item)
  if (to === 'none') {
    if (date(item, 'poActual')) col(item, 'poActual', '', patch)
    if (q.po > 0) patch.po = cellPatch(item, 'po', 0)
  } else if (to === 'ordered' && explicitDate) {
    col(item, 'poActual', on, patch)
    if (q.po <= 0 && q.total > 0) patch.po = cellPatch(item, 'po', q.total)
  } else if (!date(item, 'poActual') && q.po <= 0) {
    col(item, 'poActual', on, patch)
    if (q.total > 0) patch.po = cellPatch(item, 'po', q.total)
  }
}

/**
 * Moves the Procurement track only: order date and quantity, the batches, the quantity on site and the arrival date. Every
 * material moves through its batches (D-89), one batch when it is not split: the status moves every batch to that step (keeping
 * dates already recorded unless `explicitDate` is true, clearing later ones) and `batchesPatch` writes the workbook columns
 * that follow from them. Production In Progress and Shipping On The Way say how much of the order has finished production and
 * how much has arrived (D-98), so a material in production or on the way keeps its step in a one-batch `batches` edit: the
 * percentages alone cannot tell it from one just ordered or waiting for shipment.
 */
export function procurementPatch(item: MatItem, to: Exclude<ProcStage, 'partial'>, on: string, explicitDate = false): Patch {
  const step = PROC_STEP[to], upTo = step ? BATCH_STEP_KEYS.indexOf(step) : -1
  const existing = batchesOf(item).batches
  const next = existing.map((b) => {
    let out = upTo < BATCH_STEP_KEYS.length - 1 ? setBatchStep(b, BATCH_STEP_KEYS[upTo + 1]!, '') : { ...b }
    if (step) {
      const keepExisting = isDone(out[step]) ? out[step]! : (step === 'arr' && existing.length === 1 ? date(item, 'arrActual') : null)
      out = setBatchStep(out, step, explicitDate ? on : keepExisting ?? on)
    }
    return out
  })
  const { patch, waiting } = computeBatchesPatch(item, next, on, explicitDate && to === 'onsite', true)
  let targetWaiting = waiting
  if (to !== 'onsite' && qtyOf(item).onsite > 0 && !('onsite' in patch)) {
    patch.onsite = cellPatch(item, 'onsite', 0)
    const shares = stagePctValues(to, 0)
    syncStagePctPatch(item, shares, patch)
    targetWaiting = shares.waiting
  }
  applyOrderPatch(item, to, on, explicitDate, patch)
  if (targetWaiting !== undefined && 'po' in patch) {
    setPct(item, 'waiting', targetWaiting, patch)
  }
  return patch
}

/** What a percentage cell reads once the other edits in `patch` are applied and its own override is removed. */
function pctAfter(item: MatItem, key: 'waiting', patch: Patch) {
  const edits = { ...item.edits } as Record<string, unknown>
  for (const [k, v] of Object.entries(patch)) { if (v === null) delete edits[k]; else edits[k] = v }
  delete edits[key]
  return n(effective({ ...item, edits: edits as MatItem['edits'] })[key])
}

/**
 * Sets a percentage cell against what it would read with the other changes in `patch` applied: null removes any override (the
 * workbook's formula or value shows again); a number is written only when the cell would not already read it.
 */
function setPct(item: MatItem, key: 'waiting', value: number | null, patch: Patch) {
  const base = pctAfter(item, key, patch)
  const hasEdit = item.edits[key] !== undefined && item.edits[key] !== null
  if (value === null || base === value) {
    if (hasEdit) patch[key] = null
    else delete patch[key]
  } else {
    patch[key] = value
  }
}

function syncStagePctPatch(
  item: MatItem,
  shares: { production: number; waiting: number; shipping: number },
  patch: Patch,
) {
  for (const key of ['production', 'shipping'] as const) {
    const value = shares[key]
    const cur = effective(item)[key]
    const hasEdit = item.edits[key] !== undefined && item.edits[key] !== null
    if (cur !== value && !(cur === null && value === 0)) {
      patch[key] = cellPatch(item, key, value)
    } else if (hasEdit) {
      const norm = cellPatch(item, key, value)
      if (norm !== item.edits[key]) patch[key] = norm
      else delete patch[key]
    } else {
      delete patch[key]
    }
  }
  setPct(item, 'waiting', shares.waiting, patch)
}

/**
 * The column and cell edits that put a material in `stage` on `on` (the board and bulk moves). A submission stage also takes
 * the order back; a procurement stage also marks the submission approved. Earlier real dates are kept and missing ones get
 * `on`; later steps are cleared only where they hold a real date or a positive quantity.
 */
export function stagePatch(item: MatItem, stage: MoveStage, on: string, explicitDate = false): Patch {
  if ((SUB_STAGES as readonly string[]).includes(stage)) {
    return { ...procurementPatch(item, 'none', on), ...submissionPatch(item, stage as SubStage, on, explicitDate) }
  }
  // A material that needs no submission keeps that when it is ordered; any other is marked approved (preserving custom Approved status text).
  const sub = submissionOf(item) === 'notreq' ? {} : submissionPatch(item, 'approved', on)
  return { ...sub, ...procurementPatch(item, stage as Exclude<ProcStage, 'partial'>, on, explicitDate) }
}

/** Existing recorded ISO date for a stage, used to prefill the completion-date picker when editing or moving stages. */
export function stageRecordedDate(item: MatItem, stage: StageId | 'none', batchId?: string): string {
  if (stage === 'review') return date(item, 'msActual') ?? ''
  if (stage === 'approved') return date(item, 'msApproved') ?? ''
  if (stage === 'ordered') return date(item, 'poActual') ?? ''
  const step = PROC_STEP[stage as Exclude<ProcStage, 'partial'>]
  if (!step) return ''
  const { batches } = batchesOf(item)
  const target = batchId ? batches.find((b) => b.id === batchId) : batches[0]
  const raw = target?.[step]
  return isIsoDate(raw) ? raw : step === 'arr' ? (date(item, 'arrActual') ?? '') : ''
}

/** Sets the quantity on site; reaching the total fills an empty arrival date and a first delivery fills an empty order. More than the total is kept. */
export function onsitePatch(item: MatItem, onsite: number, on: string): Patch {
  const q = qtyOf(item), value = Math.max(0, onsite)
  const patch: Patch = { onsite: cellPatch(item, 'onsite', value) }
  if (value > 0 && !date(item, 'poActual') && q.po <= 0) {
    col(item, 'poActual', on, patch)
    if (q.total > 0) patch.po = cellPatch(item, 'po', q.total)
  }
  if (q.total > 0 && value >= q.total) {
    if (!date(item, 'arrActual')) col(item, 'arrActual', on, patch)
  } else if (q.total <= 0 && date(item, 'arrActual')) {
    col(item, 'arrActual', '', patch)
  }
  const beforeProc = procurementOf(item)
  const afterProc = procurementOf(previewPatch(item, patch))
  if (afterProc !== beforeProc) {
    clearPctOverridesOnStatusChange(item, patch)
  } else if (afterProc === 'partial' && value !== q.onsite) {
    for (const k of ['arrived', 'waiting'] as const) {
      if (item.edits[k] !== undefined && item.edits[k] !== null) patch[k] = null
    }
  }
  return patch
}

/** The current edits for the keys a patch touches, so the change can be put back exactly (undefined: no override). */
export function snapshot(item: MatItem, patch: Patch): Patch {
  const before: Patch = {}
  const edits = item.edits as Record<string, FieldValue | undefined>
  for (const key of Object.keys(patch) as FieldKey[]) before[key] = edits[key] ?? null
  return before
}

/** Drops keys whose value would not change the edits, so an action that changes nothing saves nothing. */
export function effectivePatch(item: MatItem, patch: Patch): Patch {
  const edits = item.edits as Record<string, FieldValue | undefined>
  const out: Patch = {}
  const same = (a: FieldValue | undefined, b: FieldValue) => a === b || (typeof b === 'object' && b !== null && JSON.stringify(a) === JSON.stringify(b))
  for (const [key, value] of Object.entries(patch) as [FieldKey, FieldValue][]) if (!same(edits[key] ?? null, value)) out[key] = value
  return out
}

/** One section header row of the workbook: its number ("1.1.2"), its name, and how deep it sits. */
export interface SectionInfo { id: string; no: string; name: string; label: string; depth: number; parent: string | null; appCreated?: boolean }
export interface SectionTree {
  /** Every section, in workbook order. */
  sections: SectionInfo[]
  /** Each material's enclosing sections, outermost first, by item id. Materials above the first section have none. */
  pathOf: Map<string, SectionInfo[]>
}

/**
 * The workbook's section nesting (1 Wall Finishing > 1.1 L23 Club Lounge > 1.1.1 Stone/Marble), as the Sheet shows it.
 * The name is the section row's text columns joined, the same text the Sheet's section band shows after the number.
 * A section covers rows up to its `end` (the importer's SUBTOTAL range); `level` says how deep it is.
 */
export function sectionTree(rows: MatItem[]): SectionTree {
  const sections: SectionInfo[] = []
  const pathOf = new Map<string, SectionInfo[]>()
  const stack: { info: SectionInfo; level: number; end: number }[] = []
  const leave = (pos: number) => { while (stack.length && stack.at(-1)!.end < pos) stack.pop() }
  for (const row of rows) {
    if (row.kind === 'section') {
      const level = row.data.level ?? 0
      leave(row.pos)
      while (stack.length && stack.at(-1)!.level >= level) stack.pop()
      const no = text(row, 'no')
      // The person-in-charge column names a section only when nothing else does: BP02 also fills it beside the title.
      const name = (['bp02', 'code', 'description'] as const).map((k) => text(row, k)).filter(Boolean).join(' ') || text(row, 'pic')
      const info: SectionInfo = {
        id: row.id, no, name, label: [no, name].filter(Boolean).join(' ') || 'Section',
        depth: stack.length, parent: stack.at(-1)?.info.id ?? null, appCreated: row.id.includes('-sec-'),
      }
      sections.push(info)
      stack.push({ info, level, end: row.data.end ?? Infinity })
    } else if (row.kind === 'item') {
      leave(row.pos)
      if (stack.length) pathOf.set(row.id, stack.map((s) => s.info))
    }
  }
  return { sections, pathOf }
}

/** Suggests the next section/location/category number given a parent section and its existing direct children. */
export function nextSectionNo(parent: Pick<SectionInfo, 'no'> | null, siblings: readonly Pick<SectionInfo, 'no'>[]): string {
  if (!parent) {
    let max = 0
    for (const s of siblings) {
      const m = /^(\d+)$/.exec(s.no.trim())
      if (m) max = Math.max(max, Number(m[1]))
    }
    return String(max + 1)
  }
  const prefix = parent.no.trim()
  if (!prefix) return String(siblings.length + 1)
  let max = 0
  for (const s of siblings) {
    const raw = s.no.trim()
    if (raw.startsWith(`${prefix}.`)) {
      const rest = raw.slice(prefix.length + 1)
      if (/^\d+$/.test(rest)) max = Math.max(max, Number(rest))
    } else {
      const m = /\.(\d+)$/.exec(raw)
      if (m) max = Math.max(max, Number(m[1]))
    }
  }
  return `${prefix}.${max + 1}`
}

/* ---------------- batches and the timeline (D-89) ---------------- */

export type BatchStep = 'start' | 'made' | 'ship' | 'arr'
type BatchPlan = 'startPlan' | 'madePlan' | 'shipPlan' | 'arrPlan'
export const BATCH_STEP_KEYS: readonly BatchStep[] = ['start', 'made', 'ship', 'arr']
type BatchProc = Exclude<ProcStage, 'none' | 'ordered' | 'partial'>
/**
 * The four steps every batch passes, after the order. `col`: where a material delivered as one batch keeps the step's plan date
 * (Production finished keeps D-88's `prodPlan`); `stage`: the Procurement stage that marks the step done.
 */
export const BATCH_STEPS: readonly { key: BatchStep; plan: BatchPlan; col: EditableColKey; title: string; todo: string; stage: BatchProc }[] = [
  { key: 'start', plan: 'startPlan', col: 'startPlan', title: 'Production started', todo: 'Start production', stage: 'production' },
  { key: 'made', plan: 'madePlan', col: 'prodPlan', title: 'Production finished', todo: 'Finish production', stage: 'waiting' },
  { key: 'ship', plan: 'shipPlan', col: 'shipPlan', title: 'Shipped', todo: 'Ship', stage: 'shipping' },
  { key: 'arr', plan: 'arrPlan', col: 'arrPlan', title: 'On site', todo: 'Deliver to site', stage: 'onsite' },
]
/** The batch step each Procurement stage reaches (none and Ordered reach none of them). */
const PROC_STEP: Record<Exclude<ProcStage, 'partial'>, BatchStep | null> = { none: null, ordered: null, production: 'start', waiting: 'made', shipping: 'ship', onsite: 'arr' }
/** A step that happened on a day nobody recorded. */
export const DONE = 'done'
export const isDone = (v: string | undefined) => v === DONE || isIsoDate(v)
export type BatchStage = 'planned' | 'production' | 'waiting' | 'shipping' | 'onsite'
export const BATCH_STAGE_LABEL: Record<BatchStage, string> = { planned: 'Ordered', production: 'In production', waiting: 'Waiting for shipment', shipping: 'Shipping', onsite: 'On site' }
/** The five stages one batch moves through once ordered, in order (D-91). */
export const BATCH_PROC_STAGES = ['ordered', 'production', 'waiting', 'shipping', 'onsite'] as const
export type BatchProcStage = (typeof BATCH_PROC_STAGES)[number]

/** The Procurement stage of one batch, accounting for whether the order itself has been placed. */
export function batchProcStage(item: MatItem, b: Batch): Exclude<ProcStage, 'partial'> {
  const st = batchStage(b)
  if (st !== 'planned') return st
  return !date(item, 'poActual') && qtyOf(item).po <= 0 ? 'none' : 'ordered'
}
/** Moves a single batch to `to` (keeping earlier recorded dates, clearing later ones) and syncs the workbook summary. */
export function batchStagePatch(item: MatItem, batchId: string, to: BatchProcStage, on: string, explicitDate = false): Patch {
  const step = PROC_STEP[to], upTo = step ? BATCH_STEP_KEYS.indexOf(step) : -1
  const existing = batchesOf(item).batches
  const next = existing.map((b) => {
    if (b.id !== batchId) return { ...b }
    let out = upTo < BATCH_STEP_KEYS.length - 1 ? setBatchStep(b, BATCH_STEP_KEYS[upTo + 1]!, '') : { ...b }
    if (step) {
      const keepExisting = isDone(out[step]) ? out[step]! : (step === 'arr' && existing.length === 1 ? date(item, 'arrActual') : null)
      out = setBatchStep(out, step, explicitDate ? on : keepExisting ?? on)
    }
    return out
  })
  const { patch, waiting } = computeBatchesPatch(item, next, on, explicitDate && to === 'onsite', true)
  let targetWaiting = waiting
  if (to !== 'onsite' && existing.length === 1 && qtyOf(item).onsite > 0 && !('onsite' in patch)) {
    patch.onsite = cellPatch(item, 'onsite', 0)
    const shares = stagePctValues(to, 0)
    syncStagePctPatch(item, shares, patch)
    targetWaiting = shares.waiting
  }
  applyOrderPatch(item, to, on, explicitDate, patch)
  if (targetWaiting !== undefined && 'po' in patch) {
    setPct(item, 'waiting', targetWaiting, patch)
  }
  return patch
}

/** The batches a person has set up, or null for a material delivered as one (read from the workbook columns). */
export function storedBatches(item: MatItem): Batch[] | null {
  const b = item.edits.batches
  return Array.isArray(b) && b.length ? b : null
}
/** How far a batch has got: its furthest step done. */
export function batchStage(b: Batch): BatchStage {
  return isDone(b.arr) ? 'onsite' : isDone(b.ship) ? 'shipping' : isDone(b.made) ? 'waiting' : isDone(b.start) ? 'production' : 'planned'
}
/**
 * A material's batches. Until someone splits it, a material is one batch read from the workbook: its plan dates from the plan
 * columns, its steps done by the Procurement stage, its arrival from the arrival date.
 */
export function batchesOf(item: MatItem): { batches: Batch[]; stored: boolean } {
  const stored = storedBatches(item)
  if (stored) return { batches: stored, stored: true }
  const proc = workbookProcurement(item), at = (...s: ProcStage[]) => s.includes(proc) ? DONE : undefined
  const iso = (key: EditableColKey) => date(item, key) ?? undefined
  return { stored: false, batches: [{
    id: 'b1', qty: null,
    startPlan: iso('startPlan'), start: at('production', 'waiting', 'shipping', 'partial', 'onsite'),
    madePlan: iso('prodPlan'), made: at('waiting', 'shipping', 'partial', 'onsite'),
    shipPlan: iso('shipPlan'), ship: at('shipping', 'partial', 'onsite'),
    arrPlan: iso('arrPlan'), arr: proc === 'onsite' ? iso('arrActual') ?? DONE : undefined,
  }] }
}
/** The quantity the batches share: the ordered quantity, else the total. */
export const orderBase = (q: Qty) => q.po > 0 ? q.po : q.total
/** Each batch's quantity: its own, or an even share of what the others leave (`qty` null: the rest of the order). */
export function batchQty(batches: Batch[], base: number): number[] {
  const set = batches.reduce((s, b) => s + (typeof b.qty === 'number' ? b.qty : 0), 0)
  const open = batches.filter((b) => typeof b.qty !== 'number').length
  const rest = open ? Math.max(0, base - set) / open : 0
  return batches.map((b) => typeof b.qty === 'number' ? b.qty : rest)
}
/** Marks a step done on `value` (a date or DONE) and any earlier unmarked step done with it; '' clears the step and every later one. */
export function setBatchStep(b: Batch, step: BatchStep, value: string): Batch {
  const i = BATCH_STEP_KEYS.indexOf(step), out: Batch = { ...b }
  if (value) {
    out[step] = value
    for (const k of BATCH_STEP_KEYS.slice(0, i)) if (!isDone(out[k])) out[k] = DONE
  } else for (const k of BATCH_STEP_KEYS.slice(i)) delete out[k]
  return out
}
const round3 = (v: number) => Math.round(v * 1000) / 1000
const round6 = (v: number) => Math.round(v * 1e6) / 1e6
/**
 * D-98: each batch counts as an equal part. Production In Progress is the part that has finished production, Waiting For
 * Shipment the part made and not yet shipped, Shipping On The Way is 100% only once the shipping stage is done (any batch
 * has arrived on site), and Arrived WH & Site is the part on site. Shared by `batchesPatch` and `stagePercentages` so the
 * saved cells and the Sheet cannot drift.
 */
export function batchPctShares(stages: readonly BatchStage[]): { production: number; waiting: number; shipping: number; arrived: number } {
  const part = (test: (s: BatchStage) => boolean) => round6(stages.filter(test).length / stages.length)
  return {
    production: part((s) => s === 'waiting' || s === 'shipping' || s === 'onsite'),
    waiting: part((s) => s === 'waiting'),
    shipping: stages.some((s) => s === 'onsite') ? 1 : 0,
    arrived: part((s) => s === 'onsite'),
  }
}
/**
 * The batches as they will be with one more (D-89). A material delivered as one becomes batch 1; when part of it is already on
 * site, that part is batch 1 (delivered) and the balance batch 2. Otherwise the new batch takes what the others leave of the
 * order, or half of the last batch when they already cover it.
 */
export function withNewBatch(item: MatItem): Batch[] {
  const { batches, stored } = batchesOf(item), q = qtyOf(item), base = orderBase(q)
  if (batches.length >= MAX_BATCHES) return batches
  const ids = batches.map((b) => Number(/^b(\d+)$/.exec(b.id)?.[1] ?? 0))
  const id = `b${Math.max(batches.length, ...ids) + 1}`
  if (!stored && workbookProcurement(item) === 'partial' && base > 0 && q.onsite < base) {
    const first: Batch = { ...batches[0]!, qty: q.onsite, arr: date(item, 'arrActual') ?? DONE }
    return [first, { id, qty: round3(base - q.onsite), arrPlan: first.arrPlan }]
  }
  if (base <= 0) return [...batches, { id, qty: null }]
  const qty = batchQty(batches, base)
  const list = batches.map((b, i) => ({ ...b, qty: round3(qty[i]!) }))
  const left = round3(base - qty.reduce((a, b) => a + b, 0))
  if (left > 0) return [...list, { id, qty: left }]
  const last = list.at(-1)!, half = Math.floor((last.qty ?? 0) / 2 * 1000) / 1000
  last.qty = round3((last.qty ?? 0) - half)
  return [...list, { id, qty: half }]
}
export const BATCH_KEYS: ReadonlySet<string> = new Set(['id', 'qty', 'startPlan', 'start', 'madePlan', 'made', 'shipPlan', 'ship', 'arrPlan', 'arr'])
export const MAX_BATCHES = 12
export const MAX_BATCH_STRING = 40
/** A batch as it is saved: known keys only, required `id`, strings capped at 40 chars, and finite numeric `qty` (mirroring `kw_private.mat_valid_field`). */
export function cleanBatch(b: Batch, fallback?: number | string): Batch {
  const entries: [string, number | string][] = []
  let hasId = false
  for (const [k, v] of Object.entries(b)) {
    if (!BATCH_KEYS.has(k)) continue
    if (k === 'qty') {
      if (typeof v === 'number' && Number.isFinite(v)) entries.push([k, v])
    } else if (typeof v === 'string' && v.length > 0) {
      entries.push([k, v.slice(0, MAX_BATCH_STRING)])
      if (k === 'id') hasId = true
    }
  }
  if (!hasId) {
    const fallbackId = typeof fallback === 'string' && fallback.length > 0
      ? fallback
      : `b${typeof fallback === 'number' ? fallback + 1 : 1}`
    entries.unshift(['id', fallbackId.slice(0, MAX_BATCH_STRING)])
  }
  return Object.fromEntries(entries) as unknown as Batch
}
function computeBatchesPatch(
  item: MatItem,
  next: Batch[],
  on: string,
  explicitArr = false,
  forceSyncPct = false,
): { patch: Patch; waiting?: number } {
  const cleaned = next.slice(0, MAX_BATCHES).map((b, i) => cleanBatch(b, `b${i + 1}`))
  if (cleaned.length === 0) return { patch: storedBatches(item) ? { batches: null } : {} }
  const only = cleaned.length === 1 ? cleaned[0]! : null
  // One batch is kept while it holds a recorded date, or a step the percentages cannot show: started but not finished, or
  // shipped but not arrived (D-98).
  const keepStored = !only || isIsoDate(only.start) || isIsoDate(only.made) || isIsoDate(only.ship)
    || ['production', 'shipping'].includes(batchStage(only))
  const patch: Patch = keepStored ? { batches: cleaned } : storedBatches(item) ? { batches: null } : {}
  if (!keepStored && only) {
    // Collapsing back to one batch with no batch-only actual dates: fill empty flat plan columns without overwriting existing ones.
    for (const st of BATCH_STEPS) {
      const plan = isIsoDate(only[st.plan]) ? only[st.plan]! : ''
      if (plan && !date(item, st.col)) col(item, st.col, plan, patch)
    }
  } else {
    const latest = (list: (string | undefined)[]) => list.filter((v): v is string => isIsoDate(v)).sort().at(-1)
    const plan = latest(cleaned.map((b) => b.arrPlan))
    if (plan && !date(item, 'arrPlan')) col(item, 'arrPlan', plan, patch)
  }
  const shape = (list: Batch[]) => JSON.stringify(list.map((b) => [b.qty ?? null, batchStage(b)]))
  if (!forceSyncPct && storedBatches(item) && keepStored && shape(batchesOf(item).batches) === shape(cleaned)) return { patch }
  const q = qtyOf(item), base = orderBase(q), qty = batchQty(cleaned, base), st = cleaned.map(batchStage)
  const share = (test: (s: BatchStage) => boolean) => cleaned.reduce((sum, _, i) => sum + (test(st[i]!) ? qty[i]! : 0), 0)
  const setCell = (key: 'po' | 'onsite', value: number) => {
    if (n(effective(item)[key]) !== value) patch[key] = cellPatch(item, key, value)
  }
  const all = st.every((s) => s === 'onsite')
  // A batch under way means the order was placed; one already ordered by quantity keeps its (missing) date rather than a made-up one.
  if (st.some((s) => s !== 'planned') && !date(item, 'poActual') && q.po <= 0) {
    col(item, 'poActual', on, patch)
    if (q.total > 0) setCell('po', q.total)
  }
  const latestArr = cleaned.map((b) => b.arr).filter((v): v is string => isIsoDate(v)).sort().at(-1)
  if (all) {
    const arr = explicitArr ? (latestArr ?? date(item, 'arrActual') ?? on) : (date(item, 'arrActual') ?? latestArr ?? on)
    if (arr !== date(item, 'arrActual')) col(item, 'arrActual', arr, patch)
  } else if (q.total <= 0 && date(item, 'arrActual')) {
    col(item, 'arrActual', '', patch)
  }
  const nextOnsite = base > 0 ? (all ? Math.max(q.onsite, q.total > 0 ? q.total : base) : round3(share((s) => s === 'onsite'))) : q.onsite
  if (base > 0) setCell('onsite', nextOnsite)
  // D-98: split materials (2+ batches) share percentages equally by batch count; single-batch materials match the Sheet's
  // stage percentages (`stagePctValues`) so saved cells and the Sheet stay consistent.
  if (item.edits.placed !== undefined && item.edits.placed !== null) patch.placed = null
  if (item.edits.arrived !== undefined && item.edits.arrived !== null) patch.arrived = null
  const arrived = q.total > 0 ? Math.min(1, Math.max(0, nextOnsite) / q.total) : all ? 1 : 0
  const shares = cleaned.length > 1
    ? batchPctShares(st)
    : stagePctValues(all ? 'onsite' : nextOnsite > 0 ? 'partial' : st[0] === 'planned' ? 'ordered' : st[0]!, arrived)
  syncStagePctPatch(item, shares, patch)
  return { patch, waiting: shares.waiting }
}

/**
 * Saves the batches and keeps the workbook's summary of them in step, so the Sheet and the export agree with the List: the
 * latest arrival plan, and (when a step or a quantity changed) the order, the quantity on site, the arrival date, and the
 * production and shipping percentages (the share of the order started, and the share on the way; Waiting for shipment is the
 * workbook's own formula over them).
 */
export function batchesPatch(item: MatItem, next: Batch[], on: string, explicitArr = false): Patch {
  return computeBatchesPatch(item, next, on, explicitArr).patch
}

/** Where a timeline date is kept: a workbook column, or a field of one batch. */
export type DateTarget = { col: EditableColKey } | { batch: string; field: BatchPlan | BatchStep }
/**
 * One point on the timeline (D-66, D-88, D-89): submitted, approved and the sample on the Submission side; the order; then each
 * batch's production start and finish, shipment and arrival. A step is done by its date, or by the stage the material is in (an
 * approved status with no approval date is still approved). An unfinished step past its due date is late. A skipped step (D-69:
 * no submission or no sample needed) is neither done nor late, and the material moves past it.
 */
export interface Stone {
  key: string
  group: 'submission' | 'sample' | 'order' | 'batch'
  title: string
  /** What the step asks for while it is the one the material is at ("Place order", not "Order placed"). */
  todo: string
  /** Its own plan date ('' when none). */
  plan: string
  /** The plan date, or the next plan date in its batch standing in for it ('' when none). */
  due: string
  planAt: DateTarget | null
  /** Where the date it happened is recorded; null when only the Procurement status marks it. */
  doneAt: DateTarget | null
  batch?: { id: string; index: number; count: number; step: BatchStep; stored: boolean; stage: BatchProc }
  /** The real date it was reached, when there is one; `note` holds workbook text such as "TBC" in that column. */
  date: string; note: string; done: boolean; late: boolean; skipped: boolean; expected?: boolean; sub?: string
}
type StoneInput = Omit<Stone, 'done' | 'late' | 'skipped' | 'due' | 'date' | 'note'> & { reached: boolean; skip: boolean; keepOpen?: boolean; due?: string; date?: string; note?: string }
const STONES = new WeakMap<MatItem, { today: string; stones: Stone[] }>()
export function stonesOf(item: MatItem, today: string): Stone[] {
  const hit = STONES.get(item)
  if (hit && hit.today === today) return hit.stones
  const iso = (key: EditableColKey) => date(item, key) ?? ''
  const raw = (key: EditableColKey) => { const v = text(item, key); return v && !isIsoDate(effectiveCol(item, key)) ? v : '' }
  const sub = submissionOf(item), proc = procurementOf(item), noSub = sub === 'notreq'
  const subPlan = iso('msPlan'), approvalPlan = iso('msApprovedPlan')
  const sampleSent = iso('ssActual'), sampleApproved = !!iso('ssApproved') || /^approved/i.test(raw('ssApproved')), noSample = sampleSkipped(item)
  const out: Stone[] = []
  const add = ({ reached, skip, keepOpen, ...s }: StoneInput) => {
    const colAt = s.doneAt && 'col' in s.doneAt ? s.doneAt.col : null
    const date = s.date ?? (colAt ? iso(colAt) : '')
    const done = keepOpen ? false : (!!date || reached), skipped = skip && !done, due = s.due ?? s.plan
    out.push({ ...s, due, date, note: skipped ? '' : s.note ?? (colAt ? raw(colAt) : ''), done, skipped, late: !done && !skipped && !!due && days(due, today) < 0 })
  }
  add({ key: 'submitted', group: 'submission', title: 'Material submitted', todo: 'Submit material', plan: subPlan, due: subPlan || approvalPlan, planAt: null, doneAt: { col: 'msActual' }, reached: sub !== 'notsub' && !noSub, skip: noSub })
  add({ key: 'approved', group: 'submission', title: 'Material approved', todo: sub === 'revise' ? 'Resubmit' : 'Get approval', plan: approvalPlan, planAt: { col: 'msApprovedPlan' }, doneAt: { col: 'msApproved' }, reached: sub === 'approved', skip: noSub, sub: text(item, 'msStatus') })
  add({ key: 'sampleSub', group: 'sample', title: 'Sample submitted', todo: 'Submit sample', plan: iso('ssPlan'), planAt: { col: 'ssPlan' }, doneAt: { col: 'ssActual' }, reached: !!sampleSent || sampleApproved, skip: noSample })
  add({ key: 'sample', group: 'sample', title: 'Sample approved', todo: 'Get sample approved', plan: sampleSent ? addDaysIso(sampleSent, 14) : '', planAt: null, doneAt: { col: 'ssApproved' }, reached: sampleApproved, skip: noSample, expected: true })
  add({ key: 'ordered', group: 'order', title: 'Order placed', todo: 'Place order', plan: iso('poPlan'), planAt: { col: 'poPlan' }, doneAt: { col: 'poActual' }, reached: proc !== 'none', skip: false })
  const { batches, stored } = batchesOf(item), count = batches.length
  batches.forEach((b, index) => BATCH_STEPS.forEach((st, si) => {
    const v = b[st.key], plan = isIsoDate(b[st.plan]) ? b[st.plan]! : ''
    const todo = count > 1 ? `${st.todo} · Batch ${index + 1}`
      : proc === 'partial' && st.key === 'ship' ? 'Shipping'
      : proc === 'partial' && st.key === 'arr' ? 'Deliver the balance'
      : st.todo
    const keepOpen = count === 1 && proc === 'partial' && st.key === 'ship'
    add({
      key: `${b.id}:${st.key}`, group: 'batch', title: st.key === 'arr' && count === 1 ? 'Fully on site' : st.title, todo, plan,
      due: BATCH_STEPS.slice(si).map((x) => b[x.plan]).find((p): p is string => isIsoDate(p)) ?? '',
      planAt: stored ? { batch: b.id, field: st.plan } : { col: st.col },
      doneAt: stored ? { batch: b.id, field: st.key } : st.key === 'arr' ? { col: 'arrActual' } : { batch: b.id, field: st.key },
      batch: { id: b.id, index, count, step: st.key, stored, stage: st.stage },
      date: isIsoDate(v) ? v : '', note: !stored && st.key === 'arr' ? raw('arrActual') : '',
      // Partly on site in one unsplit batch: production stays done, while Shipped stays open regardless of a recorded ship date.
      reached: keepOpen ? false : BATCH_STEP_KEYS.slice(si).some((k) => isDone(b[k])), keepOpen, skip: false,
    })
  }))
  STONES.set(item, { today, stones: out })
  return out
}
const open = (s: Stone) => !s.done && !s.skipped
/**
 * The step that decides what happens next: the first one not done or skipped, leaving out the sample (it runs beside the main
 * flow) and, once the order is placed, submission steps nobody recorded (the material has moved on without them).
 */
export function mainStone(stones: Stone[]): Stone | null {
  const ordered = stones.some((s) => (s.group === 'order' || s.group === 'batch') && s.done)
  return stones.find((s) => open(s) && s.group !== 'sample' && !(ordered && s.group === 'submission')) ?? null
}
/** The step a material is at: the main step, else an open sample step only when a sample plan or submission was tracked. */
export const currentStone = (stones: Stone[]) =>
  mainStone(stones) ?? stones.find((s) => open(s) && s.group === 'sample' && (!!s.plan || stones.some((x) => x.group === 'sample' && x.done))) ?? null
