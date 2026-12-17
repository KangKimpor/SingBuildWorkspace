import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Copy, Plus, RotateCcw, Trash2, X } from '@/components/icons'
import { GlassSelect } from '@/components/glass/GlassSelect'
import { weekLabel } from '@/nbc/submissions'
import { useWorkspaceUI } from '@/shell/workspace'
import { calcManpower, previousWeekOf } from './calc'
import { MANPOWER_TYPES } from './types'
import type { ManpowerRow, SiteWeek, SiteWeekPatch } from './types'
import '@/nbc/export/export.css'

const typeDot = (val: string) => <span className="site-mp-type-dot" data-type={val} aria-hidden="true" />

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
  const tableRef = useRef<HTMLTableElement>(null)
  const prevWeek = useMemo(() => previousWeekOf(weeks, week.weekStart), [weeks, week.weekStart])

  useEffect(() => {
    setRows(week.manpower)
  }, [week.manpower, week.weekStart])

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
    const nextRows = rows.map((r, i) => {
      if (i !== rowIdx) return r
      const days = [...r.days] as ManpowerRow['days']
      days[dayIdx] = val
      return { ...r, days }
    })
    setRows(nextRows)
  }

  function commitRows() {
    if (JSON.stringify(rows) === JSON.stringify(week.manpower)) return
    void onSaveWeek(week.weekStart, { manpower: rows })
  }

  function updateField<K extends 'trade' | 'type' | 'remark'>(rowIdx: number, key: K, value: string, immediate = false) {
    const nextRows = rows.map((r, i) => (i === rowIdx ? { ...r, [key]: value } : r))
    setRows(nextRows)
    if (immediate) void onSaveWeek(week.weekStart, { manpower: nextRows })
  }

  function addTradeRow() {
    const next: ManpowerRow = {
      id: `mp-${Date.now().toString(36)}`,
      trade: 'New trade',
      type: 'Direct',
      days: [0, 0, 0, 0, 0, 0, 0],
      remark: '',
    }
    persist([...rows, next])
  }

  function removeTradeRow(rowIdx: number) {
    const next = rows.filter((_, i) => i !== rowIdx)
    persist(next)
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

      {/* Daily headcount bar chart + breakdown by Type */}
      <section className="site-card" aria-label="Daily headcount overview">
        <div className="site-card-head">
          <div>
            <h2>Daily headcount — {weekLabel(week.weekStart)}</h2>
            <p>Total workers on site per day across SB Staff, Direct, MEP, and Sub-con.</p>
          </div>
          <div className="site-card-actions">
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
            return (
              <div className="site-mp-bar-col" key={idx}>
                <span className="site-mp-bar-count" data-zero={isZero || undefined}>{total}</span>
                <div className="site-mp-bar-track">
                  <div
                    className="site-mp-bar-fill"
                    data-peak={isPeak || undefined}
                    data-zero={isZero || undefined}
                    style={{ height: `${isZero ? 4 : Math.max(8, Math.round((total / maxDay) * 76))}px` }}
                  />
                </div>
                <span className="site-mp-bar-day" data-peak={isPeak || undefined}>{stats.dayLabels[idx]}</span>
              </div>
            )
          })}
        </div>

        <div className="site-mp-type-chips">
          {stats.byType.map((t) => (
            <span className="site-mp-type-chip" key={t.type}>
              {typeDot(t.type)}
              <span>{t.type}</span>
              <strong>{t.total}</strong>
            </span>
          ))}
        </div>
      </section>

      {/* Editable Sun–Sat Manpower Table (matches WbsTable .nbc-wbs-scroll chrome) */}
      <section className="nbc-wbs-scroll" aria-label="Manpower headcount table">
        <table ref={tableRef} className="site-mp-table">
          <thead>
            <tr>
              <th scope="col">Trade / Company</th>
              <th scope="col" style={{ width: 124 }}>Type</th>
              {stats.dayLabels.map((lbl, idx) => {
                const isPeak = stats.dailyTotals[idx]! > 0 && stats.dailyTotals[idx] === stats.peak.count
                return (
                  <th scope="col" data-day data-peak={isPeak || undefined} key={idx} style={{ width: 68 }}>
                    {lbl}
                  </th>
                )
              })}
              <th scope="col" data-num style={{ width: 70 }}>Total</th>
              <th scope="col" style={{ minWidth: 140 }}>Remark</th>
              <th scope="col" style={{ width: 38 }}><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIdx) => (
              <tr key={row.id}>
                <td>
                  <input
                    className="site-mp-trade-input"
                    aria-label={`Trade name row ${rowIdx + 1}`}
                    value={row.trade}
                    onChange={(e) => updateField(rowIdx, 'trade', e.target.value)}
                    onBlur={commitRows}
                  />
                </td>
                <td>
                  <GlassSelect
                    className="site-mp-type-select"
                    aria-label={`Trade type for ${row.trade}`}
                    value={row.type}
                    adornment={typeDot}
                    onChange={(e) => updateField(rowIdx, 'type', e.target.value, true)}
                  >
                    {MANPOWER_TYPES.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </GlassSelect>
                </td>
                {row.days.map((count, dayIdx) => (
                  <td key={dayIdx} style={{ textAlign: 'center' }}>
                    <input
                      className="site-mp-day-input"
                      data-mp-cell={`${rowIdx}:${dayIdx}`}
                      data-zero={count === 0 ? 'true' : undefined}
                      type="text"
                      inputMode="numeric"
                      aria-label={`${row.trade} headcount ${stats.dayLabels[dayIdx]}`}
                      value={String(count)}
                      onFocus={(e) => e.currentTarget.select()}
                      onChange={(e) => updateDay(rowIdx, dayIdx, e.target.value)}
                      onBlur={commitRows}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === 'ArrowDown') {
                          e.preventDefault()
                          commitRows()
                          focusDay(rowIdx + 1, dayIdx)
                        } else if (e.key === 'ArrowUp') {
                          e.preventDefault()
                          commitRows()
                          focusDay(rowIdx - 1, dayIdx)
                        } else if (e.key === 'ArrowRight' && e.currentTarget.selectionStart === e.currentTarget.value.length) {
                          e.preventDefault()
                          commitRows()
                          focusDay(rowIdx, dayIdx + 1)
                        } else if (e.key === 'ArrowLeft' && e.currentTarget.selectionStart === 0) {
                          e.preventDefault()
                          commitRows()
                          focusDay(rowIdx, dayIdx - 1)
                        }
                      }}
                    />
                  </td>
                ))}
                <td className="site-mp-total-cell" data-zero={stats.rowTotals[rowIdx] === 0 ? 'true' : undefined}>
                  {stats.rowTotals[rowIdx]}
                </td>
                <td>
                  <input
                    className="site-mp-remark-input"
                    aria-label={`Remark for ${row.trade}`}
                    placeholder="—"
                    value={row.remark}
                    onChange={(e) => updateField(rowIdx, 'remark', e.target.value)}
                    onBlur={commitRows}
                  />
                </td>
                <td>
                  {!row.excelRow && (
                    <button
                      type="button"
                      className="site-bullet-remove"
                      aria-label={`Remove ${row.trade}`}
                      onClick={() => removeTradeRow(rowIdx)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={2}>Total</td>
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
                  Sets all daily headcounts to 0 and clears remarks for {weekLabel(week.weekStart)}. Your trade rows and types will be kept.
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
