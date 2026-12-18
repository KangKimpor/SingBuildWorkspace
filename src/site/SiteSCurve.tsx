import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { addDays, weekLabel } from '@/nbc/submissions'
import { percent } from '@/nbc/format'
import { formatPctInput, parseSitePercent, sortWeeks } from './calc'
import type { SiteWeek } from './types'

const H = 248
const LEFT = 10
const RIGHT = 46
const TOP = 30
const BASE = 216
const PLOT = BASE - TOP
const AXIS_Y = BASE + 18

type Pt = [number, number]

function smoothPath(p: Pt[]): string {
  const n = p.length
  if (n === 0) return ''
  if (n === 1) return `M${p[0]![0]},${p[0]![1]}`
  const dx: number[] = []
  const m: number[] = []
  const t: number[] = Array.from({ length: n }, () => 0)
  for (let i = 0; i < n - 1; i++) {
    dx[i] = p[i + 1]![0] - p[i]![0]
    m[i] = dx[i] ? (p[i + 1]![1] - p[i]![1]) / dx[i]! : 0
  }
  t[0] = m[0]!
  t[n - 1] = m[n - 2]!
  for (let i = 1; i < n - 1; i++) {
    const a = m[i - 1]!
    const b = m[i]!
    t[i] = a * b <= 0 ? 0 : (3 * (dx[i - 1]! + dx[i]!)) / ((2 * dx[i]! + dx[i - 1]!) / a + (dx[i]! + 2 * dx[i - 1]!) / b)
  }
  let d = `M${p[0]![0]},${p[0]![1]}`
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i]! / 3
    d += `C${p[i]![0] + h},${p[i]![1] + t[i]! * h} ${p[i + 1]![0] - h},${p[i + 1]![1] - t[i + 1]! * h} ${p[i + 1]![0]},${p[i + 1]![1]}`
  }
  return d
}

