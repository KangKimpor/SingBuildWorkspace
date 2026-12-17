import { effectiveCol, effectiveImages, effectiveMark, formatCell, formatCol, isIsoDate } from './formulas'
import { BATCH_STAGE_LABEL, BATCH_STEPS, DONE, batchesOf, batchStage, sheetValues, storedBatches } from './stage'
import { remarkKey } from './store'
import { MARK_LABELS, PCT_CELLS, QTY_CELLS } from './types'
import type { Batch, CellKey, ColKey, MatItem, MatLog, Team } from './types'

const NUM = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
const DAY_MONTH_YEAR = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const FULL_DATE_CACHE = new Map<string, string>()

function fmtDate(iso: string): string {
  let hit = FULL_DATE_CACHE.get(iso)
  if (hit === undefined) {
    hit = DAY_MONTH_YEAR.format(new Date(`${iso}T00:00:00`))
    FULL_DATE_CACHE.set(iso, hit)
  }
  return hit
}

export const FIELD_NAMES: Partial<Record<string, string>> = {
  msPlan: 'submission plan date',
  msActual: 'submission date',
  msApprovedPlan: 'approval plan date',
  msApproved: 'approval date',
  msStatus: 'submission status',
  ssPlan: 'sample plan date',
  ssActual: 'sample submission date',
  ssApproved: 'sample approval date',
  poPlan: 'order plan date',
  poActual: 'order date',
  startPlan: 'production start plan',
  prodPlan: 'production finish plan',
  shipPlan: 'shipping plan',
  arrPlan: 'arrival plan date',
  arrActual: 'arrival date',
  batches: 'delivery batches',
  mark: 'status mark',
  total: 'BOQ quantity',
  po: 'ordered quantity',
  shd: 'approved SHD',
  onsite: 'on-site quantity',
  remaining: 'remaining quantity',
  placed: 'placed order %',
  production: 'production %',
  waiting: 'waiting for shipment %',
  shipping: 'shipping %',
  arrived: 'arrived %',
  unit: 'unit',
  description: 'description',
  code: 'code',
  no: 'item number',
  brand: 'brand',
  location: 'location',
  spec: 'specification',
  source: 'source',
  pic: 'owner',
  bp02: 'BP02 approval',
  procRemarks: 'procurement remarks',
  image: 'submission photos',
  sample: 'sample photos',
}

const CELL_KEYS: ReadonlySet<string> = new Set<string>([...QTY_CELLS, ...PCT_CELLS])
const QTY_SET: ReadonlySet<string> = new Set<string>(QTY_CELLS)
const DERIVED_PCT_KEYS: ReadonlySet<string> = new Set<string>(['production', 'waiting', 'shipping', 'notYetPo', 'placed', 'arrived'])
const TEAM_LABEL: Record<Team, string> = { purchase: 'Purchase', pm: 'PM' }
const sentence = (label: string) => label.charAt(0).toUpperCase() + label.slice(1)

export interface LogDiffRow {
  key: string
  label: string
  from: string | null
  to: string
}

/** The material as it would be with `overrides` applied (null removes an override back to workbook source). */
export function applyEditsPreview(item: MatItem, overrides: Record<string, unknown>): MatItem {
  const edits = { ...item.edits } as Record<string, unknown>
  for (const [k, v] of Object.entries(overrides)) {
    if (v === null || v === undefined) delete edits[k]
    else edits[k] = v
  }
  return { ...item, edits: edits as MatItem['edits'] }
}

