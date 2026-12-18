import * as Dialog from '@radix-ui/react-dialog'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Copy, LoaderCircle, Plus, RefreshCw, RotateCcw, Trash2, X } from '@/components/icons'
import { addDays, weekLabel } from '@/nbc/submissions'
import { useWorkspaceUI } from '@/shell/workspace'
import { calcManpower, formatShortDay, previousWeekOf } from './calc'
import { applyTelegramManpower, parseManpowerMessages } from './telegramManpower'
import { fetchTelegramManpower } from './telegramApi'
import type { ManpowerRow, SiteWeek, SiteWeekPatch } from './types'
import '@/nbc/export/export.css'
import './siteTelegram.css'

const dayMonthFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
function dayMonthLabel(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`)
  return Number.isFinite(+d) ? dayMonthFmt.format(d) : iso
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
      if (x.days[d] !== y.days[d]) return false
    }
  }
  return true
}

type RowHandlers = {
  updateField: (rowIdx: number, key: 'trade' | 'remark', value: string) => void
  updateDay: (rowIdx: number, dayIdx: number, raw: string) => void
  commitRows: () => void
  focusDay: (rowIdx: number, dayIdx: number) => void
  removeTradeRow: (rowIdx: number) => void
}

const ManpowerTableRow = memo(function ManpowerTableRow({
  row,
  rowIdx,
  rowTotal,
  dayLabels,
  handlersRef,
}: {
  row: ManpowerRow
  rowIdx: number
  rowTotal: number
  dayLabels: readonly string[]
  handlersRef: React.RefObject<RowHandlers>
}) {
  return (
    <tr>
      <td>
        <input
          className="site-mp-trade-input"
          data-mp-trade={rowIdx}
          aria-label={`Trade name row ${rowIdx + 1}`}
          value={row.trade}
          onChange={(e) => handlersRef.current.updateField(rowIdx, 'trade', e.target.value)}
          onBlur={() => handlersRef.current.commitRows()}
        />
      </td>
      {row.days.map((count, dayIdx) => (
        <td key={dayIdx} style={{ textAlign: 'center' }}>
          <input
            className="site-mp-day-input"
            data-mp-cell={`${rowIdx}:${dayIdx}`}
            data-zero={count === 0 ? 'true' : undefined}
            type="text"
            inputMode="numeric"
            aria-label={`${row.trade} headcount ${dayLabels[dayIdx]}`}
            value={String(count)}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => handlersRef.current.updateDay(rowIdx, dayIdx, e.target.value)}
            onBlur={() => handlersRef.current.commitRows()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === 'ArrowDown') {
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
      ))}
      <td className="site-mp-total-cell" data-zero={rowTotal === 0 ? 'true' : undefined}>
        {rowTotal}
      </td>
      <td>
        <input
          className="site-mp-remark-input"
          aria-label={`Remark for ${row.trade}`}
          placeholder="—"
          value={row.remark}
          onChange={(e) => handlersRef.current.updateField(rowIdx, 'remark', e.target.value)}
          onBlur={() => handlersRef.current.commitRows()}
        />
      </td>
      <td>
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
  const activeRef = useRef({ weekStart: week.weekStart, rows })
  const prevWeek = useMemo(() => previousWeekOf(weeks, week.weekStart), [weeks, week.weekStart])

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
  const hasAnyValues = useMemo(
    () => rows.some((r) => r.days.some((d) => d > 0) || r.remark.trim() !== ''),
    [rows],
  )
  const reportLabel = week.reportNo || `WK-${String(week.weekNo).padStart(2, '0')}`

  function persist(nextRows: ManpowerRow[]) {
    setRows(nextRows)
    void onSaveWeek(week.weekStart, { manpower: nextRows })
  }

  function updateDay(rowIdx: number, dayIdx: number, raw: string) {
    const clean = raw.replace(/[^\d]/g, '')
    const val = clean === '' ? 0 : Math.min(999, Number(clean))
    setRows((prev) =>
      prev.map((r, i) => {
        if (i !== rowIdx || r.days[dayIdx] === val) return r
        const days = [...r.days] as ManpowerRow['days']
        days[dayIdx] = val
        return { ...r, days }
      }),
    )
  }

  function commitRows() {
    if (manpowerRowsEqual(rows, week.manpower)) return
    void onSaveWeek(week.weekStart, { manpower: rows })
  }

  function updateField(rowIdx: number, key: 'trade' | 'remark', value: string) {
    setRows((prev) => prev.map((r, i) => (i === rowIdx ? { ...r, [key]: value } : r)))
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
    const previousSnapshot = rows.map((r) => ({ ...r, days: [...r.days] as ManpowerRow['days'] }))
    const next = rows.filter((_, i) => i !== rowIdx)
    persist(next)
    useWorkspaceUI.getState().notify(
      `Removed "${removed.trade || 'trade'}" from ${reportLabel}`,
      () => persist(previousSnapshot),
    )
  }

  function copyPreviousWeek() {
    if (!prevWeek || prevWeek.manpower.length === 0) return
    const previousSnapshot = rows.map((r) => ({ ...r, days: [...r.days] as ManpowerRow['days'] }))
    const copied = prevWeek.manpower.map((r) => ({
      ...r,
      days: [...r.days] as ManpowerRow['days'],
    }))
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
      const previousSnapshot = currentRows.map((r) => ({
        ...r,
        days: [...r.days] as ManpowerRow['days'],
      }))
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
    const previousSnapshot = rows.map((r) => ({ ...r, days: [...r.days] as ManpowerRow['days'] }))
    const cleared = rows.map((r) => ({
      ...r,
      days: [0, 0, 0, 0, 0, 0, 0] as ManpowerRow['days'],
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

  const handlersRef = useRef<RowHandlers>({
    updateField,
    updateDay,
    commitRows,
    focusDay,
    removeTradeRow,
  })
  useLayoutEffect(() => {
    handlersRef.current = { updateField, updateDay, commitRows, focusDay, removeTradeRow }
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
            {prevWeek && prevWeek.manpower.some((r) => r.days.some((d) => d > 0)) && (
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
            const isPeak = total > 0 && total === stats.peak.count
            const isZero = total === 0
            const ratio = isZero ? 0.055 : Math.max(0.11, total / maxDay)
            return (
              <div className="site-mp-bar-col" key={idx}>
                <span className="site-mp-bar-count" data-zero={isZero || undefined}>{total}</span>
                <div className="site-mp-bar-track">
                  <div
                    className="site-mp-bar-fill"
                    data-peak={isPeak || undefined}
                    data-zero={isZero || undefined}
                    style={{ transform: `scaleY(${ratio.toFixed(4)})` }}
                  />
                </div>
                <span className="site-mp-bar-day" data-peak={isPeak || undefined}>{stats.dayLabels[idx]}</span>
              </div>
            )
          })}
        </div>
      </section>

      {/* Editable Sun–Sat Manpower Table */}
      <section className="nbc-wbs-scroll" aria-label="Manpower headcount table">
        <table ref={tableRef} className="site-mp-table">
          <thead>
            <tr>
              <th scope="col">Trade / Company</th>
              {stats.dayLabels.map((lbl, idx) => {
                const isPeak = stats.dailyTotals[idx]! > 0 && stats.dailyTotals[idx] === stats.peak.count
                return (
                  <th scope="col" data-day data-peak={isPeak || undefined} key={idx} style={{ width: 68 }}>
                    {lbl}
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
                <td colSpan={11} style={{ textAlign: 'center', padding: 28 }} className="muted">
                  No trades in {reportLabel}. Click &ldquo;Add trade&rdquo; to add one.
                </td>
              </tr>
            ) : rows.map((row, rowIdx) => (
              <ManpowerTableRow
                key={row.id}
                row={row}
                rowIdx={rowIdx}
                rowTotal={stats.rowTotals[rowIdx] ?? 0}
                dayLabels={stats.dayLabels}
                handlersRef={handlersRef}
              />
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td>Total</td>
              {stats.dailyTotals.map((t, i) => (
                <td key={i}>{t}</td>
              ))}
              <td data-grand="true">{stats.totalManDays}</td>
              <td colSpan={2}><span className="sr-only">Total row</span></td>
            </tr>
          </tfoot>
        </table>
      </section>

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
