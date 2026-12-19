import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight } from '@/components/icons'
import { summarize } from '../progress'
import { percent } from '../format'
import type { NbcActivity } from '../types'
import type { Tags } from '../tags'

/** Completion breakdown groupings: floor and work area. */
export type BreakdownField = 'location' | 'area'
const UNTAGGED = 'Not tagged'
const TITLES: Record<BreakdownField, string> = { area: 'Work area', location: 'Floor / location' }
const link = (projectId: string | undefined, params: Record<string, string>) => `/projects-progress/${projectId}/activities?${new URLSearchParams(params)}`

const groupCache = new WeakMap<readonly NbcActivity[], Partial<Record<BreakdownField, [string, NbcActivity[]][]>>>()

function breakdownGroups(field: BreakdownField, activities: NbcActivity[], tags: Map<string, Tags>) {
  let byField = groupCache.get(activities)
  if (!byField) { byField = {}; groupCache.set(activities, byField) }
  let entries = byField[field]
  if (!entries) {
    const groups = new Map<string, NbcActivity[]>()
    for (let i = 0; i < activities.length; i++) {
      const a = activities[i]!
      if (!a.editable) continue
      const key = tags.get(a.id)?.[field] || UNTAGGED
      const list = groups.get(key)
      if (list) list.push(a)
      else groups.set(key, [a])
    }
    entries = [...groups]
    byField[field] = entries
  }
  return entries
}

/** Editable activities grouped by one attribute and rolled up, furthest behind first. */
export function breakdownRows(field: BreakdownField, activities: NbcActivity[], previous: Map<string, number>, tags: Map<string, Tags>, values?: ReadonlyMap<string, number>) {
  return breakdownGroups(field, activities, tags)
    .map(([name, list]) => ({ name, ...summarize(list, previous, undefined, values) }))
    .sort((a, b) => a.progress - b.progress || a.name.localeCompare(b.name))
}

export type BreakdownRow = ReturnType<typeof breakdownRows>[number]

/** Progress grouped by one activity attribute, furthest behind first. Each row opens the filtered Progress tab. With `limit`, the rest wait behind "Show all". */
export function Breakdown({ field, activities, previous, tags, limit, rows: precomputed, week, values }: { field: BreakdownField; activities: NbcActivity[]; previous: Map<string, number>; tags: Map<string, Tags>; limit?: number; rows?: BreakdownRow[]; week?: string; values?: ReadonlyMap<string, number> }) {
  const computed = useMemo(() => (precomputed ? null : breakdownRows(field, activities, previous, tags, values)), [precomputed, field, activities, previous, tags, values])
  const rows = precomputed ?? computed!
  const [all, setAll] = useState(false), cut = !all && limit !== undefined && rows.length > limit
  return <section className="nbc-breakdown" aria-label={TITLES[field]}>
    <h3>{TITLES[field]}</h3>
    <ul>{(cut ? rows.slice(0, limit) : rows).map((r) => {
      const q: Record<string, string> = {}
      if (r.name !== UNTAGGED) q[field] = r.name
      if (week) q.week = week
      return <li key={r.name}><Link to={link(activities[0]?.projectId, q)} data-empty={r.progress === 0}><span className="nbc-breakdown-label"><span className="nbc-breakdown-name">{r.name}</span><span className="nbc-breakdown-end"><span className="nbc-progress-value">{percent(r.progress)}</span><ChevronRight size={14} className="nbc-breakdown-chevron" aria-hidden="true"/></span></span><progress max={1} value={r.progress} aria-label={`${r.name} progress`}/><span className="nbc-progress-note">{r.progress === 0 ? 'Not started' : r.progress === 1 ? 'Complete' : `${percent(Math.max(0, 1 - r.progress))} remaining`} · {r.completed.toLocaleString()} of {r.count.toLocaleString()} activities done</span></Link></li>
    })}</ul>
    {cut && <button type="button" className="btn-secondary nbc-show-all" onClick={() => setAll(true)}>Show all {rows.length}</button>}
    <p className="nbc-progress-legend">Each track represents 0–100% complete.</p>
  </section>
}
