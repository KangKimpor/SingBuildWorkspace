import * as Dialog from '@radix-ui/react-dialog'
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import type { DragEndEvent } from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { ChevronDown, ChevronUp, Copy, GripVertical, Plus, RotateCcw, Trash2, X } from '@/components/icons'
import { addDays, weekLabel } from '@/nbc/submissions'
import { usePhone } from '@/shell/usePhone'
import { useWorkspaceUI } from '@/shell/workspace'
import { calcManpower, formatShortDay, previousWeekOf } from './calc'
import {
  applyTsvPaste,
  clampSelection,
  clearSelectionToNa,
  isValidLiveTypingInput,
  normalizeRect,
  parseManpowerCellInput,
  rectCellCount,
  serializeSelectionToTsv,
  stepCell,
  tabStepCell,
} from './siteManpowerGrid'
import type { CellCoord, GridSelection } from './siteManpowerGrid'
import { applyTelegramManpower, parseManpowerMessages } from './telegramManpower'
import { fetchTelegramManpower } from './telegramApi'
import type { ManpowerDays, ManpowerRow, SiteWeek, SiteWeekPatch } from './types'
import '@/nbc/export/export.css'
import './siteTelegram.css'
import './siteManpowerUi.css'

const dayMonthFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
function dayMonthLabel(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`)
  return Number.isFinite(+d) ? dayMonthFmt.format(d) : iso
}

/** Cambodia is UTC+7 all year: the reporting day flips at 00:00 Asia/Phnom_Penh, not at the browser's midnight. */
const phnomPenhDayFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Phnom_Penh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})
function todayInPhnomPenh(): string {
  const parts = phnomPenhDayFmt.formatToParts(new Date())
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

/** 0 = Sunday … 6 = Saturday. ISO dates are read as UTC midnight so the weekday never shifts. */
function weekdayOfIso(iso: string): number {
  const d = new Date(`${iso}T00:00:00Z`)
  return Number.isFinite(+d) ? d.getUTCDay() : -1
}
function isWeekendIso(iso: string): boolean {
  const weekday = weekdayOfIso(iso)
  return weekday === 0 || weekday === 6
}

type DayMeta = {
  iso: string
  label: string
  isToday: boolean
  isWeekend: boolean
}

type EditingCell = {
  row: number
  col: number
  draft: string
  original: number | null
  mode: 'replace' | 'inplace'
}

type TelegramPhase = 'idle' | 'busy' | 'success' | 'error'

type SparkSpec = {
  x: number
  y: number
  rot: number
  delay: number
  color: string
  size: number
  shape: 'star' | 'dot'
}

/** 10 radial sparks bursting outward from the Telegram AI pill on success (~600ms). */
const TELEGRAM_SPARKS: readonly SparkSpec[] = [
  { x: -42, y: -15, rot: -45, delay: 0, color: '#2AABEE', size: 7, shape: 'star' },
  { x: -24, y: -20, rot: 35, delay: 25, color: '#8B5CF6', size: 5, shape: 'dot' },
  { x: -4, y: -21, rot: -20, delay: 10, color: '#22D3EE', size: 7, shape: 'star' },
  { x: 18, y: -20, rot: 50, delay: 40, color: '#2AABEE', size: 5, shape: 'dot' },
  { x: 38, y: -15, rot: 30, delay: 15, color: '#8B5CF6', size: 8, shape: 'star' },
  { x: 46, y: 2, rot: 65, delay: 30, color: '#22D3EE', size: 5, shape: 'dot' },
  { x: 34, y: 18, rot: -35, delay: 50, color: '#2AABEE', size: 7, shape: 'star' },
  { x: 8, y: 22, rot: 25, delay: 20, color: '#8B5CF6', size: 5, shape: 'dot' },
  { x: -22, y: 20, rot: -50, delay: 45, color: '#22D3EE', size: 7, shape: 'star' },
  { x: -46, y: 4, rot: 40, delay: 35, color: '#8B5CF6', size: 5, shape: 'dot' },
]

function TelegramAiIcon({ gradId }: { gradId: string }) {
  return (
    <svg
      className="site-tg-ai-icon"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`${gradId}-plane`} x1="2" y1="2" x2="15" y2="14" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#2AABEE" />
          <stop offset="100%" stopColor="#1289CC" />
        </linearGradient>
        <linearGradient id={`${gradId}-spark`} x1="1" y1="1" x2="6" y2="6" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#8B5CF6" />
          <stop offset="100%" stopColor="#22D3EE" />
        </linearGradient>
      </defs>
      <g className="site-tg-ai-sparkle">
        <path
          d="M3.1 0.8L3.62 2.38L5.2 2.9L3.62 3.42L3.1 5L2.58 3.42L1 2.9L2.58 2.38L3.1 0.8Z"
          fill={`url(#${gradId}-spark)`}
        />
      </g>
      <g className="site-tg-ai-plane">
        <path
          d="M14.42 2.45L2.38 7.12C1.78 7.36 1.81 8.21 2.42 8.41L5.4 9.38L6.57 13.02C6.75 13.57 7.47 13.71 7.85 13.27L9.48 11.4L12.54 13.62C13.06 13.99 13.79 13.71 13.92 13.08L15.68 3.46C15.81 2.78 15.11 2.18 14.42 2.45Z"
          fill={`url(#${gradId}-plane)`}
        />
        <path
          d="M5.55 9.42L12.35 4.82L7.12 10.42L6.86 12.66"
          stroke="rgba(255,255,255,0.72)"
          strokeWidth="0.95"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
    </svg>
  )
}

function cloneRows(list: readonly ManpowerRow[]): ManpowerRow[] {
  return list.map((r) => ({ ...r, days: [...r.days] as ManpowerDays }))
}

function manpowerRowsEqual(a: readonly ManpowerRow[], b: readonly ManpowerRow[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!
    const y = b[i]!
    if (x === y) continue
    if (x.id !== y.id || x.trade !== y.trade || x.type !== y.type || x.remark !== y.remark) return false
    for (let d = 0; d < 7; d++) {
      // Strict comparison: `null` (N/A) and `0` (reported zero) are different values.
      if (x.days[d] !== y.days[d]) return false
    }
  }
  return true
}

type RowHandlers = {
  updateField: (rowIdx: number, key: 'trade' | 'remark', value: string) => void
  commitRows: () => void
  removeTradeRow: (rowIdx: number) => void
  moveRow: (rowIdx: number, delta: number, dayIdx: number | null) => void
  onCellMouseDown: (e: React.MouseEvent, rowIdx: number, dayIdx: number) => void
  onCellMouseEnter: (rowIdx: number, dayIdx: number) => void
  onCellClick: (e: React.MouseEvent, rowIdx: number, dayIdx: number) => void
  onCellDoubleClick: (rowIdx: number, dayIdx: number) => void
  onCellFocus: (rowIdx: number, dayIdx: number) => void
  onCellBlur: (rowIdx: number, dayIdx: number) => void
  onCellChange: (rowIdx: number, dayIdx: number, raw: string) => void
  onCellKeyDown: (e: React.KeyboardEvent<HTMLInputElement>, rowIdx: number, dayIdx: number) => void
  onCellCopy: (e: React.ClipboardEvent<HTMLInputElement>, rowIdx: number, dayIdx: number) => void
  onCellPaste: (e: React.ClipboardEvent<HTMLInputElement>, rowIdx: number, dayIdx: number) => void
}

