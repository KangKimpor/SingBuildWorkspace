export type Pkg = 'bp03' | 'bp04'
export type Sheet = 'id' | 'mep' | 'review' | 'changelog'
export type Team = 'pm' | 'purchase'
export const QTY_CELLS = ['total', 'po', 'shd', 'onsite', 'remaining'] as const
export const PCT_CELLS = ['notYetPo', 'placed', 'production', 'waiting', 'shipping', 'arrived'] as const
export type CellKey = (typeof QTY_CELLS)[number] | (typeof PCT_CELLS)[number]
export type FormulaKey =
  | 'notYetPo' | 'placedPoOverTotal' | 'shdOverPo' | 'waiting' | 'arrived'
  | 'totalMinusOnsite' | 'shdMinusOnsite' | 'totalMinusShd'
export type Scalar = number | string | null
export type Source = { f: FormulaKey } | { v: Scalar }
export type ColKey = 'no' | 'pic' | 'bp02' | 'code' | 'description' | 'location' | 'spec' | 'brand' | 'source'
  | 'msPlan' | 'msActual' | 'msApproved' | 'msStatus' | 'ssPlan' | 'ssActual' | 'ssApproved'
  | 'poPlan' | 'poActual' | 'arrPlan' | 'arrActual' | 'procRemarks' | 'unit' | 'lastUpdated'
  /** App-only plan dates (D-88, D-89): when production should start and finish and when the goods should ship. The workbook has
   * no column for them. They belong to a material delivered in one batch; split into batches, each batch carries its own. */
  | 'startPlan' | 'prodPlan' | 'shipPlan'

export const SOURCE_COLS = ['no', 'code', 'description', 'pic', 'bp02', 'location', 'spec', 'brand', 'source'] as const
export const MS_STATUS_OPTIONS = [
  'Not Yet Submit',
  'Under Review',
  'Approved',
  'Approved with comments',
  'Approved Partial',
  'Revise & Resubmit',
  'Rejected',
  'Information only',
  'Not Required',
] as const

export type EditableColKey = Exclude<ColKey, 'lastUpdated'>
export type ImageSet = 'image' | 'sample'
export type MatMark = 'done' | 'tracking' | 'omit'
export const MARK_LABELS: Record<MatMark, string> = { done: 'Completed', tracking: 'On tracking', omit: 'Omitted' }
/**
 * One production and delivery batch (D-89). A material ordered once can be made and delivered in parts: each batch has a
 * quantity and four steps (production started, production finished, shipped, on site), each with a plan date and the date it
 * happened. An actual is an ISO date, or "done" when it happened on a day nobody recorded. `qty` null: the rest of the order.
 */
export interface Batch {
  id: string
  qty?: number | null
  startPlan?: string; start?: string
  madePlan?: string; made?: string
  shipPlan?: string; ship?: string
  arrPlan?: string; arr?: string
}
export type FieldKey = CellKey | EditableColKey | ImageSet | 'batches' | 'mark'
export type FieldValue = number | string | string[] | Batch[] | null
export type MatEdits = Partial<Record<CellKey, number | string>>
  & Partial<Record<EditableColKey, string>>
  & Partial<Record<ImageSet, string[]>>
  & { batches?: Batch[]; mark?: MatMark | '' }

export interface MatData {
  cols: Partial<Record<ColKey, Scalar>>        // dates as 'YYYY-MM-DD'; text kept as typed
  cells: Partial<Record<CellKey, Source>>
  mark?: 'done' | 'tracking' | 'omit'
  images?: { image?: string[]; sample?: string[] }  // file names under /mat/ or storage:<path>
  notes?: Partial<Record<CellKey | ColKey, string>> // e.g. the '=296+8' expression
  note?: string[]                              // kind 'note' rows: the row's cells, left to right
  end?: number                                 // section rows: pos of the last row the section covers
  level?: number                               // section rows: 0 for a top-level section, +1 per enclosing section
}
export interface MatItem {
  id: string
  package: Pkg
  sheet: Sheet
  pos: number
  kind: 'section' | 'item' | 'note'
  data: MatData
  edits: MatEdits
  updatedAt: string
  /** Reporting week (Sunday) of the last edit made in the tracker; the workbook import leaves it null. */
  changedWeek?: string | null
  /** `edits` as they stood when the item was first edited in `changedWeek`; cells that differ from it are changed this week. */
  weekEdits?: MatEdits | null
  /** Who made the last edit (auth user id); null for rows only the workbook import has touched. */
  updatedBy?: string | null
}

/** One change in the activity log (D-58): what a setter wrote, by whom and when. */
export interface MatLog {
  id: number
  itemId: string
  at: string
  by: string | null
  kind: 'fields' | 'remark'
  /** `fields`: the patch as saved (null puts the imported value back). `remark`: `{ team, body }`, the body cut to 160 characters. */
  detail: Record<string, unknown>
  /** What the change replaced (D-64): `fields`, the previous override of each key (null: none, the workbook value); `remark`, `{ team, week, body }`. Absent on older rows. */
  before?: Record<string, unknown> | null
}
