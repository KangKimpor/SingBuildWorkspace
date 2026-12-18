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
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Copy, GripVertical, LoaderCircle, Plus, RefreshCw, RotateCcw, Trash2, X } from '@/components/icons'
import { addDays, weekLabel } from '@/nbc/submissions'
import { useWorkspaceUI } from '@/shell/workspace'
import { calcManpower, formatShortDay, previousWeekOf } from './calc'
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
  updateDay: (rowIdx: number, dayIdx: number, raw: string) => void
  nudgeDay: (rowIdx: number, dayIdx: number, delta: number) => void
  commitRows: () => void
  focusDay: (rowIdx: number, dayIdx: number) => void
  removeTradeRow: (rowIdx: number) => void
  moveRow: (rowIdx: number, delta: number, dayIdx: number | null) => void
}

const ManpowerTableRow = memo(function ManpowerTableRow({
  row,
  rowIdx,
  rowTotal,
  dayMeta,
  handlersRef,
}: {
  row: ManpowerRow
  rowIdx: number
  rowTotal: number
  dayMeta: readonly DayMeta[]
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
        return (
          <td
            key={dayIdx}
            data-day-cell
            data-today={meta?.isToday || undefined}
            data-weekend={meta?.isWeekend || undefined}
          >
            <input
              className="site-mp-day-input"
              data-mp-cell={`${rowIdx}:${dayIdx}`}
              data-zero={count === 0 ? 'true' : undefined}
              data-na={isNa || undefined}
              type="text"
              inputMode="numeric"
              placeholder={isNa ? 'N/A' : undefined}
              aria-label={`${row.trade} headcount ${meta?.label ?? ''}${isNa ? ', not available' : ''}`}
              value={isNa ? '' : String(count)}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => handlersRef.current.updateDay(rowIdx, dayIdx, e.target.value)}
              onBlur={() => handlersRef.current.commitRows()}
              onKeyDown={(e) => {
                if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                  e.preventDefault()
                  handlersRef.current.moveRow(rowIdx, e.key === 'ArrowUp' ? -1 : 1, dayIdx)
                } else if (e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                  e.preventDefault()
                  handlersRef.current.nudgeDay(rowIdx, dayIdx, e.key === 'ArrowUp' ? 1 : -1)
                } else if (e.key === 'Enter' || e.key === 'ArrowDown') {
                  e.preventDefault()
                  handlersRef.current.commitRows()
                  handlersRef.current.focusDay(rowIdx + 1, dayIdx)
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  handlersRef.current.commitRows()
                  handlersRef.current.focusDay(rowIdx - 1, dayIdx)
                } else if (e.key === 'ArrowRight' && e.currentTarget.selectionStart === e.currentTarget.value.length) {
                  e.preventDefault()
                  handlersRef.current.commitRows()
                  handlersRef.current.focusDay(rowIdx, dayIdx + 1)
                } else if (e.key === 'ArrowLeft' && e.currentTarget.selectionStart === 0) {
                  e.preventDefault()
                  handlersRef.current.commitRows()
                  handlersRef.current.focusDay(rowIdx, dayIdx - 1)
                }
              }}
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
  const [rows, setRows] = useState<ManpowerRow[]>(() => week.manpower)
  const [resetOpen, setResetOpen] = useState(false)
  const [telegramLoading, setTelegramLoading] = useState(false)
  const tableRef = useRef<HTMLTableElement>(null)
  const telegramReqRef = useRef(0)
  /** Last array handed to the server, so a blur right after a persist does not save it twice. */
  const persistedRef = useRef<readonly ManpowerRow[] | null>(null)
  const activeRef = useRef({ weekStart: week.weekStart, rows })
  const prevWeek = useMemo(() => previousWeekOf(weeks, week.weekStart), [weeks, week.weekStart])

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  useEffect(() => {
    setRows(week.manpower)
  }, [week.manpower, week.weekStart])

  useEffect(() => {
    telegramReqRef.current += 1
    setTelegramLoading(false)
  }, [week.weekStart])

  useLayoutEffect(() => {
    activeRef.current = { weekStart: week.weekStart, rows }
  })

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

  function persist(nextRows: ManpowerRow[]) {
    persistedRef.current = nextRows
    setRows(nextRows)
    void onSaveWeek(week.weekStart, { manpower: nextRows })
  }

  function updateDay(rowIdx: number, dayIdx: number, raw: string) {
    const clean = raw.replace(/[^\d]/g, '')
    const val = clean === '' ? null : Math.min(999, Number(clean))
    setRows((prev) =>
      prev.map((r, i) => {
        if (i !== rowIdx || r.days[dayIdx] === val) return r
        const days = [...r.days] as ManpowerDays
        days[dayIdx] = val
        return { ...r, days }
      }),
    )
  }

  /** Shift+↑/↓: ±1 without leaving the cell. N/A starts from 0 (so ↑ gives 1, ↓ gives 0). */
  function nudgeDay(rowIdx: number, dayIdx: number, delta: number) {
    setRows((prev) =>
      prev.map((r, i) => {
        if (i !== rowIdx) return r
        const current = r.days[dayIdx]
        const next = Math.max(0, Math.min(999, (current ?? 0) + delta))
        if (current === next) return r
        const days = [...r.days] as ManpowerDays
        days[dayIdx] = next
        return { ...r, days }
      }),
    )
  }

  function commitRows() {
    if (rows === persistedRef.current) return
    if (manpowerRowsEqual(rows, week.manpower)) return
    persistedRef.current = rows
    void onSaveWeek(week.weekStart, { manpower: rows })
  }

  function updateField(rowIdx: number, key: 'trade' | 'remark', value: string) {
    setRows((prev) => prev.map((r, i) => (i === rowIdx ? { ...r, [key]: value } : r)))
  }

  /** Moves one trade row and persists the new order (rows order is what the workbook exports). */
  function moveRowTo(from: number, to: number): boolean {
    if (from === to || from < 0 || to < 0 || from >= rows.length || to >= rows.length) return false
    const moved = rows[from]
    if (!moved) return false
    const previousSnapshot = cloneRows(rows)
    persist(arrayMove(rows, from, to))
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
    requestAnimationFrame(() => {
      if (dayIdx === null) focusTrade(to)
      else focusDay(to, dayIdx)
    })
  }

  function handleDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return
    const from = rows.findIndex((r) => r.id === active.id)
    const to = rows.findIndex((r) => r.id === over.id)
    if (from < 0 || to < 0) return
    moveRowTo(from, to)
  }

  function addTradeRow() {
    const id = `mp-${Date.now().toString(36)}`
    const next: ManpowerRow = {
      id,
      trade: 'New trade',
      type: 'Direct',
      days: [0, 0, 0, 0, 0, 0, 0],
      remark: '',
    }
    const nextIdx = rows.length
    persist([...rows, next])
    requestAnimationFrame(() => {
      const el = tableRef.current?.querySelector<HTMLInputElement>(`input[data-mp-trade="${nextIdx}"]`)
      if (el) {
        el.focus()
        el.select()
      }
    })
  }

  function removeTradeRow(rowIdx: number) {
    const removed = rows[rowIdx]
    if (!removed) return
    const previousSnapshot = cloneRows(rows)
    const next = rows.filter((_, i) => i !== rowIdx)
    persist(next)
    useWorkspaceUI.getState().notify(
      `Removed "${removed.trade || 'trade'}" from ${reportLabel}`,
      () => persist(previousSnapshot),
    )
  }

  function copyPreviousWeek() {
    if (!prevWeek || prevWeek.manpower.length === 0) return
    const previousSnapshot = cloneRows(rows)
    const copied = cloneRows(prevWeek.manpower)
    persist(copied)
    useWorkspaceUI.getState().notify(
      `Copied ${prevWeek.reportNo} counts to ${reportLabel}`,
      () => persist(previousSnapshot),
    )
  }

  async function importFromTelegram() {
    const targetWeekStart = week.weekStart
    const requestId = ++telegramReqRef.current
    setTelegramLoading(true)
    try {
      const { messages } = await fetchTelegramManpower(targetWeekStart, addDays(targetWeekStart, 6))
      if (telegramReqRef.current !== requestId || activeRef.current.weekStart !== targetWeekStart) return
      const reports = parseManpowerMessages(messages)
      const currentRows = activeRef.current.rows
      const result = reports.length > 0 ? applyTelegramManpower(currentRows, reports, targetWeekStart) : null
      if (!result || result.applied.length === 0) {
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
      persist(result.rows)
      useWorkspaceUI.getState().notify(message, () => persist(previousSnapshot))
    } catch (err) {
      if (telegramReqRef.current !== requestId || activeRef.current.weekStart !== targetWeekStart) return
      useWorkspaceUI.getState().notify(err instanceof Error ? err.message : 'Could not read Telegram manpower')
    } finally {
      if (telegramReqRef.current === requestId) setTelegramLoading(false)
    }
  }

  function confirmResetAll() {
    const previousSnapshot = cloneRows(rows)
    const cleared = rows.map((r) => ({
      ...r,
      days: [0, 0, 0, 0, 0, 0, 0] as ManpowerDays,
      remark: '',
    }))
    setResetOpen(false)
    persist(cleared)
    useWorkspaceUI.getState().notify(
      `Cleared manpower for ${reportLabel}`,
      () => persist(previousSnapshot),
    )
  }

  function focusDay(rowIdx: number, dayIdx: number) {
    const el = tableRef.current?.querySelector<HTMLInputElement>(`input[data-mp-cell="${rowIdx}:${dayIdx}"]`)
    if (el) {
      el.focus()
      el.select()
    }
  }

  function focusTrade(rowIdx: number) {
    const el = tableRef.current?.querySelector<HTMLInputElement>(`input[data-mp-trade="${rowIdx}"]`)
    if (el) {
      el.focus()
      el.select()
    }
  }

  const handlersRef = useRef<RowHandlers>({
    updateField,
    updateDay,
    nudgeDay,
    commitRows,
    focusDay,
    removeTradeRow,
    moveRow,
  })
  useLayoutEffect(() => {
    handlersRef.current = { updateField, updateDay, nudgeDay, commitRows, focusDay, removeTradeRow, moveRow }
  })

  return (
    <div className="nbc-overview site-view">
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
              className="site-pill-btn site-telegram-btn"
              disabled={telegramLoading}
              aria-busy={telegramLoading || undefined}
              onClick={() => void importFromTelegram()}
              title="Read the foreman's daily manpower reports from Telegram"
            >
              {telegramLoading ? (
                <LoaderCircle size={13} className="site-telegram-spin" aria-hidden="true" />
              ) : (
                <RefreshCw size={13} aria-hidden="true" />
              )}
              <span aria-live="polite">{telegramLoading ? 'Reading Telegram…' : 'Telegram'}</span>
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
                  {dayMeta[idx]?.label ?? ''}
                </span>
              </div>
            )
          })}
        </div>
      </section>

      {/* Editable Sun–Sat Manpower Table */}
      <div className="site-mp-table-stack">
        <section className="nbc-wbs-scroll" aria-label="Manpower headcount table">
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
            <table ref={tableRef} className="site-mp-table">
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
                    {rows.map((row, rowIdx) => (
                      <ManpowerTableRow
                        key={row.id}
                        row={row}
                        rowIdx={rowIdx}
                        rowTotal={stats.rowTotals[rowIdx] ?? 0}
                        dayMeta={dayMeta}
                        handlersRef={handlersRef}
                      />
                    ))}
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
          ↑↓←→ move · Shift+↑↓ ±1 · Alt+↑↓ reorder row · clear a cell for N/A
        </p>
      </div>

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
