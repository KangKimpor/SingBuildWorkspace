import { effectiveCol, effectiveImages, effectiveMark, formatCell, formatCol } from './formulas'
import { batchesOf, sheetValues } from './stage'
import { remarkKey } from './store'
import { MARK_LABELS, PCT_CELLS, QTY_CELLS } from './types'
import type { Batch, CellKey, ColKey, ImageSet, MatEdits, MatItem, Scalar } from './types'

const CELL_KEYS: ReadonlySet<string> = new Set<string>([...QTY_CELLS, ...PCT_CELLS])
const IMAGE_KEYS: ReadonlySet<string> = new Set<string>(['image', 'sample'])
/** Remark column keys in the table (`${team}-now`). */
const REMARK_COLUMNS = [['purchase', 'purchase-now'], ['pm', 'pm-now']] as const

const NONE: ReadonlySet<string> = new Set()
const EMPTY_EDITS: MatEdits = Object.freeze({})

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i])
/** Blank (`null`) and `0` represent the same zero quantity/percentage, so reverting back to 0 clears the Changed mark. */
const sameCell = (a: Scalar, b: Scalar) => a === b || ((a === null || a === 0) && (b === null || b === 0))
const normCol = (item: MatItem, key: ColKey) => {
  const s = formatCol(effectiveCol(item, key)).trim()
  return key === 'msStatus' && /^not yet submit$/i.test(s) ? '' : s
}
const normBatch = (b: Batch, single: boolean) => ({
  qty: single ? null : b.qty ?? null,
  startPlan: b.startPlan ?? '', start: b.start ?? '',
  madePlan: b.madePlan ?? '', made: b.made ?? '',
  shipPlan: b.shipPlan ?? '', ship: b.ship ?? '',
  arrPlan: b.arrPlan ?? '', arr: b.arr ?? '',
})
const sameBatches = (a: MatItem, b: MatItem) => {
  const ba = batchesOf(a).batches, bb = batchesOf(b).batches
  if (ba.length !== bb.length) return false
  const single = ba.length === 1
  return JSON.stringify(ba.map((x) => normBatch(x, single))) === JSON.stringify(bb.map((x) => normBatch(x, single)))
}

// Cache per immutable MatItem + week so editing one row never re-evaluates effective() / batchesOf() for all other rows (D-94).
interface FieldDiffCache {
  week: string
  fields: readonly string[]
  /** Cached Sets indexed by remark bitmask (0 = none, 1 = purchase, 2 = pm, 3 = both) so memoized rows keep stable refs. */
  sets: (ReadonlySet<string> | undefined)[]
}
const FIELD_DIFF = new WeakMap<MatItem, FieldDiffCache>()

function fieldDiffsOf(item: MatItem, week: string): FieldDiffCache {
  const hit = FIELD_DIFF.get(item)
  if (hit && hit.week === week) return hit
  const fields: string[] = []
  if (item.changedWeek === week) {
    const base: MatItem = { ...item, edits: item.weekEdits ?? EMPTY_EDITS }
    const keys = new Set([...Object.keys(item.edits), ...Object.keys(base.edits)])
    const now = sheetValues(item)
    const then = keys.size ? sheetValues(base) : now
    for (const key of keys) {
      if (key === 'notYetPo') continue
      if (CELL_KEYS.has(key)) {
        if (!sameCell(now[key as CellKey], then[key as CellKey])) fields.push(key)
      } else if (IMAGE_KEYS.has(key)) {
        if (!sameList(effectiveImages(item, key as ImageSet), effectiveImages(base, key as ImageSet))) fields.push(key)
      } else if (key === 'batches') {
        // Batches (D-89, D-91): compared semantically so collapsing back to one equivalent batch clears the Changed mark.
        if (!sameBatches(item, base)) fields.push(key)
      } else if (key === 'mark') {
        if (effectiveMark(item) !== effectiveMark(base)) fields.push(key)
      } else if (normCol(item, key as ColKey) !== normCol(base, key as ColKey)) {
        fields.push(key)
      }
    }
  }
  const entry: FieldDiffCache = { week, fields, sets: [] }
  FIELD_DIFF.set(item, entry)
  return entry
}

function changedColumns(item: MatItem, remarks: Record<string, string>, week: string): ReadonlySet<string> {
  if (item.kind !== 'item') return NONE
  const entry = fieldDiffsOf(item, week)
  const hasPurchase = !!remarks[remarkKey(item.id, 'purchase', week)]?.trim()
  const hasPm = !!remarks[remarkKey(item.id, 'pm', week)]?.trim()
  const mask = (hasPurchase ? 1 : 0) | (hasPm ? 2 : 0)
  if (entry.fields.length === 0 && mask === 0) return NONE
  let set = entry.sets[mask]
  if (!set) {
    const next = new Set<string>(entry.fields)
    if (hasPurchase) next.add(REMARK_COLUMNS[0][1])
    if (hasPm) next.add(REMARK_COLUMNS[1][1])
    set = next
    entry.sets[mask] = set
  }
  return set
}

/** Changed columns by item id, for the items with at least one change this week. */
export function changedCells(items: MatItem[], remarks: Record<string, string>, week: string): ReadonlyMap<string, ReadonlySet<string>> {
  const byItem = new Map<string, ReadonlySet<string>>()
  for (const item of items) {
    const cols = changedColumns(item, remarks, week)
    if (cols.size) byItem.set(item.id, cols)
  }
  return byItem
}

/** Formatted value a changed cell held at the start of the week (`weekEdits`), for the indicator tooltip. */
export function previousCellValue(item: MatItem, colKey: string): string {
  if (colKey === 'purchase-now' || colKey === 'pm-now') return 'Empty'
  const base: MatItem = { ...item, edits: item.weekEdits ?? EMPTY_EDITS }
  if (CELL_KEYS.has(colKey)) {
    return formatCell(colKey as CellKey, sheetValues(base)[colKey as CellKey]) || 'Empty'
  }
  if (IMAGE_KEYS.has(colKey)) {
    const count = effectiveImages(base, colKey as ImageSet).length
    return count === 1 ? '1 photo' : `${count} photos`
  }
  if (colKey === 'batches') return base.edits.batches?.length ? `${base.edits.batches.length} batches` : 'One batch'
  if (colKey === 'mark') {
    const m = effectiveMark(base)
    return m ? MARK_LABELS[m] : 'Active'
  }
  return formatCol(effectiveCol(base, colKey as ColKey)) || 'Empty'
}
