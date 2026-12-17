import { useEffect, useMemo, useRef, useState } from 'react'
import { Copy, Plus, Trash2 } from '@/components/icons'
import { weekLabel } from '@/nbc/submissions'
import { calcManpower, previousWeekOf } from './calc'
import { MANPOWER_TYPES } from './types'
import type { ManpowerRow, SiteWeek, SiteWeekPatch } from './types'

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
  const tableRef = useRef<HTMLTableElement>(null)
  const prevWeek = useMemo(() => previousWeekOf(weeks, week.weekStart), [weeks, week.weekStart])

  useEffect(() => {
    setRows(week.manpower)
  }, [week.manpower, week.weekStart])

  const stats = useMemo(() => calcManpower(rows, week.weekStart), [rows, week.weekStart])
  const maxDay = Math.max(1, ...stats.dailyTotals)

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
    const copied = prevWeek.manpower.map((r) => ({
      ...r,
      days: [...r.days] as ManpowerRow['days'],
    }))
    persist(copied)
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
          <span className="nbc-kpi-note small muted">{week.reportNo} · {weekLabel(week.weekStart)}</span>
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
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {prevWeek && prevWeek.manpower.some((r) => r.days.some((d) => d > 0)) && (
              <button type="button" className="btn-secondary" onClick={copyPreviousWeek}>
                <Copy size={13} aria-hidden="true" />
                Copy {prevWeek.reportNo} counts
              </button>
            )}
            <button type="button" className="btn-secondary" onClick={addTradeRow}>
              <Plus size={14} aria-hidden="true" />
              Add trade
            </button>
          </div>
        </div>

        <div className="site-mp-bars" aria-hidden="true">
          {stats.dailyTotals.map((total, idx) => (
            <div className="site-mp-bar-col" key={idx}>
              <span className="site-mp-bar-count">{total}</span>
              <div
                className="site-mp-bar-fill"
                data-peak={total > 0 && total === stats.peak.count ? 'true' : undefined}
                style={{ height: `${Math.max(4, Math.round((total / maxDay) * 68))}px` }}
              />
              <span className="site-mp-bar-day">{stats.dayLabels[idx]}</span>
            </div>
          ))}
        </div>

        <div className="site-mp-type-chips">
          {stats.byType.map((t) => (
            <span className="site-mp-type-chip" key={t.type}>
              <span>{t.type}</span>
              <strong>{t.total}</strong>
            </span>
          ))}
        </div>
      </section>

      {/* Editable Sun–Sat Manpower Table */}
      <section className="site-mp-table-wrap" aria-label="Manpower headcount table">
        <table ref={tableRef} className="site-mp-table">
          <thead>
            <tr>
              <th scope="col">Trade / Company</th>
              <th scope="col" style={{ width: 112 }}>Type</th>
              {stats.dayLabels.map((lbl, idx) => (
                <th scope="col" data-day key={idx} style={{ width: 72 }}>
                  {lbl}
                </th>
              ))}
              <th scope="col" data-num style={{ width: 72 }}>Total</th>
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
                  <select
                    className="site-mp-type-select"
                    aria-label={`Trade type for ${row.trade}`}
                    value={row.type}
                    onChange={(e) => updateField(rowIdx, 'type', e.target.value, true)}
                  >
                    {MANPOWER_TYPES.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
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
                <td className="site-mp-total-cell">{stats.rowTotals[rowIdx]}</td>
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
              <td colSpan={2}>TOTAL</td>
              {stats.dailyTotals.map((t, i) => (
                <td key={i}>{t}</td>
              ))}
              <td>{stats.totalManDays}</td>
              <td colSpan={2}><span className="sr-only">Total row</span></td>
            </tr>
          </tfoot>
        </table>
      </section>
    </div>
  )
}
