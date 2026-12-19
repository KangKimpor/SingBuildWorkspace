import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { UIEvent } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import * as Dialog from '@radix-ui/react-dialog'
import { ChevronDown, ChevronRight, ImageOff, Pencil, X } from '@/components/icons'
import { ChangedDot, formatChangedWhen } from '@/components/ChangedDot'
import { addDays } from '@/nbc/submissions'
import { previousCellValue } from './changes'
import {
  codeOf,
  computeSheetAverages,
  effectiveCol,
  effectiveImages,
  effectiveMark,
  formatCell,
  formatCol,
} from './formulas'
import { useMatImageSrc } from './images'
import { DateTextCell, NumberCell, RemarkCell, StatusCell, TextCell } from './MatCells'
import type { CellFailure, CellMove, OnCell, OnRemark } from './MatCells'
import { shortDate, weekWithWindow } from './MatItems'
import type { MatPicture } from './MatSourcePanel'
import { isSheetOverride, sheetValues } from './stage'
import { remarkKey } from './store'
import { MARK_LABELS, PCT_CELLS } from './types'
import type { CellKey, ColKey, EditableColKey, MatItem, MatLog, Scalar, Team } from './types'



export type ColumnView = 'all' | 'details' | 'submission' | 'procurement' | 'remarks'
export const COLUMN_VIEWS: { id: ColumnView; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'details', label: 'Details' },
  { id: 'submission', label: 'Submission' },
  { id: 'procurement', label: 'Procurement' },
  { id: 'remarks', label: 'Remarks & %' },
]

type ViewTag = Exclude<ColumnView, 'all'>
type EditMode = 'date' | 'status' | 'text' | 'longtext'
type RemarkWeek = 'before' | 'last' | 'now'

type Column = { key: string; label: string; width: number; group?: string; view?: ViewTag } & (
  | { type: 'col'; col: ColKey; long?: boolean; source?: boolean; edit?: EditMode }
  | { type: 'pictures'; set: 'image' | 'sample' }
  | { type: 'cell'; cell: CellKey }
  | { type: 'remark'; team: Team; week: RemarkWeek })

// QTY fits 1,284,500.75 without spilling into the next cell; PCT only ever shows up to "100%".
const DATE = 112, NUM = 76, QTY_W = 104, REMARK = 220, REMARK_HISTORY = 190
const col = (
  key: ColKey,
  label: string,
  width: number,
  group?: string,
  options?: { long?: boolean; source?: boolean; edit?: EditMode; view?: ViewTag },
): Column => ({ type: 'col', key, col: key, label, width, group, ...options })
const cell = (key: CellKey, label: string, group: string, view: ViewTag): Column =>
  ({ type: 'cell', key, cell: key, label, width: group === PCT ? NUM : QTY_W, group, view })
const remark = (team: Team, week: RemarkWeek, group: string): Column =>
  ({ type: 'remark', key: `${team}-${week}`, team, week, group, view: group === PROC ? 'procurement' : 'remarks',
    label: group === PROC
      // D-73: each Procurement remark column says which week it holds; Earlier remark carries the newest note before last week.
      ? week === 'now' ? 'This week remark' : week === 'last' ? 'Last week remark' : 'Earlier remark'
      : week === 'now' ? 'This week' : 'Previous',
    width: week === 'now' ? REMARK : REMARK_HISTORY })

const MS = 'Material Submission', SS = 'Sample Submission', PROC = 'Procurement', QTY = 'Quantity', PCT = 'Percentage'
const PM = 'PM Notes'
/** The workbook's columns, left to right. The first three stay frozen while scrolling sideways. */
const COLUMNS: Column[] = [
  col('no', 'No', 84, undefined, { source: true }),
  col('code', 'Code', 120, undefined, { source: true }),
  col('description', 'Description', 240, undefined, { long: true, source: true }),
  col('pic', 'Person In Charge', 120, undefined, { source: true, view: 'details' }),
  col('bp02', 'BP02 Mat Approval', 104, undefined, { source: true, view: 'details' }),
  col('location', 'Location', 140, undefined, { source: true, view: 'details' }),
  { type: 'pictures', key: 'image', set: 'image', label: 'Image', width: 84, view: 'details' },
  { type: 'pictures', key: 'sample', set: 'sample', label: 'Approved Sample', width: 84, view: 'details' },
  col('spec', 'Specification', 220, undefined, { long: true, source: true, view: 'details' }),
  col('brand', 'Brand', 120, undefined, { source: true, view: 'details' }),
  col('source', 'Source Location', 120, undefined, { source: true, view: 'details' }),
  col('msPlan', 'Plan Submit', DATE, MS, { edit: 'date', view: 'submission' }),
  col('msActual', 'Actual Submit', DATE, MS, { edit: 'date', view: 'submission' }),
  col('msApproved', 'Approved Date', DATE, MS, { edit: 'date', view: 'submission' }),
  col('msStatus', 'Status', 168, MS, { edit: 'status', view: 'submission' }),
  col('ssPlan', 'Plan Submit', DATE, SS, { edit: 'date', view: 'submission' }),
  col('ssActual', 'Actual Submit', DATE, SS, { edit: 'date', view: 'submission' }),
  col('ssApproved', 'Approved Date', DATE, SS, { edit: 'date', view: 'submission' }),
  col('poPlan', 'Plan Place Order', DATE, PROC, { edit: 'date', view: 'procurement' }),
  col('poActual', 'Actual Place Order', DATE, PROC, { edit: 'date', view: 'procurement' }),
  col('arrPlan', 'Plan Arrived', DATE, PROC, { edit: 'date', view: 'procurement' }),
  col('arrActual', 'Actual Arrived', DATE, PROC, { edit: 'date', view: 'procurement' }),
  remark('purchase', 'before', PROC), remark('purchase', 'last', PROC), remark('purchase', 'now', PROC),
  col('unit', 'Unit', 72, QTY, { edit: 'text', view: 'procurement' }),
  cell('total', 'Total by BOQ', QTY, 'procurement'),
  cell('po', 'PO by Purchase', QTY, 'procurement'),
  cell('shd', 'Approved SHD', QTY, 'procurement'),
  cell('onsite', 'On site', QTY, 'procurement'),
  cell('remaining', 'Remaining', QTY, 'procurement'),
  remark('pm', 'last', PM), remark('pm', 'now', PM),
  cell('placed', 'Placed Order', PCT, 'remarks'),
  cell('production', 'Production In Progress', PCT, 'remarks'),
  cell('waiting', 'Waiting For Shipment', PCT, 'remarks'),
  cell('shipping', 'Shipping On The Way', PCT, 'remarks'),
  cell('arrived', 'Arrived WH & Site', PCT, 'remarks'),
  col('lastUpdated', 'Last Updated', DATE, undefined, { view: 'remarks' }),
]
const FROZEN = 3
const WORK_GROUPS = new Set([PM])
const ROW_HEIGHT = 36
const VIRTUAL_THRESHOLD = 40
const PCT_SET: ReadonlySet<string> = new Set(PCT_CELLS)
const pctTone = (key: CellKey, val: number | string | null | undefined) => {
  if (!PCT_SET.has(key) || typeof val !== 'number') return {}
  return {
    'data-done': val >= 0.99995 ? 'true' : undefined,
  }
}

