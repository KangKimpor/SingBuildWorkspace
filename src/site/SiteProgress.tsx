import './siteProgressUi.css'
import { Fragment, memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Check, ChevronDown, ChevronsDown, ChevronsUp, Maximize2, Minimize2, Search, SquarePen, X } from '@/components/icons'
import { ChangedChip } from '@/components/ChangedChip'
import { ChangedDot } from '@/components/ChangedDot'
import { percent } from '@/nbc/format'
import { weekLabel } from '@/nbc/submissions'
import { calcOverall, formatPctInput, parseSitePercent, previousWeekOf, sortWeeks } from './calc'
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
  const lastSentRef = useRef<number | null>(activity.curr)

  useEffect(() => {
    lastSentRef.current = activity.curr
    setText(formatPctInput(activity.curr))
  }, [activity.curr])

  function commitValue(finalVal: number | null) {
    const same =
      finalVal === lastSentRef.current ||
      (finalVal !== null && lastSentRef.current !== null && Math.abs(finalVal - lastSentRef.current) < 1e-6)
    if (same) {
      setText(formatPctInput(finalVal))
      return
    }
    lastSentRef.current = finalVal
    setText(formatPctInput(finalVal))
    onCommit(activity.id, finalVal)
  }

  function commit() {
    const parsed = parseSitePercent(text)
    if (parsed.error && parsed.value === null) {
      setText(formatPctInput(lastSentRef.current))
      return
    }
    const finalVal = parsed.value === null && !allowBlank ? 0 : parsed.value
    commitValue(finalVal)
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
          if (e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
            e.preventDefault()
            const parsed = parseSitePercent(text)
            const base = parsed.value !== null ? parsed.value : (activity.curr ?? 0)
            const step = e.key === 'ArrowUp' ? 0.05 : -0.05
            const next = Math.max(0, Math.min(1, Math.round((base + step) * 10000) / 10000))
            commitValue(next)
            return
          }
          if (e.key === 'Enter' || e.key === 'ArrowDown') {
            e.preventDefault()
            commit()
            onNavigate(rowIndex + 1)
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            commit()
            onNavigate(rowIndex - 1)
          } else if (e.key === 'Escape') {
            lastSentRef.current = activity.curr
            setText(formatPctInput(activity.curr))
            e.currentTarget.blur()
          }
        }}
      />
      <span className="site-pct-suffix" aria-hidden="true">%</span>
    </span>
  )
})

function AccumulateBar({
  value,
  tbc = false,
  blankText = '—',
}: {
  value: number | null
  tbc?: boolean
  blankText?: string
}) {
  const isBlank = tbc || value === null
  const clamped = isBlank ? 0 : Math.min(1, Math.max(0, value))
  const isDone = !isBlank && clamped >= 1 - 1e-9
  const tone = isBlank || clamped <= 1e-6 ? 'empty' : isDone ? 'done' : 'progress'
  const label = isBlank ? blankText : percent(value)

  return (
    <span className="site-acc-read" data-tone={tone}>
      <span className="site-pct-value" data-done={isDone ? 'true' : undefined}>
        {label}
      </span>
      <span className="site-acc-bar" aria-hidden="true">
        <span
          className="site-acc-bar-fill"
          data-tone={tone}
          style={{ transform: `scaleX(${clamped})` }}
        />
      </span>
    </span>
  )
}

function DeltaPill({ value }: { value: number }) {
  const sign = value > 1e-6 ? 'up' : value < -1e-6 ? 'down' : 'flat'
  if (sign === 'flat') return <span className="site-delta-pill" data-sign="flat">0%</span>
  return (
    <span className="site-delta-pill" data-sign={sign}>
      {value > 0 ? '+' : ''}{percent(value)}
    </span>
  )
}

/** `view` = Project Progress (read-only); `update` = Update Progress (inline percentage editing). */
export type SiteProgressMode = 'view' | 'update'

