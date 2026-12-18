import { Fragment, memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ChevronDown, ChevronsDown, ChevronsUp, Maximize2, Minimize2, Search, X } from '@/components/icons'
import { ChangedChip } from '@/components/ChangedChip'
import { ChangedDot } from '@/components/ChangedDot'
import { percent } from '@/nbc/format'
import { calcOverall, formatPctInput, parseSitePercent, previousWeekOf } from './calc'
import type { ActivityCalc } from './calc'
import type { SiteTracker, SiteWeek, SiteWeekPatch } from './types'

const PercentInput = memo(function PercentInput({
  activity,
  allowBlank = false,
  rowIndex,
  onCommit,
  onNavigate,
}: {
  activity: ActivityCalc
  allowBlank?: boolean
  rowIndex: number
  onCommit: (id: string, value: number | null) => void
  onNavigate: (nextIndex: number) => void
}) {
  const [text, setText] = useState(() => formatPctInput(activity.curr))
  useEffect(() => {
    setText(formatPctInput(activity.curr))
  }, [activity.curr])

  function commit() {
    const parsed = parseSitePercent(text)
    if (parsed.error && parsed.value === null) {
      setText(formatPctInput(activity.curr))
      return
    }
    const finalVal = parsed.value === null && !allowBlank ? 0 : parsed.value
    const unchanged =
      finalVal === activity.curr ||
      (finalVal !== null && activity.curr !== null && Math.abs(finalVal - activity.curr) < 1e-6)
    if (unchanged) {
      setText(formatPctInput(activity.curr))
      return
    }
    onCommit(activity.id, finalVal)
  }

  return (
    <span className="site-pct-input-wrap">
      <input
        className="site-pct-input"
        data-site-pct-idx={rowIndex}
        data-done={activity.curr !== null && activity.curr >= 1 - 1e-9 ? 'true' : undefined}
        type="text"
        inputMode="decimal"
        aria-label={`${activity.name} accumulate percentage`}
        placeholder={allowBlank ? 'TBC' : '0'}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === 'ArrowDown') {
            e.preventDefault()
            commit()
            onNavigate(rowIndex + 1)
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            commit()
            onNavigate(rowIndex - 1)
          } else if (e.key === 'Escape') {
            setText(formatPctInput(activity.curr))
            e.currentTarget.blur()
          }
        }}
      />
      <span className="site-pct-suffix" aria-hidden="true">%</span>
    </span>
  )
})

function DeltaPill({ value }: { value: number }) {
  const sign = value > 1e-6 ? 'up' : value < -1e-6 ? 'down' : 'flat'
  if (sign === 'flat') return <span className="site-delta-pill" data-sign="flat">0%</span>
  return (
    <span className="site-delta-pill" data-sign={sign}>
      {value > 0 ? '+' : ''}{percent(value)}
    </span>
  )
}

