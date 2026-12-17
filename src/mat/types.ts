/** A material list: the three NBC workbooks, or the package a company project added in the app names (D-141). */
export type Pkg = 'bp02' | 'bp03' | 'bp04' | (string & {})
export type Sheet = 'id' | 'mep' | 'review' | 'changelog'
/** The material list a progress project has, from its id ("nbc-bp02" -> 'bp02'); null for other projects. */
export const projectPackage = (projectId: string): Pkg | null => (/(?:^|-)(bp0[234])$/.exec(projectId)?.[1] as Pkg | undefined) ?? null
/** A company project's material list: the package it names, else the one its id gives (BP02 to BP04). */
export const materialPackage = (project: { id: string; materials?: string }): Pkg | null => project.materials || projectPackage(project.id)
/** Packages imported from a client workbook, which "Export to workbook" writes back into: the BP workbooks and Chamkarmon's
 * Material and Joinery Tracker (D-152). Other lists added in the app have none. */
export const workbookPackage = (pkg: Pkg) => /^bp0[234]$/.test(pkg) || pkg === 'chamkarmon'
/** A material sheet as the package's workbook names it: Chamkarmon's one sheet is its "Material Master". */
export const sheetLabel = (pkg: Pkg, sheet: 'id' | 'mep') => sheet === 'mep' ? 'MEP Material' : pkg === 'chamkarmon' ? 'Material Master' : 'ID Material'
export type Team = 'pm' | 'purchase'
export const remarkKey = (itemId: string, team: Team, week: string) => `${itemId}:${team}:${week}`
export const QTY_CELLS = ['total', 'po', 'shd', 'onsite', 'remaining'] as const
export const PCT_CELLS = ['notYetPo', 'placed', 'production', 'waiting', 'shipping', 'arrived'] as const
export type CellKey = (typeof QTY_CELLS)[number] | (typeof PCT_CELLS)[number]
export type FormulaKey =
  | 'notYetPo' | 'placedPoOverTotal' | 'shdOverPo' | 'waiting' | 'arrived'
  | 'totalMinusOnsite' | 'shdMinusOnsite' | 'totalMinusShd'
  /** BP02's own two: =1-AG and =AG-AH-AJ-AK. */
  | 'oneMinusPlaced' | 'placedRemainder'
export type Scalar = number | string | null
export type Source = { f: FormulaKey } | { v: Scalar }
export type ColKey = 'no' | 'pic' | 'bp02' | 'code' | 'description' | 'location' | 'spec' | 'brand' | 'source'
  | 'msPlan' | 'msActual' | 'msApproved' | 'msStatus' | 'ssPlan' | 'ssActual' | 'ssApproved'
  | 'poPlan' | 'poActual' | 'arrPlan' | 'arrActual' | 'procRemarks' | 'unit' | 'lastUpdated'
  /** The workbook's PM Team Remarks as imported (BP02 fills it). In the app they are PM notes, so this is not editable. */
  | 'pmRemarks'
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

export type EditableColKey = Exclude<ColKey, 'lastUpdated' | 'pmRemarks'>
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
  avg?: 'children'                             // section rows (BP02): each sub-section counts as one value in the average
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
  /** Client-side record of `edits` values written by automated status changes (never sent to Postgres). */
  systemEdits?: Partial<Record<FieldKey, FieldValue>>
  /** Client-side record of fields explicitly entered by hand (used for read-only derived fields if ever edited manually). */
  manualEdits?: Partial<Record<FieldKey, true>>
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