/** A field's human-readable value on `item` without noisy "(workbook)" tags. */
export function formatFieldValue(item: MatItem, key: string): string {
  if (key === 'image' || key === 'sample') {
    const n = effectiveImages(item, key).length
    return n ? `${n} photo${n === 1 ? '' : 's'}` : 'No photos'
  }
  if (key === 'mark') {
    const m = effectiveMark(item)
    return m ? MARK_LABELS[m] : 'Active'
  }
  if (key === 'batches') {
    const list = storedBatches(item)
    if (!list || list.length <= 1) {
      const b = list?.[0] ?? batchesOf(item).batches[0]
      return b ? BATCH_STAGE_LABEL[batchStage(b)] : 'Ordered'
    }
    const on = list.filter((b) => batchStage(b) === 'onsite').length
    return `${list.length} batches${on ? ` (${on} on site)` : ''}`
  }
  if (CELL_KEYS.has(key)) {
    const v = sheetValues(item)[key as CellKey]
    const out = typeof v === 'number' && QTY_SET.has(key)
      ? NUM.format(v)
      : formatCell(key as CellKey, v)
    return out.trim() || 'Not set'
  }
  const v = effectiveCol(item, key as ColKey)
  if (isIsoDate(v)) return fmtDate(v)
  return formatCol(v).trim() || 'Not set'
}

const fmtStepVal = (v: string | undefined) => !v ? 'Not set' : v === DONE ? 'Done' : isIsoDate(v) ? fmtDate(v) : v

/** Translates a change in `batches` into clear human-readable diff rows instead of "1 batch → 1 batch". */
function diffBatches(beforeList: Batch[], afterList: Batch[]): LogDiffRow[] {
  const rows: LogDiffRow[] = []
  const many = beforeList.length > 1 || afterList.length > 1
  if (beforeList.length !== afterList.length) {
    rows.push({
      key: 'batches:count',
      label: 'Batches',
      from: `${beforeList.length} ${beforeList.length === 1 ? 'batch' : 'batches'}`,
      to: `${afterList.length} ${afterList.length === 1 ? 'batch' : 'batches'}`,
    })
  }
  const byIdBefore = new Map(beforeList.map((b) => [b.id, b]))
  afterList.forEach((after, idx) => {
    const before = byIdBefore.get(after.id) ?? (beforeList.length === 1 && afterList.length === 1 ? beforeList[0] : undefined)
    const prefix = many ? `Batch ${idx + 1} · ` : ''
    if (!before) return
    const stBefore = batchStage(before)
    const stAfter = batchStage(after)
    if (stBefore !== stAfter) {
      rows.push({
        key: `batch:${after.id}:stage`,
        label: `${prefix}Procurement`,
        from: BATCH_STAGE_LABEL[stBefore],
        to: BATCH_STAGE_LABEL[stAfter],
      })
    }
    if ((before.qty ?? null) !== (after.qty ?? null) && many) {
      rows.push({
        key: `batch:${after.id}:qty`,
        label: `${prefix}Quantity`,
        from: typeof before.qty === 'number' ? NUM.format(before.qty) : 'Auto',
        to: typeof after.qty === 'number' ? NUM.format(after.qty) : 'Auto',
      })
    }
    for (const st of BATCH_STEPS) {
      const pBefore = before[st.plan] ?? ''
      const pAfter = after[st.plan] ?? ''
      if (pBefore !== pAfter) {
        rows.push({
          key: `batch:${after.id}:${st.plan}`,
          label: `${prefix}${st.title} plan`,
          from: fmtStepVal(pBefore),
          to: fmtStepVal(pAfter),
        })
      }
      const aBefore = before[st.key] ?? ''
      const aAfter = after[st.key] ?? ''
      // Only show the actual date row if a real ISO date was added/changed/cleared (skip automatic DONE markers when stage already explains it).
      const realDateChanged = aBefore !== aAfter && (isIsoDate(aBefore) || isIsoDate(aAfter))
      if (realDateChanged) {
        rows.push({
          key: `batch:${after.id}:${st.key}`,
          label: `${prefix}${st.title} date`,
          from: fmtStepVal(aBefore),
          to: fmtStepVal(aAfter),
        })
      }
    }
  })
  return rows
}