export function SiteProgress({
  tracker,
  weeks,
  week,
  onSaveWeek,
}: {
  tracker: SiteTracker
  weeks: readonly SiteWeek[]
  week: SiteWeek
  onSaveWeek: (weekStart: string, patch: SiteWeekPatch) => Promise<void>
}) {
  const [params, setParams] = useSearchParams()
  const [query, setQuery] = useState('')
  const [onlyChanged, setOnlyChanged] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const searchRef = useRef<HTMLInputElement>(null)
  const tableRef = useRef<HTMLTableElement>(null)

  const prevWeek = useMemo(() => previousWeekOf(weeks, week.weekStart), [weeks, week.weekStart])
  const calc = useMemo(() => calcOverall(tracker.structure, tracker.info, week, prevWeek), [tracker, week, prevWeek])

  const floorParam = params.get('floor') ?? ''
  const deferredFloorParam = useDeferredValue(floorParam)
  const pressedFloor = calc.floors.find((f) => f.id === floorParam) ?? calc.floors[0]
  const selectedFloor = calc.floors.find((f) => f.id === deferredFloorParam) ?? calc.floors[0]

  useLayoutEffect(() => {
    const root = document.documentElement
    if (!expanded) return
    root.dataset.nbcExpanded = ''
    return () => { delete root.dataset.nbcExpanded }
  }, [expanded])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '/' && !(e.target instanceof HTMLElement && e.target.closest('input,textarea,select,[contenteditable=true]'))) {
        e.preventDefault()
        searchRef.current?.focus()
      }
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [])

  function pickFloor(id: string) {
    const next = new URLSearchParams(params)
    next.set('floor', id)
    setParams(next, { replace: true })
  }

  function toggleGroup(id: string) {
    setCollapsed((old) => {
      const next = new Set(old)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const deferredQuery = useDeferredValue(query)
  const q = deferredQuery.trim().toLowerCase()

  const filteredCategories = useMemo(() => {
    if (!selectedFloor) return []
    return selectedFloor.categories
      .map((cat) => {
        const catHit = q !== '' && cat.name.toLowerCase().includes(q)
        if (cat.subgroups.length > 0) {
          const subgroups = cat.subgroups
            .map((sub) => {
              const subHit = catHit || (q !== '' && sub.name.toLowerCase().includes(q))
              const activities = sub.activities.filter((a) => {
                if (onlyChanged && Math.abs(a.delta) <= 1e-6) return false
                if (!q || subHit) return true
                return a.name.toLowerCase().includes(q)
              })
              return { ...sub, activities }
            })
            .filter((s) => s.activities.length > 0)
          return { ...cat, subgroups }
        }
        const activities = cat.activities.filter((a) => {
          if (onlyChanged && Math.abs(a.delta) <= 1e-6) return false
          if (!q || catHit) return true
          return a.name.toLowerCase().includes(q)
        })
        return { ...cat, activities }
      })
      .filter((c) => c.subgroups.length > 0 || c.activities.length > 0)
  }, [selectedFloor, q, onlyChanged])

  const visibleLeafCount = useMemo(() => {
    let count = 0
    for (const c of filteredCategories) {
      count += c.activities.length
      for (const s of c.subgroups) count += s.activities.length
    }
    return count
  }, [filteredCategories])

  const allGroupIds = useMemo(() => {
    if (!selectedFloor) return []
    const ids: string[] = []
    for (const c of selectedFloor.categories) {
      ids.push(c.id)
      for (const s of c.subgroups) ids.push(s.id)
    }
    return ids
  }, [selectedFloor])

  const handleCommit = useCallback(
    (activityId: string, value: number | null) => {
      void onSaveWeek(week.weekStart, { progressPatch: { [activityId]: value } })
    },
    [onSaveWeek, week.weekStart],
  )

  const focusIndex = useCallback((nextIndex: number) => {
    const el = tableRef.current?.querySelector<HTMLInputElement>(`input[data-site-pct-idx="${nextIndex}"]`)
    if (el) {
      el.focus()
      el.select()
    }
  }, [])

  let runningLeafIdx = 0

  if (!selectedFloor) return null

  return (
    <section
      className="nbc-activities site-view site-progress-page"
      data-expanded={expanded || undefined}
      aria-label="Project progress by floor"
    >
      {/* Toolbar: Floor picker row + Filter/action row (D-148 recipe) */}
      <div className="nbc-filters">
        <div className="nbc-floor-row">
          <div className="nbc-seg" role="group" aria-label="Floor sheets">
            {calc.floors.map((fl) => {
              const active = fl.id === pressedFloor?.id
              return (
                <button
                  key={fl.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => pickFloor(fl.id)}
                >
                  <span>{fl.sheetName}</span>
                  <span className="nbc-count">{fl.tbc ? 'TBC' : percent(fl.curr, 1)}</span>
                  {fl.changedCount > 0 && (
                    <span className="nbc-seg-chg" title={`${fl.changedCount} changed this week`} />
                  )}
                </button>
              )
            })}
          </div>
        </div>

        <div className="nbc-filter-line">
          <label className="search-field">
            <Search size={15} aria-hidden="true" />
            <input
              ref={searchRef}
              aria-label="Search activities"
              placeholder="Search activities… (/)"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button type="button" className="ibtn" aria-label="Clear search" onClick={() => setQuery('')}>
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </label>

          <ChangedChip
            pressed={onlyChanged}
            count={selectedFloor.changedCount}
            onToggle={() => setOnlyChanged((v) => !v)}
          />

          {(query || onlyChanged) && (
            <button type="button" className="text-link" onClick={() => { setQuery(''); setOnlyChanged(false) }}>
              Clear filters
            </button>
          )}

          <div className="nbc-toolbar-actions">
            <button
              type="button"
              className="nbc-chip nbc-expand-editor"
              aria-label={expanded ? 'Collapse table' : 'Expand table'}
              aria-pressed={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? <Minimize2 size={15} aria-hidden="true" /> : <Maximize2 size={15} aria-hidden="true" />}
              <span className="nbc-expand-label">{expanded ? 'Collapse' : 'Expand'}</span>
            </button>
            <button
              type="button"
              className="ibtn"
              title="Collapse all categories"
              aria-label="Collapse all categories"
              onClick={() => setCollapsed(new Set(allGroupIds))}
            >
              <ChevronsUp size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="ibtn"
              title="Expand all categories"
              aria-label="Expand all categories"
              onClick={() => setCollapsed(new Set())}
            >
              <ChevronsDown size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {/* Compact Apple KPI strip for the active floor / stage */}
      <div className="site-floor-kpis" aria-label={`${selectedFloor.sheetName} summary`}>
        <div className="site-floor-kpi">
          <span className="site-floor-kpi-label">{selectedFloor.sheetName}</span>
          <div className="site-floor-kpi-val">
            <span>{selectedFloor.tbc ? 'TBC' : percent(selectedFloor.curr)}</span>
          </div>
          <progress
            className="site-floor-kpi-progress"
            max={1}
            value={Math.min(1, Math.max(0, selectedFloor.curr))}
            aria-label={`${selectedFloor.sheetName} completion`}
          />
        </div>
        <div className="site-floor-kpi">
          <span className="site-floor-kpi-label">Last week</span>
          <strong className="site-floor-kpi-val">
            {selectedFloor.tbc && selectedFloor.prev === 0 ? 'TBC' : percent(selectedFloor.prev)}
          </strong>
        </div>
        <div className="site-floor-kpi">
          <span className="site-floor-kpi-label">This week</span>
          <div className="site-floor-kpi-val">
            <DeltaPill value={selectedFloor.delta} />
          </div>
        </div>
        <div className="site-floor-kpi">
          <span className="site-floor-kpi-label">{selectedFloor.stage ? 'Overall share' : 'Weight sum'}</span>
          <strong className="site-floor-kpi-val">
            {selectedFloor.stage
              ? `${Math.round((selectedFloor.stage === 'design' ? tracker.info.stageWeights?.design ?? 0.05 : tracker.info.stageWeights?.handover ?? 0.05) * 100)}%`
              : `${Math.round(selectedFloor.weightSum * 100)}%`}
          </strong>
        </div>
        <div className="site-floor-kpi">
          <span className="site-floor-kpi-label">Activities</span>
          <strong className="site-floor-kpi-val">
            {selectedFloor.startedCount} / {selectedFloor.leafCount}
          </strong>
        </div>
      </div>

      {/* Floor activities table (shares .nbc-wbs-scroll chrome with Project Progress) */}
      <div className="nbc-wbs-scroll">
        <table ref={tableRef} className="site-progress-table">
          <thead>
            <tr>
              <th scope="col">Work Activities</th>
              <th scope="col" data-num style={{ width: 112 }}>Last Week</th>
              <th scope="col" data-num style={{ width: 112 }}>This Week</th>
              <th scope="col" data-num style={{ width: 136 }}>Accumulate</th>
              <th scope="col" data-num style={{ width: 88 }}>Weight</th>
            </tr>
          </thead>
          <tbody>
            {filteredCategories.length === 0 ? (
              <tr>
                <td colSpan={5} style={{ textAlign: 'center', padding: 32 }} className="muted">
                  No activities match these filters on {selectedFloor.sheetName}.
                </td>
              </tr>
            ) : (
              filteredCategories.map((cat) => {
                const catOpen = !collapsed.has(cat.id)
                return (
                  <Fragment key={cat.id}>
                    <tr data-kind="category" data-stage={cat.stage}>
                      <td>
                        <button
                          type="button"
                          className="site-cat-toggle"
                          aria-expanded={catOpen}
                          onClick={() => toggleGroup(cat.id)}
                        >
                          <ChevronDown size={14} aria-hidden="true" />
                          <span className="site-cat-pill">{cat.name}</span>
                          <span className="nbc-count">{cat.leafCount}</span>
                          {cat.stage && !selectedFloor.stage && (
                            <span className="site-stage-badge">
                              Overall {Math.round(cat.weight * 100)}%
                            </span>
                          )}
                        </button>
                      </td>
                      <td data-num data-prev>{cat.tbc && cat.prev === 0 ? 'TBC' : percent(cat.prev)}</td>
                      <td data-num><DeltaPill value={cat.delta} /></td>
                      <td data-num data-full={!cat.tbc && cat.curr >= 1 - 1e-9 ? 'true' : undefined}>
                        {cat.tbc ? 'TBC' : percent(cat.curr)}
                      </td>
                      <td data-num>{percent(cat.weight, 1)}</td>
                    </tr>

                    {catOpen && cat.subgroups.map((sub) => {
                      const subOpen = !collapsed.has(sub.id)
                      return (
                        <Fragment key={sub.id}>
                          <tr data-kind="subgroup">
                            <td className="site-sub-indent">
                              <button
                                type="button"
                                className="site-cat-toggle"
                                aria-expanded={subOpen}
                                onClick={() => toggleGroup(sub.id)}
                              >
                                <ChevronDown size={13} aria-hidden="true" />
                                <span className="site-cat-pill">{sub.name}</span>
                                <span className="nbc-count">{sub.activities.length}</span>
                              </button>
                            </td>
                            <td data-num data-prev>{percent(sub.prev)}</td>
                            <td data-num><DeltaPill value={sub.delta} /></td>
                            <td data-num data-full={sub.curr >= 1 - 1e-9 ? 'true' : undefined}>{percent(sub.curr)}</td>
                            <td data-num className="muted">—</td>
                          </tr>

                          {subOpen && sub.activities.map((a) => {
                            const idx = runningLeafIdx++
                            const changed = Math.abs(a.delta) > 1e-6
                            return (
                              <tr key={a.id} data-kind="leaf" data-changed={changed || undefined}>
                                <td className="site-leaf-indent-2">
                                  <span className="site-leaf-cell">{a.name}</span>
                                </td>
                                <td data-num data-prev>
                                  {a.prev === null ? '—' : percent(a.prev)}
                                </td>
                                <td data-num><DeltaPill value={a.delta} /></td>
                                <td className="site-pct-cell" data-num>
                                  <PercentInput
                                    activity={a}
                                    rowIndex={idx}
                                    onCommit={handleCommit}
                                    onNavigate={focusIndex}
                                  />
                                  {changed && (
                                    <ChangedDot previous={a.prev === null ? 'Blank' : percent(a.prev)} />
                                  )}
                                </td>
                                <td data-num className="muted">—</td>
                              </tr>
                            )
                          })}
                        </Fragment>
                      )
                    })}

                    {catOpen && cat.activities.map((a) => {
                      const idx = runningLeafIdx++
                      const changed = Math.abs(a.delta) > 1e-6
                      const allowBlank = cat.stage === 'design'
                      return (
                        <tr key={a.id} data-kind="leaf" data-changed={changed || undefined}>
                          <td className="site-leaf-indent">
                            <span className="site-leaf-cell">{a.name}</span>
                          </td>
                          <td data-num data-prev>
                            {a.prev === null ? 'TBC' : percent(a.prev)}
                          </td>
                          <td data-num><DeltaPill value={a.delta} /></td>
                          <td className="site-pct-cell" data-num>
                            <PercentInput
                              activity={a}
                              allowBlank={allowBlank}
                              rowIndex={idx}
                              onCommit={handleCommit}
                              onNavigate={focusIndex}
                            />
                            {changed && (
                              <ChangedDot previous={a.prev === null ? 'TBC' : percent(a.prev)} />
                            )}
                          </td>
                          <td data-num className="muted">—</td>
                        </tr>
                      )
                    })}
                  </Fragment>
                )
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Footer count + legend (matches NBC Project Progress .nbc-key-bar) */}
      <div className="nbc-key-bar">
        <span>
          Showing {visibleLeafCount} of {selectedFloor.leafCount} activities on {selectedFloor.sheetName}
        </span>
        <ul className="nbc-key">
          <li><i className="nbc-sw" data-kind="changed" aria-hidden="true" />Changed this week</li>
        </ul>
      </div>
    </section>
  )
}