const ManpowerTableRow = memo(function ManpowerTableRow({
  row,
  rowIdx,
  rowTotal,
  dayMeta,
  rowSelLeft,
  rowSelRight,
  selEdgeTop,
  selEdgeBottom,
  activeCol,
  tabStopCol,
  editingCol,
  editingDraft,
  isMultiSelect,
  handlersRef,
}: {
  row: ManpowerRow
  rowIdx: number
  rowTotal: number
  dayMeta: readonly DayMeta[]
  rowSelLeft: number
  rowSelRight: number
  selEdgeTop: boolean
  selEdgeBottom: boolean
  activeCol: number
  tabStopCol: number
  editingCol: number
  editingDraft: string
  isMultiSelect: boolean
  handlersRef: React.RefObject<RowHandlers>
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: row.id })
  const allNa = row.days.every((d) => d === null)
  const handleLabel = row.trade || `trade row ${rowIdx + 1}`

  return (
    <tr
      ref={setNodeRef}
      className="site-mp-row"
      data-dragging={isDragging || undefined}
      data-in-sel={rowSelLeft >= 0 || undefined}
      style={{
        // Vertical-only translation keeps the row inside the table body while it is lifted.
        transform: transform
          ? `translate3d(0, ${Math.round(transform.y)}px, 0)${isDragging ? ' scale(1.012)' : ''}`
          : undefined,
        transition,
        zIndex: isDragging ? 6 : undefined,
      }}
    >
      <td className="site-mp-handle-cell">
        <button
          type="button"
          className="site-mp-drag"
          aria-label={`Reorder ${handleLabel}`}
          {...attributes}
          {...listeners}
        >
          <GripVertical size={14} aria-hidden="true" />
        </button>
      </td>
      <td className="site-mp-trade-cell">
        <input
          className="site-mp-trade-input"
          data-mp-trade={rowIdx}
          aria-label={`Trade name row ${rowIdx + 1}`}
          value={row.trade}
          onChange={(e) => handlersRef.current.updateField(rowIdx, 'trade', e.target.value)}
          onBlur={() => handlersRef.current.commitRows()}
          onKeyDown={(e) => {
            if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
            e.preventDefault()
            handlersRef.current.moveRow(rowIdx, e.key === 'ArrowUp' ? -1 : 1, null)
          }}
        />
      </td>
      {row.days.map((count, dayIdx) => {
        const meta = dayMeta[dayIdx]
        const isNa = count === null
        const isSelected = rowSelLeft >= 0 && dayIdx >= rowSelLeft && dayIdx <= rowSelRight
        const isActive = activeCol === dayIdx
        const isEditing = editingCol === dayIdx
        const displayValue = isEditing ? editingDraft : isNa ? '' : String(count)
        return (
          <td
            key={dayIdx}
            // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Explicit gridcell role distinguishes editable day cells inside the ARIA grid.
            role="gridcell"
            aria-selected={isSelected}
            data-day-cell
            data-today={meta?.isToday || undefined}
            data-weekend={meta?.isWeekend || undefined}
            data-na={(!isEditing && isNa) || undefined}
            data-selected={isSelected || undefined}
            data-range={(isSelected && isMultiSelect) || undefined}
            data-active={isActive || undefined}
            data-editing={isEditing || undefined}
            data-edge-top={(isSelected && selEdgeTop) || undefined}
            data-edge-bottom={(isSelected && selEdgeBottom) || undefined}
            data-edge-left={(isSelected && dayIdx === rowSelLeft) || undefined}
            data-edge-right={(isSelected && dayIdx === rowSelRight) || undefined}
            onMouseDown={(e) => handlersRef.current.onCellMouseDown(e, rowIdx, dayIdx)}
            onMouseEnter={() => handlersRef.current.onCellMouseEnter(rowIdx, dayIdx)}
            onClick={(e) => handlersRef.current.onCellClick(e, rowIdx, dayIdx)}
            onDoubleClick={() => handlersRef.current.onCellDoubleClick(rowIdx, dayIdx)}
          >
            <input
              className="site-mp-day-input"
              data-mp-cell={`${rowIdx}:${dayIdx}`}
              data-zero={!isEditing && count === 0 ? 'true' : undefined}
              data-na={!isEditing && isNa ? 'true' : undefined}
              data-editing={isEditing || undefined}
              data-active={isActive || undefined}
              type="text"
              inputMode="numeric"
              tabIndex={tabStopCol === dayIdx ? 0 : -1}
              placeholder={!isEditing && isNa ? 'N/A' : undefined}
              aria-label={`${row.trade} headcount ${meta?.label ?? ''}${isNa ? ', not available' : ''}`}
              value={displayValue}
              onFocus={() => handlersRef.current.onCellFocus(rowIdx, dayIdx)}
              onBlur={() => handlersRef.current.onCellBlur(rowIdx, dayIdx)}
              onChange={(e) => handlersRef.current.onCellChange(rowIdx, dayIdx, e.target.value)}
              onKeyDown={(e) => handlersRef.current.onCellKeyDown(e, rowIdx, dayIdx)}
              onCopy={(e) => handlersRef.current.onCellCopy(e, rowIdx, dayIdx)}
              onPaste={(e) => handlersRef.current.onCellPaste(e, rowIdx, dayIdx)}
            />
          </td>
        )
      })}
      <td
        className="site-mp-total-cell"
        data-zero={rowTotal === 0 ? 'true' : undefined}
        data-na={allNa || undefined}
      >
        {allNa ? '—' : rowTotal}
      </td>
      <td className="site-mp-remark-cell">
        <input
          className="site-mp-remark-input"
          aria-label={`Remark for ${row.trade}`}
          placeholder="—"
          value={row.remark}
          onChange={(e) => handlersRef.current.updateField(rowIdx, 'remark', e.target.value)}
          onBlur={() => handlersRef.current.commitRows()}
        />
      </td>
      <td className="site-mp-remove-cell">
        <button
          type="button"
          className="site-bullet-remove"
          aria-label={`Remove ${row.trade || `trade row ${rowIdx + 1}`}`}
          title={`Remove ${row.trade || 'trade'}`}
          onClick={() => handlersRef.current.removeTradeRow(rowIdx)}
        >
          <Trash2 size={14} aria-hidden="true" />
        </button>
      </td>
    </tr>
  )
})