/** One clear, human-readable headline for an activity entry. */
export function describeLog(entry: MatLog, item?: MatItem | null): string {
  const d = entry.detail
  const before = (entry.before ?? null) as Record<string, unknown> | null

  if (d._created) return 'added this material'

  if (entry.kind === 'remark') {
    const team = d.team === 'pm' ? 'PM' : 'Purchase'
    const body = typeof d.body === 'string' ? d.body.trim() : ''
    const hadOld = typeof before?.body === 'string' && before.body.trim().length > 0
    if (!body) return `cleared the ${team} note`
    return hadOld ? `updated the ${team} note` : `wrote a ${team} note`
  }

  const keys = Object.keys(d)
  if ('mark' in d) {
    if (d.mark === 'omit') return 'omitted this material'
    if (d.mark === '' || (d.mark === null && before?.mark === 'omit')) return 'restored this material'
    return 'updated the row mark'
  }

  if (keys.length === 1 && keys[0] === 'pic') {
    return typeof d.pic === 'string' && d.pic ? `assigned to ${d.pic}` : 'cleared the owner'
  }

  if (keys.includes('batches')) {
    if (item && before) {
      const beforeItem = applyEditsPreview(item, before)
      const afterItem = applyEditsPreview(item, d)
      const bBefore = batchesOf(beforeItem).batches
      const bAfter = batchesOf(afterItem).batches
      if (bAfter.length > bBefore.length) {
        return bBefore.length === 1 ? `split into ${bAfter.length} batches` : `added Batch ${bAfter.length}`
      }
      if (bAfter.length < bBefore.length) {
        return bAfter.length === 1 ? 'merged back to one batch' : 'removed a batch'
      }
      const diffs = diffBatches(bBefore, bAfter)
      const stageChange = diffs.find((r) => r.key.endsWith(':stage'))
      if (stageChange) {
        return `${stageChange.label.startsWith('Batch') ? stageChange.label.replace(' · Procurement', '') + ': ' : ''}moved to ${stageChange.to}`
      }
      const planChange = diffs.find((r) => r.key.includes('Plan'))
      if (planChange) {
        return planChange.to === 'Not set' ? `cleared ${planChange.label.toLowerCase()}` : `set ${planChange.label.toLowerCase()} to ${planChange.to}`
      }
      const dateChange = diffs.find((r) => r.label.endsWith('date'))
      if (dateChange) {
        return dateChange.to === 'Not set' ? `cleared ${dateChange.label.toLowerCase()}` : `set ${dateChange.label.toLowerCase()} to ${dateChange.to}`
      }
      const qtyChange = diffs.find((r) => r.key.endsWith(':qty'))
      if (qtyChange) return `updated ${qtyChange.label.toLowerCase()}`
    }
    return 'updated delivery progress'
  }

  if (typeof d.msStatus === 'string' && d.msStatus) {
    if (d.msStatus === 'Not Required') return 'marked submission not required'
    if (d.msStatus === 'Not Yet Submit') return 'moved submission to Not submitted'
    return `moved submission to ${d.msStatus}`
  }

  if ('onsite' in d) {
    return typeof d.onsite === 'number'
      ? `set on-site quantity to ${NUM.format(d.onsite)}`
      : 'reset on-site quantity'
  }

  if ('poActual' in d) {
    if (typeof d.poActual === 'string' && isIsoDate(d.poActual)) return `logged order placed (${fmtDate(d.poActual)})`
    if (d.poActual === '' || d.poActual === null) return 'cleared order placed'
  }

  if (keys.some((k) => k === 'image' || k === 'sample')) return 'updated photos'

  if (keys.length === 1) {
    const k = keys[0]!
    if (k === 'notYetPo') return 'updated material'
    const val = d[k]
    const name = FIELD_NAMES[k] ?? k
    if (val === null || val === '') return `cleared ${name}`
    if (typeof val === 'string' && isIsoDate(val)) return `set ${name} to ${fmtDate(val)}`
    return `updated ${name}`
  }

  const visible = keys.filter((k) => !DERIVED_PCT_KEYS.has(k))
  return `updated ${visible.length || keys.length} fields`
}