const isEditableCol = (c: Column) => (c.type === 'col' && !!c.edit) || c.type === 'cell' || (c.type === 'remark' && c.week === 'now')

interface ViewConfig {
  columns: readonly Column[]
  groups: readonly { group?: string; columns: Column[] }[]
  width: number
  hasPct: boolean
  colSpanMiddle: number
  colSpanAfter: number
  editableKeys: readonly string[]
  colSet: ReadonlySet<string>
}

function buildViewConfig(view: ColumnView, omit?: ReadonlySet<string>): ViewConfig {
  const columns = (view === 'all' ? COLUMNS : COLUMNS.filter((c) => !c.view || c.view === view))
    .filter((c) => !omit?.has(c.key))
  const groups = columns.reduce<{ group?: string; columns: Column[] }[]>((runs, c) => {
    const last = runs.at(-1)
    if (c.group && last?.group === c.group) last.columns.push(c)
    else runs.push({ group: c.group, columns: [c] })
    return runs
  }, [])
  const width = columns.reduce((sum, c) => sum + c.width, 0)
  const pctStart = columns.findIndex((c) => c.type === 'cell' && c.group === PCT)
  const hasPct = pctStart !== -1
  const colSpanMiddle = hasPct ? pctStart - FROZEN : columns.length - FROZEN
  const colSpanAfter = hasPct ? columns.length - pctStart - PCT_CELLS.length : 0
  return {
    columns,
    groups,
    width,
    hasPct,
    colSpanMiddle,
    colSpanAfter,
    editableKeys: columns.filter(isEditableCol).map((c) => c.key),
    colSet: new Set(columns.map((c) => c.key)),
  }
}

/** A section's name: its title columns, else the person-in-charge column (BP02 also fills that one beside the title). */
const sectionName = (item: MatItem) => (['bp02', 'code', 'description'] as const).map((k) => formatCol(item.data.cols[k])).filter(Boolean).join(' ')
  || formatCol(item.data.cols.pic)
const sectionLabel = (item: MatItem) => [formatCol(item.data.cols.no), sectionName(item)].filter(Boolean).join(' ') || 'Section'

/** The label split as the pill shows it: a plain number, then the name. A section with nothing but a number keeps it in the pill. */
const sectionParts = (item: MatItem) => {
  const name = sectionName(item)
  return name ? { no: formatCol(item.data.cols.no), name } : { no: '', name: sectionLabel(item) }
}

/** The last pos a section covers: `data.end`, else the row before the next section. */
function sectionEnd(rows: MatItem[], section: MatItem, fromIndex = 0) {
  if (section.data.end !== undefined) return section.data.end
  for (let i = fromIndex + 1; i < rows.length; i++) {
    const r = rows[i]!
    if (r.kind === 'section' && r.pos > section.pos) return r.pos - 1
  }
  return Infinity
}

function upperBound(arr: number[], target: number): number {
  let lo = 0, hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (arr[mid]! <= target) lo = mid + 1
    else hi = mid
  }
  return lo
}

const hasPosInRange = (sortedPos: number[], startExclusive: number, endInclusive: number) =>
  upperBound(sortedPos, endInclusive) > upperBound(sortedPos, startExclusive)

type Averages = Record<string, number | null>

function MatImg({ srcRef, alt }: { srcRef: string; alt: string }) {
  const src = useMatImageSrc(srcRef)
  const [failed, setFailed] = useState<string | null>(null)
  if (src && failed === src) return <span className="mat-img-missing" title="Photo could not be loaded"><ImageOff size={14} aria-hidden="true"/></span>
  if (!src) return <span className="mat-img-loading" aria-hidden="true"/>
  return <img loading="lazy" decoding="async" width={30} height={30} src={src} alt={alt} onError={() => setFailed(src)}/>
}

/** Thumbnails a picture cell shows before folding the rest into a "+N" tile. */
const MAX_THUMBS = 2

export function MatPictureDialog({
  picture,
  onClose,
  onEditPhotos,
}: {
  picture: MatPicture | null
  onClose: () => void
  onEditPhotos?: (itemId: string) => void
}) {
  // Keep the last picture mounted while the dialog plays its closing animation.
  const [last, setLast] = useState(picture)
  if (picture && picture !== last) setLast(picture)
  const shown = picture ?? last
  return shown ? <PictureDialogBody picture={shown} open={picture !== null} onClose={onClose} onEditPhotos={onEditPhotos}/> : null
}

/** Full-size picture that fades in once decoded; keyed by src so each new picture starts hidden. */
function FadeInImg({ src, alt }: { src: string; alt: string }) {
  const [loaded, setLoaded] = useState(false)
  return <img decoding="async" src={src} alt={alt} data-loaded={loaded} onLoad={() => setLoaded(true)} onError={() => setLoaded(true)}/>
}