export function SiteManpower({
  weeks,
  week,
  onSaveWeek,
}: {
  weeks: readonly SiteWeek[]
  week: SiteWeek
  onSaveWeek: (weekStart: string, patch: SiteWeekPatch) => Promise<void>
}) {
  const phone = usePhone()
  const [rows, setRows] = useState<ManpowerRow[]>(() => week.manpower)
  const [resetOpen, setResetOpen] = useState(false)
  const [selection, setSelection] = useState<GridSelection | null>(null)
  const [editing, setEditing] = useState<EditingCell | null>(null)
  const [showPhoneNotes, setShowPhoneNotes] = useState(false)
  const [selectedDayIdx, setSelectedDayIdx] = useState(() => {
    const today = todayInPhnomPenh()
    for (let i = 0; i < 7; i++) {
      if (addDays(week.weekStart, i) === today) return i
    }
    return 0
  })
  const [gridAnnouncement, setGridAnnouncement] = useState<{ seq: number; text: string }>({ seq: 0, text: '' })
  const [telegramPhase, setTelegramPhase] = useState<TelegramPhase>('idle')
  const [telegramFilledDays, setTelegramFilledDays] = useState(0)
  const [telegramBurstKey, setTelegramBurstKey] = useState(0)

  const gradId = useId()
  const tableRef = useRef<HTMLTableElement>(null)
  const sheenRef = useRef<HTMLSpanElement>(null)
  const telegramReqRef = useRef(0)
  const telegramTimerRef = useRef<number | null>(null)
  /** Last array handed to the server, so a blur right after a persist does not save it twice. */
  const persistedRef = useRef<readonly ManpowerRow[] | null>(null)
  const rowsRef = useRef<ManpowerRow[]>(rows)
  const selectionRef = useRef<GridSelection | null>(selection)
  const editingRef = useRef<EditingCell | null>(editing)
  const draggingRef = useRef(false)
  const lastMouseDownCellRef = useRef<CellCoord | null>(null)
  const activeRef = useRef({ weekStart: week.weekStart, rows })
  const prevWeek = useMemo(() => previousWeekOf(weeks, week.weekStart), [weeks, week.weekStart])

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  function setRowsSync(next: ManpowerRow[]) {
    rowsRef.current = next
    setRows(next)
  }

  function setSelectionSync(next: GridSelection | null) {
    selectionRef.current = next
    setSelection(next)
  }

  function setEditingSync(next: EditingCell | null) {
    editingRef.current = next
    setEditing(next)
  }

  function announce(message: string) {
    setGridAnnouncement((prev) => ({ seq: prev.seq + 1, text: message }))
  }

  function clearTelegramTimer() {
    if (telegramTimerRef.current !== null) {
      window.clearTimeout(telegramTimerRef.current)
      telegramTimerRef.current = null
    }
  }

  const syncedWeekRef = useRef(week.weekStart)
  useEffect(() => {
    const sameWeek = syncedWeekRef.current === week.weekStart
    syncedWeekRef.current = week.weekStart
    // Our own save coming back (optimistic copy, then the server's echo) must not reset the grid: that would
    // cancel a cell the user has already started typing into after pressing Enter.
    if (sameWeek && persistedRef.current && manpowerRowsEqual(week.manpower, persistedRef.current)) return
    persistedRef.current = null
    rowsRef.current = week.manpower
    setRows(week.manpower)
    setEditingSync(null)
    setSelectionSync(clampSelection(selectionRef.current, week.manpower.length))
  }, [week.manpower, week.weekStart])

  useEffect(() => {
    telegramReqRef.current += 1
    clearTelegramTimer()
    setTelegramPhase('idle')
    setSelectionSync(null)
    setEditingSync(null)
    const today = todayInPhnomPenh()
    let nextDay = 0
    for (let i = 0; i < 7; i++) {
      if (addDays(week.weekStart, i) === today) {
        nextDay = i
        break
      }
    }
    setSelectedDayIdx(nextDay)
  }, [week.weekStart])

  useEffect(() => {
    return () => clearTelegramTimer()
  }, [])

  useEffect(() => {
    function handleWindowMouseUp() {
      draggingRef.current = false
    }
    window.addEventListener('mouseup', handleWindowMouseUp)
    return () => window.removeEventListener('mouseup', handleWindowMouseUp)
  }, [])

  useLayoutEffect(() => {
    activeRef.current = { weekStart: week.weekStart, rows }
    rowsRef.current = rows
  })

  // Place caret at the end when entering edit mode so subsequent digits append naturally.
  const editingRowKey = editing?.row ?? -1
  const editingColKey = editing?.col ?? -1
  const editingModeKey = editing?.mode ?? ''
  useLayoutEffect(() => {
    if (editingRowKey < 0 || editingColKey < 0) return
    const el = tableRef.current?.querySelector<HTMLInputElement>(
      `input[data-mp-cell="${editingRowKey}:${editingColKey}"]`,
    )
    if (!el) return
    if (document.activeElement !== el) el.focus()
    const len = el.value.length
    try {
      el.setSelectionRange(len, len)
    } catch {
      // ignore if input type/state rejects selection range
    }
  }, [editingRowKey, editingColKey, editingModeKey])

  const stats = useMemo(() => calcManpower(rows, week.weekStart), [rows, week.weekStart])
  const maxDay = Math.max(1, ...stats.dailyTotals)
  // Stable per-week identity: keeps memoised rows from re-rendering on every keystroke.
  const todayIso = todayInPhnomPenh()
  const dayMeta = useMemo<DayMeta[]>(
    () =>
      Array.from({ length: 7 }, (_, i) => {
        const iso = addDays(week.weekStart, i)
        return { iso, label: formatShortDay(iso), isToday: iso === todayIso, isWeekend: isWeekendIso(iso) }
      }),
    [week.weekStart, todayIso],
  )
  /** Days where no trade has reported at all: the sheet shows "—" instead of a real 0. */
  const naDays = useMemo(
    () => Array.from({ length: 7 }, (_, d) => rows.length > 0 && rows.every((r) => r.days[d] === null)),
    [rows],
  )
  const hasAnyValues = useMemo(
    () => rows.some((r) => r.days.some((d) => (d ?? 0) > 0) || r.remark.trim() !== ''),
    [rows],
  )
  const reportLabel = week.reportNo || `WK-${String(week.weekNo).padStart(2, '0')}`

  const effectiveSelection = useMemo(
    () => clampSelection(selection, rows.length),
    [selection, rows.length],
  )
  const selRect = useMemo(
    () => (effectiveSelection ? normalizeRect(effectiveSelection) : null),
    [effectiveSelection],
  )
  const isMultiSelect = selRect !== null && rectCellCount(selRect) > 1
  const activeCoord: CellCoord | null = effectiveSelection?.anchor ?? null
  const tabStopCoord: CellCoord = activeCoord ?? { row: 0, col: 0 }

  function persist(nextRows: ManpowerRow[]) {
    persistedRef.current = nextRows
    setRowsSync(nextRows)
    void onSaveWeek(week.weekStart, { manpower: nextRows })
  }

  function focusDay(rowIdx: number, dayIdx: number) {
    const el = tableRef.current?.querySelector<HTMLInputElement>(`input[data-mp-cell="${rowIdx}:${dayIdx}"]`)
    if (el && document.activeElement !== el) {
      el.focus()
    }
  }

  function focusTrade(rowIdx: number) {
    const el = tableRef.current?.querySelector<HTMLInputElement>(`input[data-mp-trade="${rowIdx}"]`)
    if (el) {
      el.focus()
      el.select()
    }
  }

  function selectAndFocusCell(coord: CellCoord) {
    const clamped = clampSelection({ anchor: coord, focus: coord }, rowsRef.current.length)
    setSelectionSync(clamped)
    if (clamped) focusDay(clamped.anchor.row, clamped.anchor.col)
  }

  function setCellValueSync(rowIdx: number, dayIdx: number, value: number | null) {
    const currentRows = rowsRef.current
    const target = currentRows[rowIdx]
    if (!target || target.days[dayIdx] === value) return
    const nextRows = currentRows.map((r, i) => {
      if (i !== rowIdx) return r
      const days = [...r.days] as ManpowerDays
      days[dayIdx] = value
      return { ...r, days }
    })
    setRowsSync(nextRows)
  }

  function commitRows() {
    const current = rowsRef.current
    if (current === persistedRef.current) return
    const baseline = persistedRef.current ?? week.manpower
    if (manpowerRowsEqual(current, baseline)) return
    persistedRef.current = current
    void onSaveWeek(week.weekStart, { manpower: current })
  }

  function commitEdit() {
    const ed = editingRef.current
    if (ed) {
      const parsed = parseManpowerCellInput(ed.draft)
      if (!parsed.ok) {
        setCellValueSync(ed.row, ed.col, ed.original)
      } else {
        setCellValueSync(ed.row, ed.col, parsed.value)
      }
      setEditingSync(null)
    }
    commitRows()
  }

  function cancelEdit(): boolean {
    const ed = editingRef.current
    if (!ed) return false
    setCellValueSync(ed.row, ed.col, ed.original)
    setEditingSync(null)
    return true
  }

  function enterEditMode(rowIdx: number, dayIdx: number, mode: 'replace' | 'inplace', initialChar?: string) {
    const current = rowsRef.current[rowIdx]?.days[dayIdx] ?? null
    const draft = mode === 'replace' ? (initialChar ?? '') : current === null ? '' : String(current)
    setSelectionSync({ anchor: { row: rowIdx, col: dayIdx }, focus: { row: rowIdx, col: dayIdx } })
    setEditingSync({ row: rowIdx, col: dayIdx, draft, original: current, mode })
    if (mode === 'replace') {
      const parsed = parseManpowerCellInput(draft)
      if (parsed.ok) {
        setCellValueSync(rowIdx, dayIdx, parsed.value)
      }
    }
    focusDay(rowIdx, dayIdx)
  }

  function currentSelectionRect(fallbackRow: number, fallbackCol: number) {
    const sel =
      clampSelection(selectionRef.current, rowsRef.current.length) ?? {
        anchor: { row: fallbackRow, col: fallbackCol },
        focus: { row: fallbackRow, col: fallbackCol },
      }
    return normalizeRect(sel)
  }

  function handleCellMouseDown(e: React.MouseEvent, rowIdx: number, dayIdx: number) {
    if (e.button !== 0) return
    const ed = editingRef.current
    if (ed && ed.row === rowIdx && ed.col === dayIdx) return
    if (ed) commitEdit()

    e.preventDefault()
    lastMouseDownCellRef.current = { row: rowIdx, col: dayIdx }

    if (e.shiftKey && selectionRef.current) {
      const nextSel: GridSelection = {
        anchor: selectionRef.current.anchor,
        focus: { row: rowIdx, col: dayIdx },
      }
      setSelectionSync(nextSel)
      focusDay(nextSel.anchor.row, nextSel.anchor.col)
    } else {
      draggingRef.current = true
      const nextSel: GridSelection = {
        anchor: { row: rowIdx, col: dayIdx },
        focus: { row: rowIdx, col: dayIdx },
      }
      setSelectionSync(nextSel)
      focusDay(rowIdx, dayIdx)
    }
  }

  function handleCellMouseEnter(rowIdx: number, dayIdx: number) {
    if (!draggingRef.current || !selectionRef.current) return
    const { anchor, focus } = selectionRef.current
    if (focus.row === rowIdx && focus.col === dayIdx) return
    lastMouseDownCellRef.current = null
    setSelectionSync({ anchor, focus: { row: rowIdx, col: dayIdx } })
  }

  function handleCellClick(e: React.MouseEvent, rowIdx: number, dayIdx: number) {
    const lastDown = lastMouseDownCellRef.current
    if (lastDown && lastDown.row === rowIdx && lastDown.col === dayIdx) {
      lastMouseDownCellRef.current = null
      return
    }
    lastMouseDownCellRef.current = null
    const ed = editingRef.current
    if (ed && ed.row === rowIdx && ed.col === dayIdx) return
    if (ed) commitEdit()

    if (e.shiftKey && selectionRef.current) {
      const nextSel: GridSelection = {
        anchor: selectionRef.current.anchor,
        focus: { row: rowIdx, col: dayIdx },
      }
      setSelectionSync(nextSel)
      focusDay(nextSel.anchor.row, nextSel.anchor.col)
    } else {
      selectAndFocusCell({ row: rowIdx, col: dayIdx })
    }
  }

  function handleCellDoubleClick(rowIdx: number, dayIdx: number) {
    const ed = editingRef.current
    if (ed && ed.row === rowIdx && ed.col === dayIdx) return
    if (ed) commitEdit()
    enterEditMode(rowIdx, dayIdx, 'inplace')
  }

  function handleCellFocus(rowIdx: number, dayIdx: number) {
    const cur = selectionRef.current
    if (!cur || cur.anchor.row !== rowIdx || cur.anchor.col !== dayIdx) {
      setSelectionSync({ anchor: { row: rowIdx, col: dayIdx }, focus: { row: rowIdx, col: dayIdx } })
    }
  }

  function handleCellBlur(rowIdx: number, dayIdx: number) {
    const ed = editingRef.current
    if (ed && ed.row === rowIdx && ed.col === dayIdx) {
      commitEdit()
    } else {
      commitRows()
    }
  }

  function handleCellChange(rowIdx: number, dayIdx: number, raw: string) {
    if (!isValidLiveTypingInput(raw)) return
    const ed = editingRef.current
    if (!ed || ed.row !== rowIdx || ed.col !== dayIdx) {
      const original = rowsRef.current[rowIdx]?.days[dayIdx] ?? null
      setSelectionSync({ anchor: { row: rowIdx, col: dayIdx }, focus: { row: rowIdx, col: dayIdx } })
      setEditingSync({ row: rowIdx, col: dayIdx, draft: raw, original, mode: 'inplace' })
    } else {
      setEditingSync({ ...ed, draft: raw })
    }
    const parsed = parseManpowerCellInput(raw)
    if (parsed.ok) {
      setCellValueSync(rowIdx, dayIdx, parsed.value)
    }
  }

  function applyClearSelection(fallbackRow: number, fallbackCol: number) {
    const rect = currentSelectionRect(fallbackRow, fallbackCol)
    const previousSnapshot = cloneRows(rowsRef.current)
    const result = clearSelectionToNa(rowsRef.current, rect)
    if (result.changedCount === 0) {
      announce('Selection is already N/A')
      return
    }
    persist(result.rows)
    const label = result.clearedCount === 1 ? '1 cell' : `${result.clearedCount} cells`
    const message = `Cleared ${label} to N/A`
    announce(message)
    useWorkspaceUI.getState().notify(message, () => persist(previousSnapshot))
  }

  function applyPasteText(fallbackRow: number, fallbackCol: number, text: string) {
    if (editingRef.current) {
      setEditingSync(null)
    }
    const rect = currentSelectionRect(fallbackRow, fallbackCol)
    const start: CellCoord = { row: rect.top, col: rect.left }
    const previousSnapshot = cloneRows(rowsRef.current)
    const result = applyTsvPaste(rowsRef.current, start, text)

    if (result.appliedCount > 0) {
      if (result.pastedRect) {
        setSelectionSync({
          anchor: { row: result.pastedRect.top, col: result.pastedRect.left },
          focus: { row: result.pastedRect.bottom, col: result.pastedRect.right },
        })
      }
      const pastedLabel = `${result.appliedCount} ${result.appliedCount === 1 ? 'cell' : 'cells'}`
      const skippedPart =
        result.skippedInvalid > 0
          ? ` · skipped ${result.skippedInvalid} invalid ${result.skippedInvalid === 1 ? 'cell' : 'cells'}`
          : ''
      if (result.changedCount > 0) {
        persist(result.rows)
        const message = `Pasted ${pastedLabel}${skippedPart}`
        announce(message)
        useWorkspaceUI.getState().notify(message, () => persist(previousSnapshot))
      } else if (result.skippedInvalid > 0) {
        const message = `Skipped ${result.skippedInvalid} invalid ${result.skippedInvalid === 1 ? 'cell' : 'cells'}`
        announce(message)
        useWorkspaceUI.getState().notify(message)
      } else {
        announce(`Pasted ${pastedLabel} (no changes)`)
      }
      return
    }

    if (result.skippedInvalid > 0) {
      const message = `Skipped ${result.skippedInvalid} invalid ${result.skippedInvalid === 1 ? 'cell' : 'cells'}`
      announce(message)
      useWorkspaceUI.getState().notify(message)
    }
  }

  function handleCellCopy(e: React.ClipboardEvent<HTMLInputElement>, rowIdx: number, dayIdx: number) {
    const ed = editingRef.current
    if (ed && ed.row === rowIdx && ed.col === dayIdx) return
    e.preventDefault()
    const rect = currentSelectionRect(rowIdx, dayIdx)
    const tsv = serializeSelectionToTsv(rowsRef.current, rect)
    e.clipboardData?.setData('text/plain', tsv)
    const count = rectCellCount(rect)
    announce(`Copied ${count} ${count === 1 ? 'cell' : 'cells'}`)
  }

  function handleCellPaste(e: React.ClipboardEvent<HTMLInputElement>, rowIdx: number, dayIdx: number) {
    const text = e.clipboardData?.getData('text/plain') ?? ''
    const ed = editingRef.current
    const isMultiCellText = /[\t\r\n]/.test(text)
    if (ed && ed.row === rowIdx && ed.col === dayIdx && !isMultiCellText) return
    e.preventDefault()
    applyPasteText(rowIdx, dayIdx, text)
  }

  function handleCellKeyDown(e: React.KeyboardEvent<HTMLInputElement>, rowIdx: number, dayIdx: number) {
    const isEditingHere = editingRef.current?.row === rowIdx && editingRef.current?.col === dayIdx
    const hasMod = e.ctrlKey || e.metaKey

    // Alt+ArrowUp / Alt+ArrowDown reorders the active cell's trade row.
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      if (isEditingHere) commitEdit()
      moveRow(rowIdx, e.key === 'ArrowUp' ? -1 : 1, dayIdx)
      return
    }

    if (e.key === 'Escape') {
      e.preventDefault()
      if (isEditingHere) {
        cancelEdit()
      } else {
        selectAndFocusCell({ row: rowIdx, col: dayIdx })
      }
      return
    }

    if (e.key === 'Enter' && !hasMod && !e.altKey) {
      e.preventDefault()
      if (isEditingHere) commitEdit()
      const next = stepCell({ row: rowIdx, col: dayIdx }, e.shiftKey ? -1 : 1, 0, rowsRef.current.length)
      selectAndFocusCell(next)
      return
    }

    if (e.key === 'Tab' && !hasMod && !e.altKey) {
      if (isEditingHere) commitEdit()
      const next = tabStepCell({ row: rowIdx, col: dayIdx }, e.shiftKey ? -1 : 1, rowsRef.current.length)
      if (next) {
        e.preventDefault()
        selectAndFocusCell(next)
      }
      return
    }

    if (e.key === 'F2' && !hasMod && !e.altKey) {
      e.preventDefault()
      if (!isEditingHere) {
        enterEditMode(rowIdx, dayIdx, 'inplace')
      }
      return
    }

    // While editing in-place, let arrow keys, Backspace/Delete, and Ctrl+C/A operate on text.
    if (isEditingHere) return

    // Navigation mode shortcuts
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      const dRow = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
      const dCol = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
      const rowCount = rowsRef.current.length
      if (e.shiftKey) {
        const anchor = selectionRef.current?.anchor ?? { row: rowIdx, col: dayIdx }
        const curFocus = selectionRef.current?.focus ?? { row: rowIdx, col: dayIdx }
        const nextFocus = stepCell(curFocus, dRow, dCol, rowCount)
        setSelectionSync({ anchor, focus: nextFocus })
      } else {
        const next = stepCell({ row: rowIdx, col: dayIdx }, dRow, dCol, rowCount)
        selectAndFocusCell(next)
      }
      return
    }

    if ((e.key === 'Home' || e.key === 'End') && !hasMod && !e.altKey) {
      e.preventDefault()
      const targetCol = e.key === 'Home' ? 0 : 6
      if (e.shiftKey) {
        const anchor = selectionRef.current?.anchor ?? { row: rowIdx, col: dayIdx }
        const curFocus = selectionRef.current?.focus ?? { row: rowIdx, col: dayIdx }
        setSelectionSync({ anchor, focus: { row: curFocus.row, col: targetCol } })
      } else {
        selectAndFocusCell({ row: rowIdx, col: targetCol })
      }
      return
    }

    if ((e.key === 'Delete' || e.key === 'Backspace') && !hasMod && !e.altKey) {
      e.preventDefault()
      applyClearSelection(rowIdx, dayIdx)
      return
    }

    if (hasMod && !e.altKey && e.key.toLowerCase() === 'c') {
      const rect = currentSelectionRect(rowIdx, dayIdx)
      const tsv = serializeSelectionToTsv(rowsRef.current, rect)
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        e.preventDefault()
        void navigator.clipboard.writeText(tsv).catch(() => {})
        const count = rectCellCount(rect)
        announce(`Copied ${count} ${count === 1 ? 'cell' : 'cells'}`)
      }
      return
    }

    if (hasMod && !e.altKey && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      if (rowsRef.current.length > 0) {
        setSelectionSync({
          anchor: { row: 0, col: 0 },
          focus: { row: rowsRef.current.length - 1, col: 6 },
        })
      }
      return
    }

    // Typing a digit or "n"/"N" (to start "na" / "n/a") starts editing and replaces the value.
    if (!hasMod && !e.altKey && e.key.length === 1) {
      e.preventDefault()
      if (/^[0-9]$/.test(e.key) || e.key === 'n' || e.key === 'N') {
        enterEditMode(rowIdx, dayIdx, 'replace', e.key)
      }
    }
  }

  function updateField(rowIdx: number, key: 'trade' | 'remark', value: string) {
    const next = rowsRef.current.map((r, i) => (i === rowIdx ? { ...r, [key]: value } : r))
    setRowsSync(next)
  }

  /** Moves one trade row and persists the new order (rows order is what the workbook exports). */
  function moveRowTo(from: number, to: number): boolean {
    const current = rowsRef.current
    if (from === to || from < 0 || to < 0 || from >= current.length || to >= current.length) return false
    const moved = current[from]
    if (!moved) return false
    const previousSnapshot = cloneRows(current)
    persist(arrayMove(current, from, to))
    useWorkspaceUI.getState().notify(
      `Moved "${moved.trade || 'trade'}"`,
      () => persist(previousSnapshot),
    )
    return true
  }

  /** Alt+↑/↓ from a focused cell or trade name: reorder, then put focus back on the same cell. */
  function moveRow(rowIdx: number, delta: number, dayIdx: number | null) {
    const to = rowIdx + delta
    if (!moveRowTo(rowIdx, to)) return
    if (dayIdx !== null) {
      setSelectionSync({ anchor: { row: to, col: dayIdx }, focus: { row: to, col: dayIdx } })
    }
    requestAnimationFrame(() => {
      if (dayIdx === null) focusTrade(to)
      else focusDay(to, dayIdx)
    })
  }

  function handleDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return
    const from = rowsRef.current.findIndex((r) => r.id === active.id)
    const to = rowsRef.current.findIndex((r) => r.id === over.id)
    if (from < 0 || to < 0) return
    moveRowTo(from, to)
  }

  function addTradeRow() {
    const current = rowsRef.current
    const id = `mp-${Date.now().toString(36)}`
    const next: ManpowerRow = {
      id,
      trade: 'New trade',
      type: 'Direct',
      days: [0, 0, 0, 0, 0, 0, 0],
      remark: '',
    }
    const nextIdx = current.length
    persist([...current, next])
    requestAnimationFrame(() => {
      const selector = phone ? `input[data-mp-m-trade="${nextIdx}"]` : `input[data-mp-trade="${nextIdx}"]`
      const el = document.querySelector<HTMLInputElement>(selector)
      if (el) {
        el.focus()
        el.select()
      }
    })
  }

  function removeTradeRow(rowIdx: number) {
    const current = rowsRef.current
    const removed = current[rowIdx]
    if (!removed) return
    const previousSnapshot = cloneRows(current)
    const next = current.filter((_, i) => i !== rowIdx)
    setEditingSync(null)
    setSelectionSync(clampSelection(selectionRef.current, next.length))
    persist(next)
    useWorkspaceUI.getState().notify(
      `Removed "${removed.trade || 'trade'}" from ${reportLabel}`,
      () => persist(previousSnapshot),
    )
  }

  function copyPreviousWeek() {
    if (!prevWeek || prevWeek.manpower.length === 0) return
    const previousSnapshot = cloneRows(rowsRef.current)
    const copied = cloneRows(prevWeek.manpower)
    setEditingSync(null)
    persist(copied)
    useWorkspaceUI.getState().notify(
      `Copied ${prevWeek.reportNo} counts to ${reportLabel}`,
      () => persist(previousSnapshot),
    )
  }

  async function importFromTelegram() {
    const targetWeekStart = week.weekStart
    const requestId = ++telegramReqRef.current
    clearTelegramTimer()
    setTelegramPhase('busy')
    try {
      const { messages } = await fetchTelegramManpower(targetWeekStart, addDays(targetWeekStart, 6))
      if (telegramReqRef.current !== requestId || activeRef.current.weekStart !== targetWeekStart) return
      const reports = parseManpowerMessages(messages)
      const currentRows = activeRef.current.rows
      const result = reports.length > 0 ? applyTelegramManpower(currentRows, reports, targetWeekStart) : null
      if (!result || result.applied.length === 0) {
        setTelegramPhase('idle')
        useWorkspaceUI.getState().notify('Telegram: no manpower report found for this week')
        return
      }
      const previousSnapshot = cloneRows(currentRows)
      let message = `Telegram: filled ${result.applied
        .map((entry) => `${formatShortDay(entry.date)} (${entry.total})`)
        .join(', ')}`
      for (const entry of result.applied) {
        if (entry.totalMatches === false) message += ` · total mismatch on ${dayMonthLabel(entry.date)}`
      }
      setEditingSync(null)
      persist(result.rows)
      useWorkspaceUI.getState().notify(message, () => persist(previousSnapshot))
      setTelegramFilledDays(result.applied.length)
      setTelegramBurstKey((k) => k + 1)
      setTelegramPhase('success')
      telegramTimerRef.current = window.setTimeout(() => {
        if (telegramReqRef.current === requestId) {
          setTelegramPhase('idle')
        }
      }, 1800)
    } catch (err) {
      if (telegramReqRef.current !== requestId || activeRef.current.weekStart !== targetWeekStart) return
      useWorkspaceUI.getState().notify(err instanceof Error ? err.message : 'Could not read Telegram manpower')
      setTelegramPhase('error')
      telegramTimerRef.current = window.setTimeout(() => {
        if (telegramReqRef.current === requestId) {
          setTelegramPhase('idle')
        }
      }, 420)
    }
  }

  function handleTelegramPointerMove(e: React.PointerEvent<HTMLButtonElement>) {
    if (e.pointerType !== 'mouse' || !sheenRef.current) return
    const rect = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - rect.left
    const y = e.clientY - rect.top
    sheenRef.current.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`
  }

  function confirmResetAll() {
    const current = rowsRef.current
    const previousSnapshot = cloneRows(current)
    const cleared = current.map((r) => ({
      ...r,
      days: [0, 0, 0, 0, 0, 0, 0] as ManpowerDays,
      remark: '',
    }))
    setResetOpen(false)
    setEditingSync(null)
    persist(cleared)
    useWorkspaceUI.getState().notify(
      `Cleared manpower for ${reportLabel}`,
      () => persist(previousSnapshot),
    )
  }

  const handlersRef = useRef<RowHandlers>({
    updateField,
    commitRows,
    removeTradeRow,
    moveRow,
    onCellMouseDown: handleCellMouseDown,
    onCellMouseEnter: handleCellMouseEnter,
    onCellClick: handleCellClick,
    onCellDoubleClick: handleCellDoubleClick,
    onCellFocus: handleCellFocus,
    onCellBlur: handleCellBlur,
    onCellChange: handleCellChange,
    onCellKeyDown: handleCellKeyDown,
    onCellCopy: handleCellCopy,
    onCellPaste: handleCellPaste,
  })
  useLayoutEffect(() => {
    handlersRef.current = {
      updateField,
      commitRows,
      removeTradeRow,
      moveRow,
      onCellMouseDown: handleCellMouseDown,
      onCellMouseEnter: handleCellMouseEnter,
      onCellClick: handleCellClick,
      onCellDoubleClick: handleCellDoubleClick,
      onCellFocus: handleCellFocus,
      onCellBlur: handleCellBlur,
      onCellChange: handleCellChange,
      onCellKeyDown: handleCellKeyDown,
      onCellCopy: handleCellCopy,
      onCellPaste: handleCellPaste,
    }
  })

  const telegramBusy = telegramPhase === 'busy'
  const telegramLabel =
    telegramPhase === 'busy'
      ? 'Reading reports…'
      : telegramPhase === 'success'
        ? `Filled ${telegramFilledDays} ${telegramFilledDays === 1 ? 'day' : 'days'}`
        : 'Telegram AI'

  const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const
  const activeDayIdx = Math.min(6, Math.max(0, selectedDayIdx))
  const activeDayMeta = dayMeta[activeDayIdx]
  const activeDayTotal = stats.dailyTotals[activeDayIdx] ?? 0
  const activeDayNa = naDays[activeDayIdx] === true

  function adjustPhoneDay(rowIdx: number, dayIdx: number, nextValue: number | null) {
    const currentRows = rowsRef.current
    const target = currentRows[rowIdx]
    if (!target || target.days[dayIdx] === nextValue) return
    const nextRows = currentRows.map((r, i) => {
      if (i !== rowIdx) return r
      const days = [...r.days] as ManpowerDays
      days[dayIdx] = nextValue
      return { ...r, days }
    })
    persist(nextRows)
  }

  return (
    <div className="nbc-overview site-view site-mp-view">
      {/* 4-tile Manpower KPI strip */}
      <section className="nbc-kpis" aria-label="Manpower summary">
        <div className="nbc-kpi">
          <span className="nbc-kpi-label">Total man-days (week)</span>
          <strong className="nbc-kpi-value">{stats.totalManDays}</strong>
          <span className="nbc-kpi-note small muted">{reportLabel} · {weekLabel(week.weekStart)}</span>
        </div>

        <div className="nbc-kpi">
          <span className="nbc-kpi-label">Average daily headcount</span>
          <strong className="nbc-kpi-value">{stats.averageDaily.toFixed(1)}</strong>
          <span className="nbc-kpi-note small muted">Across 7 reporting days</span>
        </div>

        <div className="nbc-kpi">
          <span className="nbc-kpi-label">Peak headcount</span>
          <strong className="nbc-kpi-value">{stats.peak.count}</strong>
          <span className="nbc-kpi-note small muted">
            {stats.peak.label} · Low {stats.lowest.count} ({stats.lowest.label})
          </span>
        </div>

        <div className="nbc-kpi">
          <span className="nbc-kpi-label">Largest trade</span>
          <strong className="nbc-kpi-value">{stats.largestTrade ? stats.largestTrade.name : '—'}</strong>
          <span className="nbc-kpi-note small muted">
            {stats.largestTrade ? `${stats.largestTrade.count} man-days` : 'No headcount recorded'}
          </span>
        </div>
      </section>

      {/* Daily headcount bar chart */}
      <section className="site-card" aria-label="Daily headcount overview">
        <div className="site-card-head">
          <div>
            <h2>Daily headcount — {weekLabel(week.weekStart)}</h2>
            <p>Total workers on site per day across all trades.</p>
          </div>
          <div className="site-card-actions">
            <button
              type="button"
              className="site-tg-ai"
              data-state={telegramPhase}
              disabled={telegramBusy}
              aria-busy={telegramBusy || undefined}
              onClick={() => void importFromTelegram()}
              onPointerMove={handleTelegramPointerMove}
              title="Reads the foreman's daily Telegram reports and fills the week"
            >
              <span className="site-tg-ai-shell" aria-hidden="true">
                <span className="site-tg-ai-border" />
                <span className="site-tg-ai-body">
                  <span ref={sheenRef} className="site-tg-ai-sheen" />
                  <span className="site-tg-ai-sweep" />
                </span>
              </span>
              <span className="site-tg-ai-content">
                <TelegramAiIcon gradId={gradId} />
                <span key={telegramPhase} className="site-tg-ai-label" aria-live="polite">
                  {telegramLabel}
                </span>
              </span>
              {telegramPhase === 'success' && (
                <span key={telegramBurstKey} className="site-tg-ai-sparks" aria-hidden="true">
                  {TELEGRAM_SPARKS.map((spark, idx) => (
                    <span
                      key={idx}
                      className="site-tg-ai-spark"
                      data-shape={spark.shape}
                      style={
                        {
                          '--sx': `${spark.x}px`,
                          '--sy': `${spark.y}px`,
                          '--sr': `${spark.rot}deg`,
                          '--spark-delay': `${spark.delay}ms`,
                          '--spark-color': spark.color,
                          '--spark-size': `${spark.size}px`,
                        } as CSSProperties
                      }
                    />
                  ))}
                </span>
              )}
            </button>
            {prevWeek && prevWeek.manpower.some((r) => r.days.some((d) => (d ?? 0) > 0)) && (
              <button type="button" className="site-pill-btn" onClick={copyPreviousWeek}>
                <Copy size={13} aria-hidden="true" />
                Copy {prevWeek.reportNo} counts
              </button>
            )}
            <button
              type="button"
              className="site-pill-btn"
              data-tone="danger"
              disabled={!hasAnyValues}
              onClick={() => setResetOpen(true)}
              title={hasAnyValues ? `Clear all headcounts and remarks for ${reportLabel}` : 'All manpower values are already 0'}
            >
              <RotateCcw size={13} aria-hidden="true" />
              Reset
            </button>
            <button type="button" className="site-pill-btn" data-tone="primary" onClick={addTradeRow}>
              <Plus size={14} aria-hidden="true" />
              Add trade
            </button>
          </div>
        </div>

        <div className="site-mp-bars" aria-hidden="true">
          {stats.dailyTotals.map((total, idx) => {
            const isNa = naDays[idx] === true
            const isPeak = !isNa && total > 0 && total === stats.peak.count
            const isEmpty = isNa || total === 0
            const ratio = isEmpty ? 0.055 : Math.max(0.11, total / maxDay)
            return (
              <div className="site-mp-bar-col" key={idx}>
                <span className="site-mp-bar-count" data-zero={isEmpty || undefined} data-na={isNa || undefined}>
                  {isNa ? '—' : total}
                </span>
                <div className="site-mp-bar-track">
                  <div
                    className="site-mp-bar-fill"
                    data-peak={isPeak || undefined}
                    data-zero={isEmpty || undefined}
                    style={{ transform: `scaleY(${ratio.toFixed(4)})` }}
                  />
                </div>
                <span
                  className="site-mp-bar-day"
                  data-peak={isPeak || undefined}
                  data-today={dayMeta[idx]?.isToday || undefined}
                >
                  {phone
                    ? (dayMeta[idx]?.label ?? '').replace(/^(\w+)\s+0?(\d+).*$/, '$1 $2')
                    : (dayMeta[idx]?.label ?? '')}
                </span>
              </div>
            )
          })}
        </div>
      </section>

      {/* Manpower: portrait Day Strip + Trade Cards on phone, 12-column Excel grid on desktop */}
      {phone ? (
        <div className="site-mp-m">
          <div className="site-mp-m-daybar">
            <div className="site-mp-m-days" role="group" aria-label="Select reporting day">
              {dayMeta.map((day, idx) => {
                const total = stats.dailyTotals[idx] ?? 0
                const isNa = naDays[idx] === true
                const active = idx === activeDayIdx
                const dayName = DAY_SHORT[weekdayOfIso(day.iso)] ?? day.label.slice(0, 3)
                return (
                  <button
                    key={day.iso}
                    type="button"
                    className="site-mp-m-day"
                    aria-pressed={active}
                    data-today={day.isToday || undefined}
                    onClick={() => setSelectedDayIdx(idx)}
                  >
                    <span className="site-mp-m-day-name">{dayName}</span>
                    <span className="site-mp-m-day-num">{Number(day.iso.slice(8, 10))}</span>
                    <span className="site-mp-m-day-count" data-na={isNa || undefined}>
                      {isNa ? '—' : total}
                    </span>
                  </button>
                )
              })}
            </div>
            <div className="site-mp-m-summary">
              <div className="site-mp-m-summary-text">
                <strong>{activeDayMeta?.label ?? ''}</strong>
                <span>
                  {activeDayNa ? 'Not reported' : `${activeDayTotal} workers`} · {stats.totalManDays} week total
                </span>
              </div>
              <button
                type="button"
                className="site-mp-m-notes-btn"
                aria-pressed={showPhoneNotes}
                onClick={() => setShowPhoneNotes((v) => !v)}
              >
                {showPhoneNotes ? 'Hide notes' : 'Notes'}
              </button>
            </div>
          </div>

          {rows.length === 0 ? (
            <div className="site-mp-m-empty">
              <p className="muted">No trades in {reportLabel}. Tap &ldquo;Add trade&rdquo; to add one.</p>
            </div>
          ) : (
            <div className="site-mp-m-list" aria-label="Trade headcounts">
              {rows.map((row, rowIdx) => {
                const rowTotal = stats.rowTotals[rowIdx] ?? 0
                const allNa = row.days.every((d) => d === null)
                const reportedDays = row.days.filter((d) => d !== null).length
                const avg = reportedDays > 0 ? rowTotal / reportedDays : 0
                const val = row.days[activeDayIdx] ?? null
                const isNa = val === null
                const showRemark = showPhoneNotes || row.remark.trim().length > 0
                const tradeLabel = row.trade || `trade row ${rowIdx + 1}`
                return (
                  <article key={row.id} className="site-mp-m-card">
                    <div className="site-mp-m-card-head">
                      <input
                        className="site-mp-m-trade"
                        data-mp-m-trade={rowIdx}
                        aria-label={`Trade name row ${rowIdx + 1}`}
                        value={row.trade}
                        onChange={(e) => updateField(rowIdx, 'trade', e.target.value)}
                        onBlur={() => commitRows()}
                      />
                      <span className="site-mp-m-stat" data-na={allNa || undefined}>
                        {allNa ? 'No reports' : `${rowTotal} wk · ${avg.toFixed(1)}/d`}
                      </span>
                    </div>

                    <div className="site-mp-m-stepper">
                      <button
                        type="button"
                        className="site-mp-m-step-btn"
                        aria-label={`Decrease ${tradeLabel} headcount`}
                        disabled={val === null || val <= 0}
                        onClick={() => adjustPhoneDay(rowIdx, activeDayIdx, Math.max(0, (val ?? 0) - 1))}
                      >
                        −
                      </button>
                      <input
                        className="site-mp-m-count-input"
                        type="text"
                        inputMode="numeric"
                        placeholder="N/A"
                        data-na={isNa || undefined}
                        aria-label={`${row.trade} headcount ${activeDayMeta?.label ?? ''}${isNa ? ', not available' : ''}`}
                        value={isNa ? '' : String(val)}
                        onChange={(e) => {
                          const raw = e.target.value
                          if (!isValidLiveTypingInput(raw)) return
                          const parsed = parseManpowerCellInput(raw)
                          if (parsed.ok) {
                            setCellValueSync(rowIdx, activeDayIdx, parsed.value)
                          }
                        }}
                        onBlur={() => commitRows()}
                      />
                      <button
                        type="button"
                        className="site-mp-m-step-btn"
                        aria-label={`Increase ${tradeLabel} headcount`}
                        onClick={() => adjustPhoneDay(rowIdx, activeDayIdx, (val ?? 0) + 1)}
                      >
                        +
                      </button>
                      <button
                        type="button"
                        className="site-mp-m-na-btn"
                        aria-pressed={isNa}
                        aria-label={`Set ${tradeLabel} ${activeDayMeta?.label ?? ''} to N/A`}
                        onClick={() => adjustPhoneDay(rowIdx, activeDayIdx, null)}
                      >
                        N/A
                      </button>
                    </div>

                    {showRemark && (
                      <input
                        className="site-mp-m-remark"
                        aria-label={`Remark for ${row.trade}`}
                        placeholder="Add trade remark…"
                        value={row.remark}
                        onChange={(e) => updateField(rowIdx, 'remark', e.target.value)}
                        onBlur={() => commitRows()}
                      />
                    )}

                    <div className="site-mp-m-actions">
                      <button
                        type="button"
                        className="site-mp-m-icon-btn"
                        disabled={rowIdx === 0}
                        aria-label={`Move ${tradeLabel} up`}
                        onClick={() => moveRowTo(rowIdx, rowIdx - 1)}
                      >
                        <ChevronUp size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="site-mp-m-icon-btn"
                        disabled={rowIdx === rows.length - 1}
                        aria-label={`Move ${tradeLabel} down`}
                        onClick={() => moveRowTo(rowIdx, rowIdx + 1)}
                      >
                        <ChevronDown size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="site-mp-m-icon-btn"
                        data-tone="danger"
                        aria-label={`Remove ${tradeLabel}`}
                        onClick={() => removeTradeRow(rowIdx)}
                      >
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    </div>
                  </article>
                )
              })}
            </div>
          )}

          <div
            className="sr-only"
            role="status"
            aria-label="Manpower grid status"
            aria-live="polite"
            aria-atomic="true"
          >
            <span key={gridAnnouncement.seq}>{gridAnnouncement.text}</span>
          </div>
        </div>
      ) : (
        <div className="site-mp-table-stack">
          <section className="nbc-wbs-scroll" aria-label="Manpower headcount table">
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
              <table
                ref={tableRef}
                // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-to-interactive-role -- WAI-ARIA data grid pattern uses role="grid" on <table>.
                role="grid"
                aria-multiselectable="true"
                aria-label="Manpower headcount grid"
                className="site-mp-table"
              >
                <thead>
                  <tr>
                    <th scope="col" className="site-mp-handle-cell" style={{ width: 44 }}>
                      <span className="sr-only">Reorder</span>
                    </th>
                    <th scope="col" className="site-mp-trade-cell">Trade / Company</th>
                    {dayMeta.map((day, idx) => {
                      const isPeak = stats.dailyTotals[idx]! > 0 && stats.dailyTotals[idx] === stats.peak.count
                      return (
                        <th
                          scope="col"
                          data-day
                          data-peak={isPeak || undefined}
                          data-in-sel={(selRect !== null && idx >= selRect.left && idx <= selRect.right) || undefined}
                          data-today={day.isToday || undefined}
                          data-weekend={day.isWeekend || undefined}
                          key={day.iso}
                          style={{ width: 68 }}
                        >
                          {day.label}
                        </th>
                      )
                    })}
                    <th scope="col" data-num style={{ width: 70 }}>Total</th>
                    <th scope="col" style={{ minWidth: 160 }}>Remark</th>
                    <th scope="col" style={{ width: 38 }}><span className="sr-only">Remove</span></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.length === 0 ? (
                    <tr>
                      <td colSpan={12} style={{ textAlign: 'center', padding: 28 }} className="muted">
                        No trades in {reportLabel}. Click &ldquo;Add trade&rdquo; to add one.
                      </td>
                    </tr>
                  ) : (
                    <SortableContext items={rows.map((r) => r.id)} strategy={verticalListSortingStrategy}>
                      {rows.map((row, rowIdx) => {
                        const inRowRange = selRect !== null && rowIdx >= selRect.top && rowIdx <= selRect.bottom
                        return (
                          <ManpowerTableRow
                            key={row.id}
                            row={row}
                            rowIdx={rowIdx}
                            rowTotal={stats.rowTotals[rowIdx] ?? 0}
                            dayMeta={dayMeta}
                            rowSelLeft={inRowRange ? selRect.left : -1}
                            rowSelRight={inRowRange ? selRect.right : -1}
                            selEdgeTop={selRect !== null && rowIdx === selRect.top}
                            selEdgeBottom={selRect !== null && rowIdx === selRect.bottom}
                            activeCol={activeCoord && activeCoord.row === rowIdx ? activeCoord.col : -1}
                            tabStopCol={tabStopCoord.row === rowIdx ? tabStopCoord.col : -1}
                            editingCol={editing && editing.row === rowIdx ? editing.col : -1}
                            editingDraft={editing && editing.row === rowIdx ? editing.draft : ''}
                            isMultiSelect={isMultiSelect}
                            handlersRef={handlersRef}
                          />
                        )
                      })}
                    </SortableContext>
                  )}
                </tbody>
                <tfoot>
                  <tr>
                    <td className="site-mp-handle-cell"><span className="sr-only">Reorder</span></td>
                    <td className="site-mp-trade-cell">Total</td>
                    {stats.dailyTotals.map((t, i) => (
                      <td
                        key={i}
                        data-day-total
                        data-na={naDays[i] || undefined}
                        data-today={dayMeta[i]?.isToday || undefined}
                        data-weekend={dayMeta[i]?.isWeekend || undefined}
                      >
                        {naDays[i] ? '—' : t}
                      </td>
                    ))}
                    <td data-grand="true">{stats.totalManDays}</td>
                    <td colSpan={2}><span className="sr-only">Total row</span></td>
                  </tr>
                </tfoot>
              </table>
            </DndContext>
          </section>
          <p className="site-mp-hint">
            ↑↓←→ move · Shift+arrows select · Enter down · F2 edit · Del clear (N/A) · Ctrl+C/V copy/paste · Alt+↑↓ reorder row
          </p>
          <div
            className="sr-only"
            role="status"
            aria-label="Manpower grid status"
            aria-live="polite"
            aria-atomic="true"
          >
            <span key={gridAnnouncement.seq}>{gridAnnouncement.text}</span>
          </div>
        </div>
      )}

      {/* Apple-style destructive confirmation sheet for Reset */}
      <Dialog.Root open={resetOpen} onOpenChange={setResetOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="scrim" />
          <Dialog.Content className="event-editor project-editor glass report-sheet site-confirm-sheet" data-material="thick">
            <header className="report-sheet-head">
              <div className="report-sheet-heading">
                <Dialog.Title className="report-sheet-title">Reset manpower for {reportLabel}?</Dialog.Title>
                <Dialog.Description className="report-sheet-lede">
                  Sets all daily headcounts to 0 and clears remarks for {weekLabel(week.weekStart)}. Your trade rows will be kept.
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button type="button" className="report-sheet-close" aria-label="Close">
                  <X size={16} aria-hidden="true" />
                </button>
              </Dialog.Close>
            </header>

            <footer className="report-actions">
              <button type="button" className="report-cancel" onClick={() => setResetOpen(false)}>
                Cancel
              </button>
              <button type="button" className="report-danger" onClick={confirmResetAll}>
                <RotateCcw size={14} aria-hidden="true" />
                Reset values
              </button>
            </footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  )
}