export function SiteProgress({
  mode = 'view',
  projectId,
  tracker,
  weeks,
  week,
  onSaveWeek,
}: {
  mode?: SiteProgressMode
  projectId?: string
  tracker: SiteTracker
  weeks: readonly SiteWeek[]
  week: SiteWeek
  onSaveWeek: (weekStart: string, patch: SiteWeekPatch) => Promise<void>
}) {
  const [params, setParams] = useSearchParams()
  const [query, setQuery] = useState('')
  const [onlyChanged, setOnlyChanged] = useState(false)
  const [onlyUnfinished, setOnlyUnfinished] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const searchRef = useRef<HTMLInputElement>(null)
  const tableRef = useRef<HTMLTableElement>(null)

  const latestWeek = useMemo(() => sortWeeks(weeks).at(-1), [weeks])
  const isPastWeek = Boolean(latestWeek && week.weekStart !== latestWeek.weekStart)
  const activeWeekRange = useMemo(() => weekLabel(week.weekStart), [week.weekStart])

  const prevWeek = useMemo(() => previousWeekOf(weeks, week.weekStart), [weeks, week.weekStart])
  const calc = useMemo(() => calcOverall(tracker.structure, tracker.info, week, prevWeek), [tracker, week, prevWeek])

  const floorParam = params.get('floor') ?? ''
  const weekParam = params.get('week') ?? ''
  const deferredFloorParam = useDeferredValue(floorParam)
  const pressedFloor = calc.floors.find((f) => f.id === floorParam) ?? calc.floors[0]
  const selectedFloor = calc.floors.find((f) => f.id === deferredFloorParam) ?? calc.floors[0]

  const updateHref = useMemo(() => {
    const pid = projectId ?? tracker.projectId
    const next = new URLSearchParams()
    if (floorParam) next.set('floor', floorParam)
    if (weekParam) next.set('week', weekParam)
    const qs = next.toString()
    return `/projects-progress/${pid}/update${qs ? `?${qs}` : ''}`
  }, [projectId, tracker.projectId, floorParam, weekParam])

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

  function clearFilters() {
    setQuery('')
    setOnlyChanged(false)
    setOnlyUnfinished(false)
  }

  const deferredQuery = useDeferredValue(query)
  const q = deferredQuery.trim().toLowerCase()
  const filterUnfinished = mode === 'update' && onlyUnfinished
  const hasFilters = Boolean(query || onlyChanged || filterUnfinished)

  const filteredCategories = useMemo(() => {
    if (!selectedFloor) return []
    const matchesActivity = (a: ActivityCalc, parentHit: boolean) => {
      if (onlyChanged && Math.abs(a.delta) <= 1e-6) return false
      if (filterUnfinished && a.curr !== null && a.curr >= 1 - 1e-9) return false
      if (!q || parentHit) return true
      return a.name.toLowerCase().includes(q)
    }
    return selectedFloor.categories
      .map((cat) => {
        const catHit = q !== '' && cat.name.toLowerCase().includes(q)
        if (cat.subgroups.length > 0) {
          const subgroups = cat.subgroups
            .map((sub) => {
              const subHit = catHit || (q !== '' && sub.name.toLowerCase().includes(q))
              const activities = sub.activities.filter((a) => matchesActivity(a, subHit))
              return { ...sub, activities }
            })
            .filter((s) => s.activities.length > 0)
          return { ...cat, subgroups }
        }
        const activities = cat.activities.filter((a) => matchesActivity(a, catHit))
        return { ...cat, activities }
      })
      .filter((c) => c.subgroups.length > 0 || c.activities.length > 0)
  }, [selectedFloor, q, onlyChanged, filterUnfinished])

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

  const unfinishedCount = Math.max(0, selectedFloor.leafCount - selectedFloor.completedCount)
  const emptyTitle =
    filterUnfinished && !q && !onlyChanged
      ? `All activities on ${selectedFloor.sheetName} are complete`
      : onlyChanged && !q && !filterUnfinished
        ? `No changes this week on ${selectedFloor.sheetName}`
        : 'No matching activities'

  return (
    <section
      className="nbc-activities site-view site-progress-page"
      data-mode={mode}
      data-expanded={expanded || undefined}
      aria-label={mode === 'update' ? 'Update progress by floor' : 'Project progress by floor'}
    >
      {/* Toolbar: Floor picker row + Filter/action row (D-148 recipe) */}
      <div className="nbc-filters">
        <div className="nbc-floor-row">
          <div className="site-floor-seg-scroll">
            <div className="nbc-seg" role="group" aria-label="Floor sheets">
              {calc.floors.map((fl) => {
                const active = fl.id === pressedFloor?.id
                const clamped = fl.tbc ? 0 : Math.min(1, Math.max(0, fl.curr))
                const tone = fl.tbc || clamped <= 1e-6 ? 'empty' : clamped >= 1 - 1e-9 ? 'done' : 'progress'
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
                    <span className="site-seg-track" aria-hidden="true">
                      <span
                        className="site-seg-fill"
                        data-tone={tone}
                        style={{ transform: `scaleX(${clamped})` }}
                      />
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          {mode === 'view' && (
            <Link to={updateHref} className="site-update-link">
              <SquarePen size={14} aria-hidden="true" />
              <span>Update progress</span>
            </Link>
          )}
        </div>

        <div className="nbc-filter-line">
          <label className="search-field">
            <Search size={15} aria-hidden="true" />
            <input
              ref={searchRef}
              type="search"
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

          {mode === 'update' && (
            <button
              type="button"
              className="nbc-chip site-unfinished-chip"
              aria-pressed={onlyUnfinished}
              onClick={() => setOnlyUnfinished((v) => !v)}
            >
              <span>Unfinished only</span>
              <span className="site-chip-count" aria-hidden="true">{unfinishedCount}</span>
            </button>
          )}

          {hasFilters && (
            <button type="button" className="text-link" onClick={clearFilters}>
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
            data-done={!selectedFloor.tbc && selectedFloor.curr >= 1 - 1e-9 ? 'true' : undefined}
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

      {mode === 'view' && (
        <p className="site-view-lede">
          Read-only view. Make changes in Update Progress.
        </p>
      )}

      {mode === 'update' && (
        <div
          className="site-update-strip"
          data-tone={isPastWeek ? 'past' : 'latest'}
          role="region"
          aria-label="Active editing week"
        >
          <span className="site-update-strip-icon" aria-hidden="true">
            <SquarePen size={15} strokeWidth={2.1} />
          </span>
          <div className="site-update-strip-main">
            <div className="site-update-strip-title">
              <strong className="site-update-strip-week">
                Updating {week.reportNo} · {activeWeekRange}
              </strong>
              {isPastWeek && (
                <span className="site-update-strip-flag">Past week</span>
              )}
            </div>
            <span className="site-update-strip-sub">
              {isPastWeek
                ? 'Edits save to this past week, not the latest one.'
                : 'Every edit on this page saves to this week.'}
            </span>
          </div>
          <div className="site-update-strip-stat" aria-label={`${selectedFloor.changedCount} changed on ${selectedFloor.sheetName}`}>
            <strong>{selectedFloor.changedCount}</strong>
            <span>changed on {selectedFloor.sheetName}</span>
          </div>
          <div className="site-update-strip-keys" aria-hidden="true">
            <span className="site-update-key-group">
              <kbd>⇧</kbd><kbd>↑</kbd><kbd>↓</kbd>
              <span>±5%</span>
            </span>
            <span className="site-update-key-group">
              <kbd>↵</kbd>
              <span>Next</span>
            </span>
          </div>
        </div>
      )}

      {/* Floor activities table (shares .nbc-wbs-scroll chrome with Project Progress) */}
      <div className="nbc-wbs-scroll">
        <table ref={tableRef} className="site-progress-table">
          <thead>
            <tr>
              <th scope="col">Work Activities</th>
              <th scope="col" data-num style={{ width: 112 }}>Last Week</th>
              <th scope="col" data-num style={{ width: 112 }}>This Week</th>
              <th scope="col" data-num style={{ width: mode === 'update' ? 168 : 164 }}>Accumulate</th>
              <th scope="col" data-num style={{ width: 88 }}>Weight</th>
            </tr>
          </thead>
          <tbody>
            {filteredCategories.length === 0 ? (
              <tr>
                <td colSpan={5} className="site-empty-cell">
                  <div className="site-empty-state">
                    <p className="site-empty-title">{emptyTitle}</p>
                    <p className="site-empty-desc">
                      No activities match these filters on {selectedFloor.sheetName}.
                    </p>
                    {hasFilters && (
                      <button type="button" className="site-empty-clear" onClick={clearFilters}>
                        Clear filters
                      </button>
                    )}
                  </div>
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
                        {mode === 'view' ? (
                          <AccumulateBar value={cat.tbc ? null : cat.curr} tbc={cat.tbc} blankText="TBC" />
                        ) : (
                          cat.tbc ? 'TBC' : percent(cat.curr)
                        )}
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
                            <td data-num data-full={sub.curr >= 1 - 1e-9 ? 'true' : undefined}>
                              {mode === 'view' ? (
                                <AccumulateBar value={sub.curr} />
                              ) : (
                                percent(sub.curr)
                              )}
                            </td>
                            <td data-num className="muted">—</td>
                          </tr>

                          {subOpen && sub.activities.map((a) => {
                            const idx = runningLeafIdx++
                            const changed = Math.abs(a.delta) > 1e-6
                            const isDone = a.curr !== null && a.curr >= 1 - 1e-9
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
                                  {mode === 'update' ? (
                                    <span className="site-pct-edit-group">
                                      <span className="site-mark-done-slot">
                                        {!isDone && (
                                          <button
                                            type="button"
                                            className="site-mark-done-btn"
                                            aria-label={`Mark ${a.name} 100%`}
                                            title="Mark 100%"
                                            onClick={() => handleCommit(a.id, 1)}
                                          >
                                            <Check size={13} aria-hidden="true" />
                                          </button>
                                        )}
                                      </span>
                                      <PercentInput
                                        activity={a}
                                        rowIndex={idx}
                                        onCommit={handleCommit}
                                        onNavigate={focusIndex}
                                      />
                                    </span>
                                  ) : (
                                    <AccumulateBar value={a.curr} blankText="—" />
                                  )}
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
                      const isDone = a.curr !== null && a.curr >= 1 - 1e-9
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
                            {mode === 'update' ? (
                              <span className="site-pct-edit-group">
                                <span className="site-mark-done-slot">
                                  {!isDone && (
                                    <button
                                      type="button"
                                      className="site-mark-done-btn"
                                      aria-label={`Mark ${a.name} 100%`}
                                      title="Mark 100%"
                                      onClick={() => handleCommit(a.id, 1)}
                                    >
                                      <Check size={13} aria-hidden="true" />
                                    </button>
                                  )}
                                </span>
                                <PercentInput
                                  activity={a}
                                  allowBlank={allowBlank}
                                  rowIndex={idx}
                                  onCommit={handleCommit}
                                  onNavigate={focusIndex}
                                />
                              </span>
                            ) : (
                              <AccumulateBar value={a.curr} blankText="TBC" />
                            )}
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
          {' · '}
          <span className="site-footer-stat">
            {selectedFloor.completedCount} complete
          </span>
        </span>
        <ul className="nbc-key">
          <li><i className="nbc-sw" data-kind="changed" aria-hidden="true" />Changed this week</li>
        </ul>
      </div>
    </section>
  )
}