function PictureDialogBody({
  picture,
  open,
  onClose,
  onEditPhotos,
}: {
  picture: MatPicture
  open: boolean
  onClose: () => void
  onEditPhotos?: (itemId: string) => void
}) {
  const src = useMatImageSrc(picture.ref)
  return <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="mat-scrim mat-picture-scrim"/>
      <Dialog.Content className="mat-picture" aria-describedby={undefined}>
        <div className="mat-picture-head">
          <Dialog.Title className="mat-picture-title">{picture.alt}</Dialog.Title>
          {picture.itemId && onEditPhotos &&
            <button type="button" className="btn-secondary mat-picture-edit" onClick={() => onEditPhotos(picture.itemId!)}>
              <Pencil size={12} aria-hidden="true"/>Edit photos
            </button>}
        </div>
        {src ? <FadeInImg key={src} src={src} alt={picture.alt}/> : <p className="small muted">Loading image…</p>}
        <Dialog.Close className="mat-picture-close" aria-label="Close picture"><X size={16} aria-hidden="true"/></Dialog.Close>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

function cellChangeMeta(
  item: MatItem,
  colKey: string,
  week: string,
  itemLog?: readonly MatLog[],
  people?: Record<string, string>,
): { who?: string; when?: string } {
  if (itemLog) {
    const weekStartMs = Date.parse(`${week}T00:00:00+07:00`)
    for (const entry of itemLog) {
      if (Number.isFinite(weekStartMs) && !(Date.parse(entry.at) >= weekStartMs)) continue
      const hit = entry.kind === 'remark'
        ? `${String(entry.detail.team ?? '')}-now` === colKey
        : colKey in entry.detail
      if (hit) {
        return {
          who: entry.by && people?.[entry.by] ? people[entry.by] : undefined,
          when: formatChangedWhen(entry.at),
        }
      }
    }
  }
  if (item.changedWeek === week) {
    return {
      who: item.updatedBy && people?.[item.updatedBy] ? people[item.updatedBy] : undefined,
      when: formatChangedWhen(item.updatedAt),
    }
  }
  return {}
}

interface RedoEntry {
  value: Scalar
  afterUndo: Scalar
  settled: boolean
  wasChangedWeek: boolean
}

const EMPTY_ITEM_REDO = new Map<string, Map<string, Scalar>>()

function groupByItemCell<T>(flat: ReadonlyMap<string, T>): Map<string, Map<string, T>> {
  const byItem = new Map<string, Map<string, T>>()
  for (const [k, val] of flat) {
    const sep = k.indexOf('\0')
    const itemId = k.slice(0, sep)
    const colKey = k.slice(sep + 1)
    let map = byItem.get(itemId)
    if (!map) { map = new Map(); byItem.set(itemId, map) }
    map.set(colKey, val)
  }
  return byItem
}

interface ItemRowProps {
  item: MatItem
  week: string
  columns: readonly Column[]
  remarks: Record<string, string>
  /** Column keys of this item changed this week: those cells get the top-left blue dot. */
  changedCols?: ReadonlySet<string>
  itemLog?: readonly MatLog[]
  people?: Record<string, string>
  activeCol: string | null
  /** A key typed on the idle cell that opened the active editor. */
  activeSeed?: string
  rowFailures?: ReadonlyMap<string, CellFailure>
  rowRedo?: ReadonlyMap<string, Scalar>
  dataIndex?: number
  measureRef?: (el: HTMLTableRowElement | null) => void
  onCell: OnCell
  onRemark: OnRemark
  onPicture: (picture: MatPicture) => void
  onOpenSource?: (id: string) => void
  onActivate: (itemId: string, colKey: string) => void
  onCloseCell: (itemId: string, colKey: string, move?: CellMove) => void
  onFailCell: (itemId: string, colKey: string, failure: CellFailure) => void
  onClearFailCell: (itemId: string, colKey: string) => void
  onRecordRedo: (itemId: string, colKey: string, value: Scalar) => void
  onClearRedo: (itemId: string, colKey: string) => void
  onTabCell: (itemId: string, colKey: string, shift: boolean) => void
}

const ItemRow = memo(function ItemRow({
  item,
  week,
  columns,
  remarks,
  changedCols,
  itemLog,
  people,
  activeCol,
  activeSeed,
  rowFailures,
  rowRedo,
  dataIndex,
  measureRef,
  onCell,
  onRemark,
  onPicture,
  onOpenSource,
  onActivate,
  onCloseCell,
  onFailCell,
  onClearFailCell,
  onRecordRedo,
  onClearRedo,
  onTabCell,
}: ItemRowProps) {
  const values = sheetValues(item)
  const code = codeOf(item)
  const { cols, cells, notes } = item.data
  return <tr ref={measureRef} data-index={dataIndex} data-item={item.id} data-mark={effectiveMark(item)}>
    {columns.map((c, index) => {
      const frozen = index < FROZEN ? `mat-f mat-f${index + 1}` : undefined
      const failure = rowFailures?.get(c.key)
      const isActive = activeCol === c.key
      const changed = changedCols?.has(c.key) ? 'true' : undefined
      const changeMeta = changed ? cellChangeMeta(item, c.key, week, itemLog, people) : undefined
      const changedDot = changed ? <ChangedDot previous={previousCellValue(item, c.key)} who={changeMeta?.who} when={changeMeta?.when}/> : null
      const seed = isActive ? activeSeed : undefined

      if (c.type === 'col') {
        const raw = effectiveCol(item, c.col)
        const text = formatCol(raw)
        const title = notes?.[c.col] ?? ((c.long || c.col === 'no') && text ? text : undefined)
        if (c.col === 'code') {
          const mark = item.data.mark
          return <th key={c.key} scope="row" className={frozen} title={notes?.code ?? (text || undefined)} data-changed={changed}>
            {onOpenSource
              ? <button type="button" className="mat-source-btn"
                  aria-label={text ? `${text} — Edit material source` : `Edit material source for ${code}`}
                  onClick={() => onOpenSource(item.id)}>
                  <span className="mat-source-main">
                    {mark && <span className="mat-mark-dot" data-mark={mark} title={MARK_LABELS[mark]} aria-hidden="true"/>}
                    {text ? <span className="mat-source-code">{text}</span> : <span className="mat-source-code" data-empty="true">Add code</span>}
                  </span>
                  <Pencil size={12} className="mat-source-icon" aria-hidden="true"/>
                </button>
              : text}
            {changedDot}
          </th>
        }
        if (c.edit) {
          const label = `${code} ${c.group ? `${c.group} ` : ''}${c.label}`
          const editCol = c.col as EditableColKey
          const sourceRaw = cols[c.col] ?? null
          const callbacks = {
            initialDraft: failure?.draft,
            seed,
            onClose: (move?: CellMove) => onCloseCell(item.id, c.key, move),
            onFail: (f: CellFailure) => onFailCell(item.id, c.key, f),
            onClearFail: () => onClearFailCell(item.id, c.key),
            onTab: (shift: boolean) => onTabCell(item.id, c.key, shift),
          }
          if (isActive) {
            return <td key={c.key} className="mat-edit" data-active="true">
              {c.edit === 'date'
                ? <DateTextCell id={item.id} col={editCol} label={label} raw={raw} sourceRaw={sourceRaw} onCell={onCell} {...callbacks}/>
                : c.edit === 'status'
                  ? <StatusCell id={item.id} label={label} raw={raw} sourceRaw={sourceRaw} onCell={onCell} {...callbacks}/>
                  : <TextCell id={item.id} col={editCol} label={label} raw={raw} sourceRaw={sourceRaw} long={c.edit === 'longtext'} onCell={onCell} {...callbacks}/>}
            </td>
          }
          const shown = failure ? failure.draft : text
          const display = c.edit === 'status' ? shown.replace(/\s+/g, ' ').trim() : shown
          const btnClass = c.edit === 'status'
            ? 'mat-cell-btn mat-cell-status'
            : c.edit === 'longtext'
              ? 'mat-cell-btn mat-cell-remark'
              : 'mat-cell-btn mat-cell-text'
          return <td key={c.key} className="mat-edit" data-changed={changed}>
            <button type="button" className={btnClass} aria-label={label} data-cell={c.key}
              title={failure?.message ?? (display || undefined)}
              data-invalid={failure ? 'true' : undefined}
              onClick={() => onActivate(item.id, c.key)}>
              {c.edit === 'longtext'
                ? <span className="mat-clamp">{display}</span>
                : <span className="mat-cell-ellipsis">{display}</span>}
            </button>
            {failure && <button type="button" className="mat-retry" aria-label={`Retry ${label}`} title={failure.message} onClick={failure.retry}>Retry</button>}
            {changedDot}
          </td>
        }
        return <td key={c.key} className={frozen} data-changed={changed}
          onDoubleClick={c.source && onOpenSource ? () => onOpenSource(item.id) : undefined}>
          <div className="mat-clamp" title={title}>{text}</div>
          {changedDot}
        </td>
      }

      if (c.type === 'pictures') {
        const list = effectiveImages(item, c.set)
        // Past two photos the second slot becomes "+N", so a row never grows a photo grid.
        const shown = list.length > MAX_THUMBS ? list.slice(0, MAX_THUMBS - 1) : list
        const more = list.length - shown.length
        return <td key={c.key} className="mat-pic-cell" data-changed={changed}>
          <div className="mat-pictures">
            {shown.map((ref, i) => {
              const alt = `${code} ${c.label} ${i + 1}`
              return <button key={`${ref}-${i}`} type="button" className="mat-thumb"
                onClick={() => onPicture({ ref, alt, itemId: item.id })}>
                <MatImg srcRef={ref} alt={alt}/>
              </button>
            })}
            {more > 0 && <button type="button" className="mat-thumb mat-thumb-more"
              aria-label={`${more} more ${c.label} photos for ${code}`} title={`${list.length} photos`}
              onClick={() => onOpenSource
                ? onOpenSource(item.id)
                : onPicture({ ref: list[shown.length]!, alt: `${code} ${c.label} ${shown.length + 1}`, itemId: item.id })}>
              +{more}
            </button>}
          </div>
          {changedDot}
        </td>
      }

      if (c.type === 'cell') {
        const source = cells[c.cell]
        const label = `${code} ${c.label}`
        const override = isSheetOverride(item, c.cell)
        const calculated = PCT_SET.has(c.cell)
          ? (effectiveMark(item) !== 'omit' || (!!source && 'f' in source))
          : (!!source && 'f' in source)
        if (isActive) {
          return <td key={c.key} className="mat-edit" data-active="true">
            <NumberCell id={item.id} cell={c.cell} label={label} value={values[c.cell]} override={override}
              calculated={calculated} note={notes?.[c.cell]} onCell={onCell}
              redoValue={rowRedo?.get(c.key)}
              onRecordRedo={(v) => onRecordRedo(item.id, c.key, v)}
              onClearRedo={() => onClearRedo(item.id, c.key)}
              initialDraft={failure?.draft} seed={seed}
              onClose={(move) => onCloseCell(item.id, c.key, move)}
              onFail={(f) => onFailCell(item.id, c.key, f)}
              onClearFail={() => onClearFailCell(item.id, c.key)}
              onTab={(shift) => onTabCell(item.id, c.key, shift)}/>
          </td>
        }
        const shown = failure ? failure.draft : formatCell(c.cell, values[c.cell])
        const dataSource = override ? 'override' : calculated ? 'formula' : 'value'
        const tone = failure ? {} : pctTone(c.cell, values[c.cell])
        return <td key={c.key} className="mat-edit" data-changed={changed}>
          <button type="button" className="mat-cell-btn mat-cell-num" data-source={dataSource} data-cell={c.key} {...tone}
            aria-label={label} title={failure?.message ?? notes?.[c.cell]}
            data-invalid={failure ? 'true' : undefined}
            onClick={() => onActivate(item.id, c.key)}>
            {shown}
          </button>
          {failure && <button type="button" className="mat-retry" aria-label={`Retry ${label}`} title={failure.message} onClick={failure.retry}>Retry</button>}
          {changedDot}
        </td>
      }

      const body = remarks[`${c.team}-${c.week}`] ?? ''
      const label = `${code} ${c.group} ${c.label}`
      if (c.week !== 'now') {
        const notedWeek = remarks[`${c.team}-${c.week}-week`]
        const nominal = c.week === 'before' ? addDays(week, -14) : addDays(week, -7)
        const older = !!notedWeek && notedWeek < nominal
        const title = older ? `${weekWithWindow(notedWeek, week)}\n${body}` : body || undefined
        return <td key={c.key} className="mat-last"><div className="mat-clamp" title={title}>
          {older && <span className="mat-wk-tag">{shortDate(notedWeek)} · </span>}{body}
        </div></td>
      }
      if (isActive) {
        return <td key={c.key} className="mat-edit" data-active="true">
          <RemarkCell id={item.id} team={c.team} label={label} body={body} onRemark={onRemark}
            initialDraft={failure?.draft} seed={seed}
            onClose={(move) => onCloseCell(item.id, c.key, move)}
            onFail={(f) => onFailCell(item.id, c.key, f)}
            onClearFail={() => onClearFailCell(item.id, c.key)}/>
        </td>
      }
      const shown = failure ? failure.draft : body
      return <td key={c.key} className="mat-edit" data-changed={changed}>
        <button type="button" className="mat-cell-btn mat-cell-remark" aria-label={label} data-cell={c.key}
          title={failure?.message ?? (shown || undefined)}
          data-invalid={failure ? 'true' : undefined}
          onClick={() => onActivate(item.id, c.key)}>
          <span className="mat-clamp">{shown}</span>
        </button>
        {failure && <button type="button" className="mat-retry" aria-label={`Retry ${label}`} title={failure.message} onClick={failure.retry}>Retry</button>}
        {changedDot}
      </td>
    })}
  </tr>
}, (a, b) => a.item === b.item && a.week === b.week && a.columns === b.columns && a.changedCols === b.changedCols
  && a.itemLog === b.itemLog && a.people === b.people
  && a.activeCol === b.activeCol && a.activeSeed === b.activeSeed
  && a.rowFailures === b.rowFailures && a.rowRedo === b.rowRedo && a.dataIndex === b.dataIndex
  && a.onCell === b.onCell && a.onRemark === b.onRemark && a.onPicture === b.onPicture && a.onOpenSource === b.onOpenSource
  && a.onActivate === b.onActivate && a.onCloseCell === b.onCloseCell && a.onFailCell === b.onFailCell
  && a.onClearFailCell === b.onClearFailCell && a.onRecordRedo === b.onRecordRedo && a.onClearRedo === b.onClearRedo && a.onTabCell === b.onTabCell
  && a.remarks['pm-before'] === b.remarks['pm-before'] && a.remarks['pm-last'] === b.remarks['pm-last'] && a.remarks['pm-now'] === b.remarks['pm-now']
  && a.remarks['pm-last-week'] === b.remarks['pm-last-week']
  && a.remarks['purchase-before'] === b.remarks['purchase-before'] && a.remarks['purchase-last'] === b.remarks['purchase-last']
  && a.remarks['purchase-now'] === b.remarks['purchase-now'] && a.remarks['purchase-before-week'] === b.remarks['purchase-before-week'])

/** One step of the frozen section trail. */
interface Crumb { id: string; label: string; no: string; name: string; level: number; index: number }

interface SummaryRowProps {
  no?: string
  name?: string
  id?: string
  label: string
  values: Averages
  level?: number
  open?: boolean
  hasPct: boolean
  colSpanMiddle: number
  colSpanAfter: number
  dataIndex?: number
  measureRef?: (el: HTMLTableRowElement | null) => void
  onToggle?: (id: string) => void
}

/** A section band (with its collapse button) or the sheet-average row: the label, then the percentage averages. */
const SummaryRow = memo(function SummaryRow({
  id,
  label,
  no,
  name,
  values,
  level = 0,
  open,
  hasPct,
  colSpanMiddle,
  colSpanAfter,
  dataIndex,
  measureRef,
  onToggle,
}: SummaryRowProps) {
  return <tr ref={measureRef} data-index={dataIndex} data-section={id || undefined} className={onToggle ? 'mat-section' : 'mat-total'} data-level={onToggle ? level : undefined} data-depth={onToggle ? Math.min(level, 3) : undefined}>
    <th scope="row" colSpan={FROZEN} className="mat-f mat-f-span">
      <div className="mat-section-label" style={onToggle ? { paddingInlineStart: level * 12 } : undefined}>
        {onToggle && id && <button type="button" className="mat-toggle" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${label}`} onClick={() => onToggle(id)}>
          <ChevronDown size={12} aria-hidden="true"/>
        </button>}
        {no && <span className="mat-lv-no">{no}</span>}{' '}
        <span className={onToggle ? 'mat-clamp mat-lv-pill' : 'mat-clamp'} title={label}>{name ?? label}</span>
      </div>
    </th>
    {colSpanMiddle > 0 && <td colSpan={colSpanMiddle} aria-hidden="true"/>}
    {hasPct && PCT_CELLS.map((c) => <td key={c} className="mat-avg" {...pctTone(c, values[c])}>{formatCell(c, values[c] ?? null)}</td>)}
    {colSpanAfter > 0 && <td colSpan={colSpanAfter} aria-hidden="true"/>}
  </tr>
}, (a, b) => a.id === b.id && a.label === b.label && a.no === b.no && a.name === b.name && a.level === b.level && a.open === b.open
  && a.hasPct === b.hasPct && a.colSpanMiddle === b.colSpanMiddle && a.colSpanAfter === b.colSpanAfter
  && a.dataIndex === b.dataIndex && a.onToggle === b.onToggle
  && (!a.hasPct || PCT_CELLS.every((c) => a.values[c] === b.values[c])))

export interface MatTableProps {
  /** Every row of one sheet, in order: sections and items. */
  items: MatItem[]
  week: string
  remarks: Record<string, string>
  log?: MatLog[]
  people?: Record<string, string>
  view?: ColumnView
  /** Column keys this sheet leaves out (MEP keeps no Person In Charge). */
  omit?: ReadonlySet<string>
  /** Columns changed since Sunday, by item id: each of those cells gets a blue dot. */
  changed?: ReadonlyMap<string, ReadonlySet<string>>
  onCell: OnCell
  onRemark: OnRemark
  /** Items to keep while a search or filter is on; a section stays while any of its items is kept. */
  match?: ((item: MatItem) => boolean) | null
  /** Pre-filtered matching item ids (avoids re-running `match` inside MatTable when parent already filtered). */
  matchedIds?: ReadonlySet<string> | null
  caption: string
  collapsed?: ReadonlySet<string>
  onToggle?: (id: string) => void
  onOpenSource?: (id: string) => void
  onPicture?: (picture: MatPicture) => void
}

export const MatTable = memo(function MatTable({
  items,
  week,
  remarks,
  log,
  people,
  view = 'all',
  omit,
  changed,
  onCell,
  onRemark,
  match = null,
  matchedIds = null,
  caption,
  collapsed: controlledCollapsed,
  onToggle: controlledToggle,
  onOpenSource,
  onPicture: controlledPicture,
}: MatTableProps) {
  const [localCollapsed, setLocalCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const [localPicture, setLocalPicture] = useState<MatPicture | null>(null)
  const [activeCell, setActiveCell] = useState<{ itemId: string; colKey: string; seed?: string } | null>(null)
  const [failures, setFailures] = useState<ReadonlyMap<string, CellFailure>>(() => new Map())
  const [redoByCell, setRedoByCell] = useState<ReadonlyMap<string, RedoEntry>>(() => new Map())
  const itemsRef = useRef(items)
  itemsRef.current = items
  const prevWeekRef = useRef(week)
  const scrollRef = useRef<HTMLDivElement>(null)
  // The idle cell to focus once the editor that closed has unmounted.
  const focusNext = useRef<{ itemId: string; colKey: string } | null>(null)

  const collapsed = controlledCollapsed ?? localCollapsed
  const localToggle = useCallback((id: string) => setLocalCollapsed((old) => {
    const next = new Set(old)
    if (!next.delete(id)) next.add(id)
    return next
  }), [])
  const toggle = controlledToggle ?? localToggle
  const openPicture = controlledPicture ?? setLocalPicture
  const viewConfig = useMemo(() => buildViewConfig(view, omit), [view, omit])
  // One index per remarks object: itemId -> team -> non-empty notes newest first. Carried columns use this instead of scanning.
  const notesByItem = useMemo(() => {
    const out = new Map<string, Partial<Record<Team, { week: string; body: string }[]>>>()
    for (const [key, body] of Object.entries(remarks)) {
      if (!body.trim()) continue
      const first = key.indexOf(':'), lastColon = key.lastIndexOf(':')
      if (first <= 0 || lastColon <= first) continue
      const team = key.slice(first + 1, lastColon)
      if (team !== 'pm' && team !== 'purchase') continue
      const id = key.slice(0, first), wk = key.slice(lastColon + 1)
      let entry = out.get(id)
      if (!entry) { entry = {}; out.set(id, entry) }
      let list = entry[team]
      if (!list) { list = []; entry[team] = list }
      list.push({ week: wk, body })
    }
    for (const entry of out.values()) {
      for (const team of ['pm', 'purchase'] as const) entry[team]?.sort((a, b) => b.week.localeCompare(a.week))
    }
    return out
  }, [remarks])
  const carriedNote = (id: string, team: Team, beforeWeek: string) =>
    notesByItem.get(id)?.[team]?.find((n) => n.week < beforeWeek)

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollLeft = 0
    setActiveCell((cur) => (cur && !viewConfig.colSet.has(cur.colKey) ? null : cur))
  }, [view, viewConfig])

  const onActivate = useCallback((itemId: string, colKey: string) => {
    setActiveCell({ itemId, colKey })
  }, [])
  const onFailCell = useCallback((itemId: string, colKey: string, failure: CellFailure) => {
    const key = `${itemId}\0${colKey}`
    setFailures((old) => {
      const next = new Map(old)
      next.set(key, failure)
      return next
    })
  }, [])
  const onClearFailCell = useCallback((itemId: string, colKey: string) => {
    const key = `${itemId}\0${colKey}`
    setFailures((old) => {
      if (!old.has(key)) return old
      const next = new Map(old)
      next.delete(key)
      return next
    })
  }, [])
  const onRecordRedo = useCallback((itemId: string, colKey: string, value: Scalar) => {
    const item = itemsRef.current.find((i) => i.id === itemId)
    if (!item) return
    const cellKey = colKey as CellKey
    const nextEdits = { ...item.edits }
    delete nextEdits[cellKey]
    const afterUndo = sheetValues({ ...item, edits: nextEdits })[cellKey]
    const settled = !isSheetOverride(item, cellKey) && sheetValues(item)[cellKey] === afterUndo
    const key = `${itemId}\0${colKey}`
    setRedoByCell((old) => {
      const next = new Map(old)
      next.set(key, { value, afterUndo, settled, wasChangedWeek: settled && item.changedWeek === week })
      return next
    })
  }, [week])
  const onClearRedo = useCallback((itemId: string, colKey: string) => {
    const key = `${itemId}\0${colKey}`
    setRedoByCell((old) => {
      if (!old.has(key)) return old
      const next = new Map(old)
      next.delete(key)
      return next
    })
  }, [])
  useEffect(() => {
    if (prevWeekRef.current !== week) {
      prevWeekRef.current = week
      setRedoByCell((old) => (old.size === 0 ? old : new Map()))
      return
    }
    setRedoByCell((old) => {
      if (old.size === 0) return old
      const byId = new Map(items.map((i) => [i.id, i]))
      let anyChanged = false
      const next = new Map(old)
      for (const [key, entry] of old) {
        const sep = key.indexOf('\0')
        const itemId = key.slice(0, sep)
        const colKey = key.slice(sep + 1) as CellKey
        const item = byId.get(itemId)
        if (!item) { next.delete(key); anyChanged = true; continue }
        const overridden = isSheetOverride(item, colKey)
        const current = sheetValues(item)[colKey]
        const isChangedWeek = item.changedWeek === week
        if (!entry.settled) {
          if (!overridden && current === entry.afterUndo) {
            next.set(key, { ...entry, settled: true, wasChangedWeek: isChangedWeek })
            anyChanged = true
          }
        } else if (overridden || current !== entry.afterUndo || (entry.wasChangedWeek && !isChangedWeek)) {
          next.delete(key)
          anyChanged = true
        }
      }
      return anyChanged ? next : old
    })
  }, [items, week])
  const onTabCell = useCallback((itemId: string, colKey: string, shift: boolean) => {
    const idx = viewConfig.editableKeys.indexOf(colKey)
    const nextKey = idx >= 0 ? viewConfig.editableKeys[idx + (shift ? -1 : 1)] : undefined
    if (!nextKey) focusNext.current = { itemId, colKey }
    setActiveCell(nextKey ? { itemId, colKey: nextKey } : null)
  }, [viewConfig.editableKeys])

  const failuresByItem = useMemo(() => groupByItemCell(failures), [failures])
  const redoByItem = useMemo(() => {
    if (redoByCell.size === 0) return EMPTY_ITEM_REDO
    const byId = new Map(items.map((i) => [i.id, i]))
    const byItem = new Map<string, Map<string, Scalar>>()
    for (const [k, entry] of redoByCell) {
      const sep = k.indexOf('\0')
      const itemId = k.slice(0, sep)
      const colKey = k.slice(sep + 1) as CellKey
      const item = byId.get(itemId)
      if (!item) continue
      if (entry.settled && (isSheetOverride(item, colKey) || sheetValues(item)[colKey] !== entry.afterUndo || (entry.wasChangedWeek && item.changedWeek !== week))) {
        continue
      }
      let map = byItem.get(itemId)
      if (!map) { map = new Map(); byItem.set(itemId, map) }
      map.set(colKey, entry.value)
    }
    return byItem
  }, [redoByCell, items, week])
  const logByItem = useMemo(() => {
    if (!log?.length || !changed?.size) return null
    const weekStartMs = Date.parse(`${week}T00:00:00+07:00`)
    const byItem = new Map<string, MatLog[]>()
    for (const entry of log) {
      if (!changed.has(entry.itemId)) continue
      if (Number.isFinite(weekStartMs) && !(Date.parse(entry.at) >= weekStartMs)) continue
      let list = byItem.get(entry.itemId)
      if (!list) { list = []; byItem.set(entry.itemId, list) }
      list.push(entry)
    }
    return byItem
  }, [log, changed, week])

  const sums = useMemo(() => computeSheetAverages(items, sheetValues), [items])

  // Crosshair, as in Project Progress: hovering a material cell washes its whole column and its header, the row hover marks
  // the row, and the cell under the pointer gets both. Mutate CSSStyleSheet rules directly with solid fills (avoiding
  // `<style>.textContent` reparsing and linear-gradient repaints) so virtualised rows pick it up with zero React re-renders.
  const hotStyle = useRef<HTMLStyleElement>(null), tableRef = useRef<HTMLTableElement>(null), hot = useRef(-1)
  useEffect(() => {
    const el = scrollRef.current
    const mark = (index: number) => {
      if (index === hot.current) return
      hot.current = index
      const key = index >= 0 ? viewConfig.columns[index]?.key : undefined
      if (tableRef.current) {
        if (key === undefined) delete tableRef.current.dataset.hotCol
        else tableRef.current.dataset.hotCol = key
      }
      const sheet = hotStyle.current?.sheet
      if (!sheet) return
      while (sheet.cssRules.length > 0) sheet.deleteRule(0)
      if (key === undefined) return
      try {
        sheet.insertRule(`.mat-table tbody tr[data-item] > :nth-child(${index + 1}) { background-color: var(--mat-col-fill); }`, 0)
        sheet.insertRule(`.mat-table tbody tr[data-item]:hover > :nth-child(${index + 1}) { background-color: var(--mat-cross-fill); }`, 1)
        sheet.insertRule(`.mat-table thead th[data-col="${CSS.escape(key)}"][data-col] { background-color: var(--mat-head-hot); }`, 2)
      } catch {
        // Ignore CSSOM insertRule failures in stripped headless environments.
      }
    }
    hot.current = -2
    mark(-1)
    if (!el) return
    const over = (event: MouseEvent) => {
      const cell = (event.target as HTMLElement).closest<HTMLTableCellElement>('td, th')
      mark(cell?.parentElement?.hasAttribute('data-item') ? cell.cellIndex : -1)
    }
    const leave = () => mark(-1)
    el.addEventListener('mouseover', over)
    el.addEventListener('mouseleave', leave)
    return () => { el.removeEventListener('mouseover', over); el.removeEventListener('mouseleave', leave) }
  }, [viewConfig])

  const rows = useMemo(() => {
    let matchedPos: number[] | null = null
    let keptIds: ReadonlySet<string> | null = matchedIds
    if (keptIds || match) {
      matchedPos = []
      const localIds = keptIds ? null : new Set<string>()
      for (const r of items) {
        if (r.kind !== 'item') continue
        if (keptIds ? keptIds.has(r.id) : match!(r)) {
          matchedPos.push(r.pos)
          localIds?.add(r.id)
        }
      }
      if (localIds) keptIds = localIds
      for (let i = 1; i < matchedPos.length; i++) {
        if (matchedPos[i]! < matchedPos[i - 1]!) { matchedPos.sort((a, b) => a - b); break }
      }
    }
    const shown: MatItem[] = []
    let hiddenTo = -Infinity
    for (let i = 0; i < items.length; i++) {
      const row = items[i]!
      if (row.pos <= hiddenTo) continue
      if (row.kind === 'item') {
        if (keptIds && !keptIds.has(row.id)) continue
      } else if (row.kind === 'section' && matchedPos) {
        const end = sectionEnd(items, row, i)
        if (!hasPosInRange(matchedPos, row.pos, end)) continue
      }
      shown.push(row)
      if (row.kind === 'section' && collapsed.has(row.id)) hiddenTo = sectionEnd(items, row, i)
    }
    return shown
  }, [items, match, matchedIds, collapsed])

  const virtual = rows.length > VIRTUAL_THRESHOLD
  // oxlint-disable-next-line react/incompatible-library -- React Compiler is not enabled; this virtualizer is not memoized.
  const virtualizer = useVirtualizer({
    count: virtual ? rows.length : 0,
    getScrollElement: () => scrollRef.current,
    getItemKey: (index) => rows[index]!.id,
    estimateSize: () => ROW_HEIGHT,
    measureElement: (el) => el.getBoundingClientRect().height || ROW_HEIGHT,
    overscan: 6,
    initialRect: { width: 1200, height: 800 },
    useFlushSync: false,
  })
  const virtualItems = virtual ? virtualizer.getVirtualItems() : null
  const padTop = virtualItems && virtualItems.length > 0 ? virtualItems[0]!.start : 0
  const padBottom = virtualItems && virtualItems.length > 0 ? Math.max(0, virtualizer.getTotalSize() - virtualItems.at(-1)!.end) : 0
  const visibleRows = virtualItems ? virtualItems.map((v) => ({ row: rows[v.index]!, index: v.index })) : rows.map((row, index) => ({ row, index }))
  const measureRef = virtual ? virtualizer.measureElement : undefined

  // Spreadsheet keys. Enter in an editor saves and moves down a row, Shift+Enter up, Escape stays;
  // on an idle cell the arrows move between editable cells and typing starts editing it.
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const virtualRef = useRef({ virtual, virtualizer })
  virtualRef.current = { virtual, virtualizer }
  const focusCell = useCallback((itemId: string, colKey: string) => {
    const find = () => scrollRef.current?.querySelector<HTMLElement>(
      `tr[data-item="${CSS.escape(itemId)}"] [data-cell="${CSS.escape(colKey)}"]`)
    const el = find()
    if (el) { el.focus(); return }
    const { virtual: isVirtual, virtualizer: v } = virtualRef.current
    const index = rowsRef.current.findIndex((r) => r.id === itemId)
    if (!isVirtual || index < 0) return
    v.scrollToIndex(index, { align: 'auto' })
    requestAnimationFrame(() => requestAnimationFrame(() => find()?.focus()))
  }, [])
  const neighbour = useCallback((itemId: string, step: 1 | -1) => {
    const list = rowsRef.current
    for (let i = list.findIndex((r) => r.id === itemId) + step; i >= 0 && i < list.length; i += step) {
      if (list[i]!.kind === 'item') return list[i]!.id
    }
    return null
  }, [])
  const onCloseCell = useCallback((itemId: string, colKey: string, move?: CellMove) => {
    if (move) {
      const target = move === 'stay' ? itemId : neighbour(itemId, move === 'down' ? 1 : -1) ?? itemId
      focusNext.current = { itemId: target, colKey }
    }
    setActiveCell((cur) => (cur && cur.itemId === itemId && cur.colKey === colKey ? null : cur))
  }, [neighbour])
  useEffect(() => {
    const next = focusNext.current
    if (activeCell || !next) return
    focusNext.current = null
    focusCell(next.itemId, next.colKey)
  }, [activeCell, focusCell])

  const onGridKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement
    const colKey = target.dataset.cell
    const itemId = colKey ? target.closest<HTMLElement>('tr[data-item]')?.dataset.item : undefined
    if (!colKey || !itemId || e.altKey || e.ctrlKey || e.metaKey) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const next = neighbour(itemId, e.key === 'ArrowDown' ? 1 : -1)
      e.preventDefault()
      if (next) focusCell(next, colKey)
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const keys = viewConfig.editableKeys
      const next = keys[keys.indexOf(colKey) + (e.key === 'ArrowRight' ? 1 : -1)]
      e.preventDefault()
      if (next) focusCell(itemId, next)
    } else if (e.key === 'F2') {
      e.preventDefault()
      setActiveCell({ itemId, colKey })
    } else if (e.key.length === 1 && e.key !== ' ' && !failures.has(`${itemId}\0${colKey}`)) {
      e.preventDefault()
      setActiveCell({ itemId, colKey, seed: e.key })
    }
  }
  // A native listener: the scroll box is not itself a control, only a place keys from its cells pass through.
  const gridKeys = useRef(onGridKeyDown)
  gridKeys.current = onGridKeyDown
  // Layout effect: attached in the commit that renders the cells, so a key pressed as soon as the
  // table appears is not lost before a passive effect would have run.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onKey = (e: KeyboardEvent) => gridKeys.current(e)
    el.addEventListener('keydown', onKey)
    return () => el.removeEventListener('keydown', onKey)
  }, [])

  const last = addDays(week, -7)
  const remarkOf = (id: string, team: Team, wk: string) => remarks[remarkKey(id, team, wk)] ?? ''

  const headRef = useRef<HTMLTableSectionElement>(null)
  const tbodyRef = useRef<HTMLTableSectionElement>(null)
  const [headHeight, setHeadHeight] = useState(58)
  useLayoutEffect(() => {
    const el = headRef.current
    if (!el) return
    const update = () => {
      const h = el.offsetHeight
      if (h > 0) setHeadHeight((old) => old === h ? old : h)
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [viewConfig])

  const ancestorsOf = useMemo(() => {
    const out: Crumb[][] = []
    const stack: Crumb[] = []
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]!
      if (r.kind === 'section') {
        const level = r.data.level ?? 0
        while (stack.length && stack.at(-1)!.level >= level) stack.pop()
        out.push([...stack])
        stack.push({ id: r.id, label: sectionLabel(r), ...sectionParts(r), level, index: i })
      } else {
        out.push([...stack])
      }
    }
    return out
  }, [rows])

  const [frozenTrail, setFrozenTrail] = useState<Crumb[]>([])
  const frozenKeyRef = useRef('')
  const lastScrollTopRef = useRef(-1)
  const syncFrozen = useCallback((force = false) => {
    const el = scrollRef.current
    if (!el || rows.length === 0) {
      lastScrollTopRef.current = -1
      if (frozenKeyRef.current) { frozenKeyRef.current = ''; setFrozenTrail([]) }
      return
    }
    const scrollTop = virtual ? (virtualizer.scrollOffset ?? el.scrollTop) : el.scrollTop
    if (!force && scrollTop === lastScrollTopRef.current) return
    lastScrollTopRef.current = scrollTop
    if (scrollTop <= 2) {
      if (frozenKeyRef.current) { frozenKeyRef.current = ''; setFrozenTrail([]) }
      return
    }
    const CTX_H = 32
    let next: Crumb[] = []
    if (virtual) {
      const targetY = scrollTop + CTX_H
      const v = virtualizer.getVirtualItems().find((it) => it.end > targetY)
      if (v) next = ancestorsOf[v.index] ?? []
    } else {
      const coverBottom = el.getBoundingClientRect().top + headHeight
      const targetY = coverBottom + CTX_H
      const trs = tbodyRef.current?.children
      if (trs) {
        for (let i = 0; i < trs.length && i < rows.length; i++) {
          const tr = trs[i] as HTMLElement
          if (tr.getBoundingClientRect().bottom > targetY) {
            next = ancestorsOf[i] ?? []
            break
          }
        }
      }
    }
    const key = next.map((x) => x.id).join('\0')
    if (key !== frozenKeyRef.current) {
      frozenKeyRef.current = key
      setFrozenTrail(next)
    }
  }, [rows, virtual, virtualizer, ancestorsOf, headHeight])

  useLayoutEffect(() => { syncFrozen(true) }, [syncFrozen])

  const jumpToSection = useCallback((id: string, index: number) => {
    if (virtual) { virtualizer.scrollToIndex(index, { align: 'start' }); return }
    const el = scrollRef.current
    const tr = tbodyRef.current?.querySelector<HTMLElement>(`tr[data-section="${CSS.escape(id)}"]`)
    if (!el || !tr) return
    const top = Math.max(0, el.scrollTop + tr.getBoundingClientRect().top - el.getBoundingClientRect().top - headHeight)
    if (typeof el.scrollTo === 'function') el.scrollTo({ top, behavior: 'smooth' })
    else el.scrollTop = top
  }, [virtual, virtualizer, headHeight])

  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget, scrolled = el.scrollLeft > 0
    if (scrolled !== ('scrolled' in el.dataset)) {
      if (scrolled) el.dataset.scrolled = ''
      else delete el.dataset.scrolled
    }
    syncFrozen()
  }

  return <div className="mat-scroll-wrap">
    <div className="mat-scroll" ref={scrollRef} onScroll={onScroll}>
      <style ref={hotStyle}/>
      <table ref={tableRef} className="mat-table" style={{ width: viewConfig.width }}>
        <caption className="sr-only">{caption}</caption>
        {viewConfig.groups.map((run, i) => <colgroup key={i}>{run.columns.map((c) => <col key={c.key} style={{ width: c.width }}/>)}</colgroup>)}
        <thead ref={headRef}>
          <tr className="mat-head-1">
            {viewConfig.groups.flatMap((run) => run.group
              ? [<th key={run.group} scope="colgroup" colSpan={run.columns.length} data-band={WORK_GROUPS.has(run.group) ? 'work' : 'group'}>{run.group}</th>]
              : run.columns.map((c) => {
                const index = viewConfig.columns.indexOf(c)
                return <th key={c.key} scope="col" rowSpan={2} data-col={c.key} className={index < FROZEN ? `mat-f mat-f${index + 1}` : undefined}>{c.label}</th>
              }))}
          </tr>
          <tr className="mat-head-2">
            {viewConfig.columns.filter((c) => c.group).map((c) => <th key={c.key} scope="col" data-col={c.key} data-band={WORK_GROUPS.has(c.group!) ? 'work' : 'group'}
              className={c.type === 'cell' ? 'mat-num-head' : undefined}>{c.label}</th>)}
          </tr>
        </thead>
        <tbody ref={tbodyRef}>
          {padTop > 0 && <tr className="mat-spacer" aria-hidden="true"><td aria-hidden="true" colSpan={viewConfig.columns.length} style={{ height: padTop }}/></tr>}
          {visibleRows.map(({ row, index }) => row.kind === 'section'
            ? <SummaryRow key={row.id} id={row.id} label={sectionLabel(row)} {...sectionParts(row)} values={sums.byId.get(row.id)!} level={row.data.level ?? 0}
                open={!collapsed.has(row.id)} onToggle={toggle}
                hasPct={viewConfig.hasPct} colSpanMiddle={viewConfig.colSpanMiddle} colSpanAfter={viewConfig.colSpanAfter}
                dataIndex={virtual ? index : undefined} measureRef={measureRef}/>
            : <ItemRow key={row.id} item={row} week={week} columns={viewConfig.columns}
                activeCol={activeCell?.itemId === row.id ? activeCell.colKey : null}
                activeSeed={activeCell?.itemId === row.id ? activeCell.seed : undefined}
                changedCols={changed?.get(row.id)}
                itemLog={logByItem?.get(row.id)}
                people={people}
                rowFailures={failuresByItem.get(row.id)}
                rowRedo={redoByItem.get(row.id)}
                dataIndex={virtual ? index : undefined} measureRef={measureRef}
                onCell={onCell} onRemark={onRemark} onPicture={openPicture} onOpenSource={onOpenSource}
                onActivate={onActivate} onCloseCell={onCloseCell} onFailCell={onFailCell} onClearFailCell={onClearFailCell}
                onRecordRedo={onRecordRedo} onClearRedo={onClearRedo} onTabCell={onTabCell}
                remarks={{
                  'pm-before': '', 'pm-last': carriedNote(row.id, 'pm', week)?.body ?? '',
                  'pm-last-week': carriedNote(row.id, 'pm', week)?.week ?? '',
                  'pm-now': remarkOf(row.id, 'pm', week),
                  'purchase-before': carriedNote(row.id, 'purchase', last)?.body ?? '',
                  'purchase-before-week': carriedNote(row.id, 'purchase', last)?.week ?? '',
                  'purchase-last': remarkOf(row.id, 'purchase', last),
                  'purchase-now': remarkOf(row.id, 'purchase', week),
                }}/>)}
          {padBottom > 0 && <tr className="mat-spacer" aria-hidden="true"><td aria-hidden="true" colSpan={viewConfig.columns.length} style={{ height: padBottom }}/></tr>}
        </tbody>
      </table>
      {!controlledPicture && <MatPictureDialog picture={localPicture} onClose={() => setLocalPicture(null)} onEditPhotos={onOpenSource ? (id) => { setLocalPicture(null); onOpenSource(id) } : undefined}/>}
    </div>
    {frozenTrail.length > 0 && (
      <div className="mat-sticky-ctx" style={{ top: headHeight }} role="region" aria-label="Current section">
        {frozenTrail.map((s, i) => {
          const isLeaf = i === frozenTrail.length - 1
          return <span key={s.id} className="mat-sticky-item">
            {i > 0 && <ChevronRight size={12} className="mat-sticky-sep" aria-hidden="true"/>}
            <button type="button" className="mat-sticky-seg" data-depth={Math.min(s.level, 3)} data-leaf={isLeaf || undefined}
              title={s.label} onClick={() => jumpToSection(s.id, s.index)}>
              {s.no && <span className="mat-lv-no">{s.no}</span>}{' '}<span className="mat-lv-pill">{s.name}</span>
            </button>
          </span>
        })}
      </div>
    )}
  </div>
})
