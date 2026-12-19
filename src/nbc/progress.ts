import type { NbcActivity } from './types'

export function parseProgress(text: string) {
  const clean = text.trim().replace(/%$/, '').trim()
  if (!/^(?:\d+(?:\.\d*)?|\.\d+|[-+]\d+(?:\.\d*)?)$/.test(clean) || !Number.isFinite(Number(clean))) throw new Error('Enter a numeric percentage.')
  const value = Number(clean), clamped = Math.max(0, Math.min(100, value))
  return { progress: clamped / 100, message: value !== clamped ? 'Progress must be between 0% and 100%.' : '' }
}

export function percentage(value: number) {
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error('Progress must be between 0% and 100%.')
  return value
}
interface ActivityGraph {
  byId: Map<string, NbcActivity>
  children: Map<string | null, NbcActivity[]>
  leaves: NbcActivity[]
  /** Parents in bottom-up topological order (every child is computed before its parent). */
  parentsBottomUp: { node: NbcActivity; children: NbcActivity[] }[]
}

// Store arrays are replaced, never mutated. Caching only the topology (not leaf progress or weights)
// lets past-week roll-ups reuse the validated graph while staying exact if a caller updates weights in place.
const graphCache = new WeakMap<readonly NbcActivity[], ActivityGraph>()

function activityGraph(activities: readonly NbcActivity[]): ActivityGraph {
  const cached = graphCache.get(activities)
  if (cached) return cached
  const byId = new Map<string, NbcActivity>()
  for (const a of activities) byId.set(a.id, a)
  if (byId.size !== activities.length) throw new Error('Duplicate WBS identifier.')
  const children = new Map<string | null, NbcActivity[]>()
  for (const a of activities) {
    if (!Number.isFinite(a.relativeWeight) || a.relativeWeight < 0 || !Number.isFinite(a.globalWeight) || a.globalWeight < 0) throw new Error(`Invalid weight: ${a.wbs}`)
    if (a.parentId && !byId.has(a.parentId)) throw new Error(`Missing parent: ${a.wbs}`)
    const siblings = children.get(a.parentId)
    if (siblings) siblings.push(a)
    else children.set(a.parentId, [a])
  }
  const visited = new Set<string>(), visiting = new Set<string>()
  const leaves: NbcActivity[] = []
  const parentsBottomUp: ActivityGraph['parentsBottomUp'] = []
  function visit(a: NbcActivity) {
    if (visited.has(a.id)) return
    if (visiting.has(a.id)) throw new Error('Cyclic WBS hierarchy.')
    visiting.add(a.id)
    const cs = children.get(a.id) ?? []
    if (a.editable === !!cs.length) throw new Error(`Invalid editable rule: ${a.wbs}`)
    if (cs.length) {
      for (const c of cs) visit(c)
      parentsBottomUp.push({ node: a, children: cs })
    } else {
      leaves.push(a)
    }
    visiting.delete(a.id)
    visited.add(a.id)
  }
  for (const a of activities) visit(a)
  const graph: ActivityGraph = { byId, children, leaves, parentsBottomUp }
  graphCache.set(activities, graph)
  return graph
}

export function calculate(activities: NbcActivity[], values?: ReadonlyMap<string, number>) {
  const { byId, children, leaves, parentsBottomUp } = activityGraph(activities)
  const progress = new Map<string, number>()
  let overall = 0
  for (let i = 0; i < leaves.length; i++) {
    const a = leaves[i]!
    if (!Number.isFinite(a.relativeWeight) || a.relativeWeight < 0 || !Number.isFinite(a.globalWeight) || a.globalWeight < 0) throw new Error(`Invalid weight: ${a.wbs}`)
    const value = percentage(values?.get(a.id) ?? a.progress)
    progress.set(a.id, value)
    overall += a.globalWeight * value
  }
  for (let i = 0; i < parentsBottomUp.length; i++) {
    const { node, children: cs } = parentsBottomUp[i]!
    if (!Number.isFinite(node.relativeWeight) || node.relativeWeight < 0 || !Number.isFinite(node.globalWeight) || node.globalWeight < 0) throw new Error(`Invalid weight: ${node.wbs}`)
    let weight = 0
    let sum = 0
    for (let j = 0; j < cs.length; j++) {
      const c = cs[j]!
      weight += c.relativeWeight
      sum += c.relativeWeight * progress.get(c.id)!
    }
    progress.set(node.id, weight ? sum / weight : 0)
  }
  return { byId, children, progress, leaves, overall }
}
export function summarize(activities: NbcActivity[], previous?: Map<string, number>, since?: string, values?: ReadonlyMap<string, number>) {
  let count = 0, completed = 0, inProgress = 0, notStarted = 0, weight = 0, contribution = 0, changed = 0, updated = 0
  for (const a of activities) {
    if (!a.editable) continue
    count++
    const p = values ? (values.get(a.id) ?? a.progress) : a.progress
    if (p === 1) completed++
    else if (p > 0 && p < 1) inProgress++
    else if (p === 0) notStarted++
    weight += a.globalWeight
    contribution += a.globalWeight * p
    if (p !== (previous?.get(a.id) ?? a.baseline)) changed++
    if (a.history.length > 0 && (!since || a.history.some((h) => h.at >= since))) updated++
  }
  return { count, completed, inProgress, notStarted, weight, contribution, progress: weight ? contribution / weight : 0, changed, updated }
}
export function visibleHierarchy(activities: NbcActivity[], match: (a: NbcActivity) => boolean, collapsed: Set<string>, sort: 'wbs' | 'name' | 'progress', progress: Map<string, number>) {
  const { byId, children } = calculate(activities)
  const included = new Set<string>()
  for (const a of activities) if (match(a)) {
    let node: NbcActivity | undefined = a
    while (node && !included.has(node.id)) { included.add(node.id); node = node.parentId ? byId.get(node.parentId) : undefined }
  }
  const rows: { activity: NbcActivity; depth: number }[] = []
  function walk(parent: string | null, depth: number) {
    const siblings = [...(children.get(parent) ?? [])].sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name) : sort === 'progress' ? progress.get(b.id)! - progress.get(a.id)! || a.order - b.order : a.order - b.order)
    for (const a of siblings) if (included.has(a.id)) {
      rows.push({ activity: a, depth })
      if (!collapsed.has(a.id)) walk(a.id, depth + 1)
    }
  }
  walk(null, 0)
  return rows
}