/** Category tag for quick visual scanning in the Activity feed. */
export type LogCategory = 'stage' | 'plan' | 'qty' | 'note' | 'omit' | 'add' | 'edit'

export function logCategory(entry: MatLog): LogCategory {
  const d = entry.detail
  if (d._created) return 'add'
  if (entry.kind === 'remark') return 'note'
  if ('mark' in d) return 'omit'
  const keys = Object.keys(d)
  if (keys.every((k) => k.endsWith('Plan'))) return 'plan'
  if (keys.some((k) => k === 'msStatus' || k === 'batches' || k === 'poActual' || k === 'arrActual' || k === 'msActual' || k === 'msApproved')) return 'stage'
  if (keys.some((k) => QTY_SET.has(k))) return 'qty'
  return 'edit'
}

/** Human-readable field diffs for an activity entry, hiding redundant auto-calculated percentage side-effects. */
export function logDiffs(entry: MatLog, item: MatItem): LogDiffRow[] {
  const d = entry.detail
  if (entry.kind === 'remark' || d._created) return []
  const before = (entry.before ?? null) as Record<string, unknown> | null
  const beforeItem = before ? applyEditsPreview(item, before) : null
  const afterItem = applyEditsPreview(item, d)
  const keys = Object.keys(d)
  const hasHighLevel = keys.some((k) => k === 'batches' || k === 'onsite' || k === 'poActual' || k === 'arrActual')
  const rows: LogDiffRow[] = []

  if (keys.includes('batches') && beforeItem) {
    rows.push(...diffBatches(batchesOf(beforeItem).batches, batchesOf(afterItem).batches))
  }

  for (const k of keys) {
    if (k === 'batches' && beforeItem) continue
    if (k === 'notYetPo' || (hasHighLevel && DERIVED_PCT_KEYS.has(k))) continue
    const from = beforeItem && k in (before ?? {}) ? formatFieldValue(beforeItem, k) : null
    const to = formatFieldValue(afterItem, k)
    if (from !== null && from === to) continue
    rows.push({
      key: k,
      label: sentence(FIELD_NAMES[k] ?? k),
      from,
      to,
    })
  }
  return rows
}

/** Human-readable "Now → After undo" diff rows for the Revert confirmation dialog. */
export function revertDiffs(entry: MatLog, item: MatItem, remarks: Record<string, string>): LogDiffRow[] {
  const before = (entry.before ?? {}) as Record<string, unknown>
  if (entry.kind === 'remark') {
    const team = before.team as Team
    const week = String(before.week ?? '')
    const now = (remarks[remarkKey(item.id, team, week)] ?? '').trim()
    const after = String(before.body ?? '').trim()
    if (now === after) return []
    return [{
      key: 'body',
      label: `${TEAM_LABEL[team] ?? 'Team'} note`,
      from: now || 'No note',
      to: after || 'No note',
    }]
  }

  const restored = applyEditsPreview(item, before)
  const keys = Object.keys(before)
  const hasHighLevel = keys.some((k) => k === 'batches' || k === 'onsite' || k === 'poActual' || k === 'arrActual')
  const rows: LogDiffRow[] = []

  if (keys.includes('batches')) {
    rows.push(...diffBatches(batchesOf(item).batches, batchesOf(restored).batches))
  }

  for (const k of keys) {
    if (k === 'batches') continue
    if (k === 'notYetPo' || (hasHighLevel && DERIVED_PCT_KEYS.has(k))) continue
    const now = formatFieldValue(item, k)
    const after = formatFieldValue(restored, k)
    if (now === after) continue
    rows.push({
      key: k,
      label: sentence(FIELD_NAMES[k] ?? k),
      from: now,
      to: after,
    })
  }
  return rows
}
