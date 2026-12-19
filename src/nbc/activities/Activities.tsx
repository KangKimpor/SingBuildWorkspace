import './activities.css'
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ChevronsDown, ChevronsUp, Maximize2, Minimize2, Search, X } from '@/components/icons'
import { ChangedChip } from '@/components/ChangedChip'
import { formatChangedWhen } from '@/components/ChangedDot'
import { GlassSelect } from '@/components/glass/GlassSelect'
import { useWorkspace } from '@/data'
import type { Task } from '@/data'
import { pendingCollectionIds, syncWorkspace } from '@/data/sync'
import { WbsTable } from '../ui/WbsTable'
import { buildWbsRows } from '../wbs-table'
import { issuesEnabled } from '../features'
import { calculate } from '../progress'
import { RoomMatrix } from '../ui/RoomMatrix'
import { TableFooter } from '../ui/TableFooter'
import { activityRootMap, floorPickerLabel, floorTabName, isRoomProject, roomFloors, visibleRoomRows } from '../rooms'
import type { RoomRow } from '../rooms'
import { percent } from '../format'
import { activityTags } from '../tags'
import { projectHandlers } from '../types'
import { groupHandlersMap } from '../handlers'
import { activityById } from '../submissions'
import type { NbcActivity } from '../types'
import { Avatar, HandlerChanged, HandlerMark } from '../ui/Avatar'
import { Issues } from './Issues'

const EMPTY_TASKS: Task[] = []

/** Handlers are shown in full; reassigning is not offered from this screen. */
function HandlerLabel({ a, groupHandlers }: { a: NbcActivity; groupHandlers: Map<string, string[]> }) {
  if (!a.editable) {
    const label = groupHandlers.get(a.id)?.join(', ') || 'Unassigned'
    return <span className="nbc-group-handlers" title={label}>{label}</span>
  }
  const label = a.handler || 'Unassigned'
  return <span className="nbc-handler" title={label}><Avatar name={label}/><span className="nbc-handler-text">{label}</span></span>
}

function RoomHandlerLabel({ names }: { names: string[] }) {
  const label = names.join(', ')
  if (names.length > 1) {
    return (
      <span className="nbc-handler nbc-handler-pair" title={label}>
        <span className="nbc-av-pair" aria-hidden="true">
          {names.map((name) => <Avatar key={name} name={name}/>)}
        </span>
        <span className="sr-only">{label}</span>
      </span>
    )
  }
  return <span className="nbc-handler" title={label}><Avatar name={label}/><span className="nbc-handler-text">{label}</span></span>
}

type Calculation = ReturnType<typeof calculate>
interface Rollups { /** Live and start-of-week roll-ups, when the caller already has them (NbcProject does). */ live?: Calculation; before?: Calculation }

function latestChange(items: NbcActivity[]) {
  let bestAt = ''
  let bestWho = ''
  for (const item of items) {
    const h = item.history.at(-1)
    const at = h?.at ?? item.updatedAt ?? ''
    const who = h?.handler || item.handler || (h?.editor && !h.editor.includes('@') && h.editor.length < 30 ? h.editor : '')
    if ((at && at > bestAt) || (!bestAt && who && !bestWho)) {
      if (at) bestAt = at
      if (who) bestWho = who
    }
  }
  return {
    who: bestWho || undefined,
    when: bestAt ? formatChangedWhen(bestAt) : undefined,
  }
}