const shortDate = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`))

function PlannedCell({
  weekStart,
  value,
  onSave,
}: {
  weekStart: string
  value: number | null
  onSave: (weekStart: string, next: number | null) => void
}) {
  const [text, setText] = useState(() => formatPctInput(value))
  useEffect(() => {
    setText(formatPctInput(value))
  }, [value])

  function commit() {
    const parsed = parseSitePercent(text)
    if (parsed.error && parsed.value === null) {
      setText(formatPctInput(value))
      return
    }
    if (parsed.value === value || (parsed.value !== null && value !== null && Math.abs(parsed.value - value) < 1e-6)) {
      setText(formatPctInput(value))
      return
    }
    onSave(weekStart, parsed.value)
  }

  return (
    <input
      className="site-scurve-plan-input"
      type="text"
      inputMode="decimal"
      aria-label={`Planned progress % for week of ${weekStart}`}
      placeholder="TBC"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur()
        if (e.key === 'Escape') {
          setText(formatPctInput(value))
          ;(e.currentTarget as HTMLInputElement).blur()
        }
      }}
    />
  )
}

export function SiteSCurve({
  weeks,
  selectedWeekStart,
  onSelectWeek,
  onSavePlanned,
}: {
  weeks: readonly SiteWeek[]
  selectedWeekStart: string
  onSelectWeek: (weekStart: string) => void
  onSavePlanned: (weekStart: string, plannedPct: number | null) => void
}) {
  const [view, setView] = useState<'chart' | 'table'>('chart')
  const [hovered, setHovered] = useState<number | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(820)
  const gradId = useId()

  useEffect(() => {
    const el = box.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const obs = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.max(300, Math.round(entry.contentRect.width)))
    })
    obs.observe(el)
    return () => obs.disconnect()
  }, [view])

  const sorted = useMemo(() => sortWeeks(weeks), [weeks])
  const records = useMemo(() => {
    return sorted.map((w, idx) => {
      const actual = w.actualPct ?? 0
      const prevActual = idx > 0 ? (sorted[idx - 1]!.actualPct ?? 0) : 0
      const weekly = actual - prevActual
      const variance = w.plannedPct !== null ? actual - w.plannedPct : null
      return {
        week: w,
        weekEnd: addDays(w.weekStart, 6),
        actual,
        weekly,
        planned: w.plannedPct,
        variance,
      }
    })
  }, [sorted])

  const hasPlan = records.some((r) => r.planned !== null)
  const maxVal = useMemo(() => {
    let m = 0.2
    for (const r of records) {
      if (r.actual > m) m = r.actual
      if (r.planned !== null && r.planned > m) m = r.planned
    }
    if (m <= 0.25) return 0.25
    if (m <= 0.5) return 0.5
    if (m <= 0.75) return 0.75
    return 1
  }, [records])

  const plotW = width - LEFT - RIGHT
  const xAt = (index: number) => {
    if (records.length <= 1) return LEFT + plotW / 2
    return LEFT + (plotW * index) / (records.length - 1)
  }
  const yAt = (val: number) => BASE - (Math.min(maxVal, Math.max(0, val)) / maxVal) * PLOT

  const actualPts = records.map((r, i) => ({ ...r, cx: xAt(i), cy: yAt(r.actual) }))
  const plannedPts: Pt[] = records
    .map((r, i) => (r.planned !== null ? ([xAt(i), yAt(r.planned)] as Pt) : null))
    .filter((p): p is Pt => p !== null)

  const activePoint = hovered !== null ? actualPts[hovered] ?? null : null
  const lastPoint = actualPts.at(-1) ?? null
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * maxVal)

  return (
    <section className="nbc-panel nbc-trend site-scurve">
      <div className="row-between">
        <div>
          <h2>S-Curve & Weekly Record</h2>
          <p className="small muted">
            Cumulative actual progress across reporting weeks{hasPlan ? ' against planned baseline' : ' · enter planned % in Weekly Record once baseline is approved'}
          </p>
        </div>
        <div className="nbc-trend-tools">
          <ul className="nbc-legend" aria-label="Legend">
            <li><i data-line="actual" aria-hidden="true" />Actual</li>
            {hasPlan && <li><i data-line="plan" aria-hidden="true" />Planned</li>}
          </ul>
          <div className="nbc-trend-seg" role="group" aria-label="S-Curve view">
            <button type="button" aria-pressed={view === 'chart'} onClick={() => setView('chart')}>Chart</button>
            <button type="button" aria-pressed={view === 'table'} onClick={() => setView('table')}>Weekly Record</button>
          </div>
        </div>
      </div>

      {view === 'table' ? (
        <div className="table-scroll">
          <table className="site-scurve-table">
            <thead>
              <tr>
                <th scope="col">Week</th>
                <th scope="col">Reporting window</th>
                <th scope="col" data-num>Cum. actual %</th>
                <th scope="col" data-num>Weekly actual %</th>
                <th scope="col" data-num>Cum. planned %</th>
                <th scope="col" data-num>Variance</th>
              </tr>
            </thead>
            <tbody>
              {[...records].reverse().map((r) => (
                <tr key={r.week.weekStart} data-active={r.week.weekStart === selectedWeekStart}>
                  <th scope="row">
                    <button
                      type="button"
                      className="site-scurve-week-btn"
                      onClick={() => onSelectWeek(r.week.weekStart)}
                    >
                      {r.week.reportNo || `WK-${String(r.week.weekNo).padStart(2, '0')}`}
                    </button>
                  </th>
                  <td className="muted">{weekLabel(r.week.weekStart)}</td>
                  <td data-num style={{ fontWeight: 600 }}>{percent(r.actual)}</td>
                  <td data-num>
                    <span className="nbc-trend-change" data-sign={r.weekly > 1e-6 ? 'up' : r.weekly < -1e-6 ? 'down' : 'flat'}>
                      {r.weekly >= 0 ? '+' : ''}{percent(r.weekly)}
                    </span>
                  </td>
                  <td data-num>
                    <PlannedCell weekStart={r.week.weekStart} value={r.planned} onSave={onSavePlanned} />
                  </td>
                  <td data-num>
                    {r.variance === null ? (
                      <span className="muted">TBC</span>
                    ) : (
                      <span className="nbc-trend-change" data-sign={r.variance >= 0 ? 'up' : 'down'}>
                        {r.variance >= 0 ? '+' : ''}{percent(r.variance)}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div ref={box} className="nbc-trend-plot" onMouseLeave={() => setHovered(null)}>
          <svg
            width={width}
            height={H}
            viewBox={`0 0 ${width} ${H}`}
            role="img"
            aria-label={`S-Curve actual progress: ${records.map((r) => `${r.week.reportNo} ${percent(r.actual)}`).join(', ')}`}
          >
            <defs>
              <linearGradient id={gradId} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor="var(--ap-blue, var(--accent))" stopOpacity=".18" />
                <stop offset="0.55" stopColor="var(--ap-blue, var(--accent))" stopOpacity=".05" />
                <stop offset="1" stopColor="var(--ap-blue, var(--accent))" stopOpacity="0" />
              </linearGradient>
            </defs>

            {yTicks.map((val) => (
              <g key={val}>
                <line
                  x1={LEFT}
                  x2={LEFT + plotW}
                  y1={yAt(val)}
                  y2={yAt(val)}
                  stroke="currentColor"
                  strokeOpacity={val === 0 ? 0.14 : 0.08}
                  strokeDasharray={val === 0 ? undefined : '2 4'}
                />
                <text x={width} y={yAt(val) + 4} textAnchor="end" className="nbc-trend-axis">
                  {Math.round(val * 100)}%
                </text>
              </g>
            ))}

            {actualPts.map((p, i) => {
              const showLabel = actualPts.length <= 10 || i === 0 || i === actualPts.length - 1 || i % Math.ceil(actualPts.length / 8) === 0
              return showLabel ? (
                <text key={p.week.weekStart} x={p.cx} y={AXIS_Y} textAnchor="middle" className="nbc-trend-axis">
                  {p.week.reportNo || `W${p.week.weekNo}`} ({shortDate(p.weekEnd)})
                </text>
              ) : null
            })}

            {plannedPts.length > 1 && (
              <path
                d={smoothPath(plannedPts)}
                fill="none"
                stroke="currentColor"
                strokeOpacity=".45"
                strokeWidth="1.75"
                strokeDasharray="4 4"
                strokeLinecap="round"
              />
            )}

            {actualPts.length > 1 && (
              <>
                <path
                  d={`${smoothPath(actualPts.map((p) => [p.cx, p.cy]))}L${actualPts.at(-1)!.cx},${BASE}L${actualPts[0]!.cx},${BASE}Z`}
                  fill={`url(#${gradId})`}
                />
                <path
                  d={smoothPath(actualPts.map((p) => [p.cx, p.cy]))}
                  fill="none"
                  stroke="var(--ap-blue, var(--accent))"
                  strokeWidth="2.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </>
            )}

            {activePoint && (
              <line
                x1={activePoint.cx}
                x2={activePoint.cx}
                y1={TOP}
                y2={BASE}
                stroke="var(--ap-blue, var(--accent))"
                strokeOpacity=".28"
                strokeWidth="1.25"
                strokeDasharray="2 3"
              />
            )}

            {actualPts.map((p, i) => {
              const emphasized = hovered !== null ? i === hovered : p.week.weekStart === selectedWeekStart || i === actualPts.length - 1
              return (
                <g key={p.week.weekStart}>
                  <rect
                    x={Math.max(LEFT, p.cx - Math.max(24, plotW / Math.max(2, actualPts.length * 2)))}
                    y={TOP - 10}
                    width={Math.max(48, plotW / Math.max(1, actualPts.length))}
                    height={PLOT + 20}
                    fill="transparent"
                    style={{ cursor: 'pointer' }}
                    onMouseEnter={() => setHovered(i)}
                    onClick={() => onSelectWeek(p.week.weekStart)}
                  />
                  {emphasized && <circle cx={p.cx} cy={p.cy} r="9.5" fill="var(--ap-blue, var(--accent))" fillOpacity=".14" pointerEvents="none" />}
                  <circle
                    cx={p.cx}
                    cy={p.cy}
                    r={emphasized ? 5 : 3.75}
                    fill="var(--bg-canvas)"
                    stroke="var(--ap-blue, var(--accent))"
                    strokeWidth={emphasized ? 2.75 : 2.25}
                    pointerEvents="none"
                  >
                    <title>{`${p.week.reportNo} (${weekLabel(p.week.weekStart)}): ${percent(p.actual)}`}</title>
                  </circle>
                </g>
              )
            })}

            {lastPoint && hovered === null && (
              <g>
                <rect
                  x={Math.min(Math.max(LEFT, lastPoint.cx - 32), width - 68)}
                  y={Math.max(4, lastPoint.cy - 36)}
                  width="64"
                  height="22"
                  rx="11"
                  fill="var(--ap-label, var(--text-primary))"
                />
                <text
                  x={Math.min(Math.max(LEFT + 32, lastPoint.cx), width - 36)}
                  y={Math.max(19, lastPoint.cy - 21)}
                  textAnchor="middle"
                  className="nbc-trend-chip"
                  fill="var(--bg-canvas)"
                >
                  {percent(lastPoint.actual)}
                </text>
              </g>
            )}
          </svg>

          {activePoint && (
            <div
              className="nbc-trend-tip"
              data-placement={activePoint.cy < 86 ? 'below' : 'above'}
              style={{
                translate: `${Math.min(Math.max(activePoint.cx, 92), Math.max(92, width - 92))}px ${activePoint.cy < 86 ? activePoint.cy + 16 : activePoint.cy - 14}px`,
              }}
              aria-hidden="true"
            >
              <span className="nbc-trend-tip-week">
                {activePoint.week.reportNo} · {weekLabel(activePoint.week.weekStart)}
              </span>
              <div className="nbc-trend-tip-row">
                <span className="nbc-trend-tip-dot" data-series="actual" />
                <strong className="nbc-trend-tip-pct">{percent(activePoint.actual)}</strong>
                <span className="nbc-trend-tip-delta" data-sign={activePoint.weekly > 1e-6 ? 'up' : activePoint.weekly < -1e-6 ? 'down' : 'flat'}>
                  {activePoint.weekly >= 0 ? '+' : ''}{percent(activePoint.weekly)}
                </span>
              </div>
              {activePoint.planned !== null && (
                <div className="nbc-trend-tip-plan">
                  <span className="nbc-trend-tip-dot" data-series="plan" />
                  <span>Plan {percent(activePoint.planned)}</span>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