function ActivityTable({ projectId, activities, baseline, controls, rollups }: { projectId: string; activities: NbcActivity[]; baseline: Map<string, number>; controls?: ReactNode; rollups?: Rollups }) {
  const [params, setParams] = useSearchParams(), [query, setQuery] = useState(''), [changed, setChanged] = useState(false)
  const roomMode = useMemo(() => isRoomProject(activities), [activities])
  const floors = useMemo(() => roomMode ? roomFloors(activities) : [], [activities, roomMode])
  const [floorId, setFloorId] = useState('')
  // "/" jumps to search, the same shortcut as Update Progress.
  const search = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === '/' && !(e.target instanceof HTMLElement && e.target.closest('input,textarea,select,[contenteditable=true]'))) { e.preventDefault(); search.current?.focus() } }
    addEventListener('keydown', key); return () => removeEventListener('keydown', key)
  }, [])
  // Phones fold the handler filter behind a button; a filter already in the URL keeps it open.
  const [filtersOpen, setFiltersOpen] = useState(() => !!params.get('handler'))
  // A link to one activity (?wbs=…) opens the floor or panel that holds it, unless a floor was picked since.
  const wbsParam = params.get('wbs') ?? ''
  const wbsFloor = useMemo(
    () => (wbsParam ? floors.find((f) => f.rows.some((r) => r.leaves.some((l) => l.wbs === wbsParam))) : undefined),
    [wbsParam, floors],
  )
  // Floor, area and trade come from parent rows when a room cell leaves them blank (BP02), so Overview links match.
  const tags = useMemo(() => activityTags(activities), [activities])
  const locationParam = params.get('location') ?? ''
  const linkFloor = wbsFloor ?? (locationParam ? floors.find((f) => tags.get(f.root.id)?.location === locationParam) : undefined)
  // A floor holds up to ~2,000 cells; deferring the switch lets the pressed button paint first.
  const shownFloorId = useDeferredValue(floorId)
  const floor = floors.find((f) => f.root.id === shownFloorId) ?? linkFloor ?? floors[0]
  const pressedFloor = floors.find((f) => f.root.id === floorId) ?? linkFloor ?? floors[0]
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => params.toString() || isRoomProject(activities) ? new Set() : new Set(activities.filter((a) => !a.editable && a.parentId).map((a) => a.id)))
  const syncKind = useWorkspace((s) => s.sync.kind)
  const tasks = useWorkspace((s) => (issuesEnabled ? s.tasks : EMPTY_TASKS))
  const pending = pendingCollectionIds('nbc_activities')
  const handler = params.get('handler') ?? '', area = params.get('area') ?? '', location = params.get('location') ?? '', trade = params.get('trade') ?? '', wbs = params.get('wbs') ?? ''
  const byId = useMemo(() => activityById(activities), [activities])
  const rootMap = useMemo(() => activityRootMap(activities), [activities])
  const groupHandlers = useMemo(() => groupHandlersMap(activities), [activities])
  const handlerOptions = useMemo(
    () => [...new Set([...projectHandlers(projectId), ...activities.filter((a) => a.editable).map((a) => a.handler || 'Unassigned')])],
    [projectId, activities],
  )
  const openTasksByActivity = useMemo(() => {
    if (!tasks.length) return null
    const counts = new Map<string, number>()
    for (const t of tasks) {
      if (t.nbcActivityId && !t.deletedAt && t.status !== 'Done') {
        counts.set(t.nbcActivityId, (counts.get(t.nbcActivityId) ?? 0) + 1)
      }
    }
    return counts
  }, [tasks])
  const live = useMemo(() => rollups?.live ?? calculate(activities), [rollups?.live, activities])
  const before = useMemo(() => rollups?.before ?? calculate(activities, baseline), [rollups?.before, activities, baseline])
  useEffect(() => { if (params.toString()) setCollapsed(new Set()) }, [params])

  const deferredQuery = useDeferredValue(query), q = deferredQuery.trim().toLowerCase()
  const leaf = useCallback((a: NbcActivity) => {
    const p = live.progress.get(a.id)!, b = before.progress.get(a.id)!
    if (handler && (a.handler || 'Unassigned') !== handler) return false
    if (area && tags.get(a.id)?.area !== area) return false
    if (location && tags.get(a.id)?.location !== location) return false
    if (trade && tags.get(a.id)?.trade !== trade) return false
    if (wbs && a.wbs !== wbs && !a.wbs.startsWith(`${wbs}.`)) return false
    if (changed && Math.abs(p - b) <= 1e-12) return false
    if (q) {
      let hit = false
      for (let n: NbcActivity | undefined = a; n; n = n.parentId ? byId.get(n.parentId) : undefined) {
        if (`${n.wbs} ${n.name} ${n.description}`.toLowerCase().includes(q)) { hit = true; break }
      }
      if (!hit) return false
    }
    return true
  }, [live, before, handler, area, location, trade, wbs, changed, q, tags, byId])

  const rows = useMemo(
    () => (roomMode ? [] : buildWbsRows(activities, { leaf, collapsed, calculation: live })),
    [roomMode, activities, leaf, collapsed, live],
  )
  const wbsLeafCount = useMemo(() => {
    if (roomMode) return 0
    let total = 0
    for (const r of rows) if (!r.activity.parentId) total += r.leafCount
    return total
  }, [roomMode, rows])
  const { roomRows, roomTaskCount } = useMemo(() => {
    if (!roomMode || !floor) return { roomRows: [] as RoomRow[], roomTaskCount: 0 }
    const matched = new Set<string>()
    for (const r of floor.rows) if (r.task && r.leaves.some(leaf)) matched.add(r.activity.id)
    return { roomRows: visibleRoomRows(floor, (r) => matched.has(r.activity.id), collapsed), roomTaskCount: matched.size }
  }, [roomMode, floor, leaf, collapsed])

  // Single pass for moved count, changed floors, and moved handlers (O(N) instead of 3 scans + 11 × 15k).
  const { movedCount, changedFloors, movedHandlers } = useMemo(() => {
    let movedCount = 0
    const changedFloors = new Set<string>()
    const movedHandlers = new Set<string>()
    for (const a of activities) {
      if (!a.editable) continue
      if (Math.abs((live.progress.get(a.id) ?? 0) - (before.progress.get(a.id) ?? 0)) <= 1e-12) continue
      movedCount++
      movedHandlers.add(a.handler || 'Unassigned')
      if (roomMode) {
        const rootId = rootMap.get(a.id)
        if (rootId) changedFloors.add(rootId)
      }
    }
    return { movedCount, changedFloors, movedHandlers }
  }, [activities, live, before, roomMode, rootMap])

  const hasTable = roomMode ? !!floor : rows.length > 0
  useLayoutEffect(() => {
    const root = document.documentElement
    if (!hasTable) return
    root.dataset.nbcActivitiesTable = ''
    return () => { delete root.dataset.nbcActivitiesTable }
  }, [hasTable])

  const active = !!(q || handler || area || location || trade || wbs || changed)
  function filter(key: string, value: string) { setCollapsed(new Set()); const next = new URLSearchParams(params); if (value) next.set(key, value); else next.delete(key); setParams(next) }
  function clear() {
    const next = new URLSearchParams(params)
    for (const k of ['handler', 'area', 'location', 'trade', 'wbs']) next.delete(k)
    setParams(next)
    setQuery('')
    setChanged(false)
  }
  function toggle(id: string) { setCollapsed((old) => { const next = new Set(old); if (next.has(id)) next.delete(id); else next.add(id); return next }) }
  const selectFilters = handler ? 1 : 0
  const chips = (['area', 'location', 'trade', 'wbs'] as const).flatMap((key) => params.get(key) ? [{ key, label: params.get(key)! }] : [])

  return <section className="nbc-activities">
    <div className="nbc-filters">
      {floor && <div className="nbc-floor-row"><div className="nbc-seg" role="group" aria-label={floorPickerLabel(floors)}>{floors.map((f) => { const moved = changed && changedFloors.has(f.root.id)
        return <button key={f.root.id} aria-pressed={f.root.id === pressedFloor!.root.id} aria-label={moved ? `${f.root.name}, changed this week` : f.root.name} data-changed={moved || undefined} onClick={() => setFloorId(f.root.id)}>{floorTabName(f.root)}{moved && <span className="nbc-seg-chg" aria-hidden="true"/>}</button> })}</div></div>}
      <div className="nbc-filter-line">
      <label className="search-field"><Search size={16}/><input ref={search} aria-label="Search activity" placeholder="Search activity" value={query} onChange={(e) => { setQuery(e.target.value); setCollapsed(new Set()) }}/></label>
      <button className="nbc-chip nbc-filters-toggle" aria-expanded={filtersOpen} aria-controls="nbc-filter-selects" onClick={() => setFiltersOpen(!filtersOpen)}>Filters{selectFilters > 0 && <span className="nbc-filters-count">{selectFilters}</span>}</button>
      <div id="nbc-filter-selects" className="nbc-filter-selects" data-open={filtersOpen || undefined}>
      <GlassSelect aria-label="Assigned handler" adornment={(name) => <HandlerMark name={name}/>} suffix={(name) => changed && name && movedHandlers.has(name) ? <HandlerChanged/> : null} value={handler} onChange={(e) => filter('handler', e.target.value)}><option value="">All handlers</option>{handlerOptions.map((h) => <option key={h}>{h}</option>)}</GlassSelect>
      </div>
      <ChangedChip pressed={changed} count={movedCount} onToggle={() => setChanged(!changed)}/>
      {chips.map((c) => <button key={c.key} className="nbc-chip" aria-label={`Remove ${c.label} filter`} onClick={() => filter(c.key, '')}>{c.label}<X size={12}/></button>)}
      {active && <button className="text-link small" onClick={clear}>Clear filters</button>}
      <div className="nbc-toolbar-actions">
        {controls}
        <button className="ibtn" title="Expand all" aria-label="Expand all" onClick={() => setCollapsed(new Set())}><ChevronsDown size={16}/></button>
        <button className="ibtn" title="Collapse all" aria-label="Collapse all" onClick={() => setCollapsed(new Set(activities.filter((a) => !a.editable).map((a) => a.id)))}><ChevronsUp size={16}/></button>
      </div>
      </div>
    </div>
    {syncKind !== 'saved' && pending.size > 0 && <p className="small muted" role="status">{syncKind === 'error' ? <>Save failed · <button className="text-link" onClick={() => void syncWorkspace(false)}>Retry</button></> : `Pending sync · ${pending.size}`}</p>}
    {roomMode && floor
      ? <RoomMatrix floor={floor} rows={roomRows} rowSignature={(row) => {
          let sig = ''
          for (const [room, l] of row.cells) {
            const co = row.co.get(room)
            const lp = live.progress.get(l.id) ?? l.progress
            const lb = before.progress.get(l.id) ?? l.progress
            if (co) {
              const cp = live.progress.get(co.id) ?? co.progress
              const cb = before.progress.get(co.id) ?? co.progress
              const moved = Math.abs(lp - lb) > 1e-12 || Math.abs(cp - cb) > 1e-12
              sig += `|${Math.round(((lp + cp) / 2) * 100)}${lp === 1 && cp === 1 ? 'd' : ''}${moved ? `c${Math.round(((lb + cb) / 2) * 100)}` : ''}`
            } else {
              const moved = Math.abs(lp - lb) > 1e-12
              sig += `|${Math.round(lp * 100)}${lp === 1 ? 'd' : ''}${moved ? `c${Math.round(lb * 100)}` : ''}`
            }
          }
          return sig
        }} caption={`${floor.root.name} activities by room`} collapsed={collapsed} onToggle={toggle} progress={live.progress} previous={before.progress}
          cell={(l, _row, co) => percent(co ? ((live.progress.get(l.id) ?? l.progress) + (live.progress.get(co.id) ?? co.progress)) / 2 : (live.progress.get(l.id) ?? l.progress), 0)}
          cellAttrs={(l, co) => {
            const lp = live.progress.get(l.id) ?? l.progress
            const lb = before.progress.get(l.id) ?? l.progress
            const cp = co ? (live.progress.get(co.id) ?? co.progress) : 0
            const cb = co ? (before.progress.get(co.id) ?? co.progress) : 0
            const moved = co ? (Math.abs(lp - lb) > 1e-12 || Math.abs(cp - cb) > 1e-12) : Math.abs(lp - lb) > 1e-12
            const prev = moved ? percent(co ? (lb + cb) / 2 : lb, 0) : undefined
            const info = moved ? latestChange(co ? [l, co] : [l]) : undefined
            const done = co ? (lp === 1 && cp === 1) : lp === 1
            return { 'data-changed': moved ? 'true' : undefined, 'data-prev': prev, 'data-who': info?.who, 'data-when': info?.when, 'data-done': done ? 'true' : undefined }
          }}
          extra={[{ header: 'Handler', cell: (row) => {
            const names = [...new Set(row.leaves.map((l) => l.handler || 'Unassigned'))]
            return <RoomHandlerLabel names={names}/>
          } }]}/>
      : rows.length === 0
      ? <div className="quiet-empty">No activities match these filters.<button className="text-link" onClick={clear}>Clear filters</button></div>
      : <WbsTable virtual rows={rows} caption="Activities by WBS" collapsed={collapsed} onToggle={toggle}
          previous={(a) => before.progress.get(a.id) ?? 0}
          current={(row) => percent(row.progress)}
          remark={({ activity: a }) => <span className="muted">{a.remark || '—'}</span>}
          rowAttrs={({ activity: a }) => {
            const isChanged = a.editable && Math.abs((live.progress.get(a.id) ?? 0) - (before.progress.get(a.id) ?? 0)) > 1e-12
            const info = isChanged ? latestChange([a]) : undefined
            return { 'data-changed': isChanged ? 'true' : undefined, 'data-who': info?.who, 'data-when': info?.when }
          }}
          nameSuffix={openTasksByActivity ? ({ activity: a }) => { const open = openTasksByActivity.get(a.id) ?? 0; if (!open) return null; const label = `${open} issue${open > 1 ? 's' : ''}`; return issuesEnabled ? <Link className="nbc-pill" data-status="Issue" to={`/projects-progress/${projectId}/issues?wbs=${encodeURIComponent(a.wbs)}`} aria-label={`${open} open issues for ${a.wbs}`}>{label}</Link> : <span className="nbc-pill" data-status="Issue">{label}</span> } : undefined}
          extra={[{ header: 'Handler', cell: ({ activity: a }) => <><HandlerLabel a={a} groupHandlers={groupHandlers}/>{pending.has(a.id) && <span className="small muted"> · pending</span>}</> }]}/>}
    {(roomMode ? !!floor && roomTaskCount > 0 : rows.length > 0) && <TableFooter triangle={roomMode} count={roomMode ? roomTaskCount : wbsLeafCount} legend={roomMode ? (movedCount > 0 || changed ? ['changed', 'na'] : ['na']) : (movedCount > 0 || changed ? ['changed'] : [])}/>}
  </section>
}

export default function Activities({ projectId, activities, baseline, view, rollups }: { projectId: string; activities: NbcActivity[]; baseline: Map<string, number>; view: 'activities' | 'issues'; rollups?: Rollups }) {
  const [expanded, setExpanded] = useState(false)
  useLayoutEffect(() => {
    const root = document.documentElement
    if (!expanded || view === 'issues') return
    root.dataset.nbcExpanded = ''
    return () => { delete root.dataset.nbcExpanded }
  }, [expanded, view])
  if (view === 'issues') return <div className="nbc-activities-page"><Issues projectId={projectId} activities={activities} switcher={null}/></div>
  return <div className="nbc-activities-page" data-expanded={expanded}>
    <ActivityTable projectId={projectId} activities={activities} baseline={baseline} rollups={rollups} controls={
      <button className="nbc-chip nbc-expand-editor" aria-label={expanded ? 'Collapse editor' : 'Expand editor'} aria-pressed={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? <Minimize2 size={15} aria-hidden="true" /> : <Maximize2 size={15} aria-hidden="true" />}
        <span className="nbc-expand-label">{expanded ? 'Collapse' : 'Expand'}</span>
      </button>}/>
  </div>
}
