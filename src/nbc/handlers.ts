import type { Handler, NbcActivity } from './types'

/**
 * A handler is complete once every editable activity assigned to them reaches 100%.
 * Completion is derived from confirmed live progress (or the selected past week's `values` map),
 * so it unlocks again if work is reassigned or corrected.
 */
export function handlerComplete(activities: NbcActivity[], handler: Handler, values?: ReadonlyMap<string, number>) {
  if (!values) return completion(activities).get(handler) ?? false
  const list = leavesByHandler(activities).get(handler)
  if (!list || list.length === 0) return false
  for (let i = 0; i < list.length; i++) {
    const a = list[i]!
    if ((values.get(a.id) ?? a.progress) < 1 - 1e-9) return false
  }
  return true
}

// Store arrays are replaced, never mutated, so one pass per array answers every handler. Overview,
// the update gate and the attention list each asked again, and BP02 has about 16,500 activities.
const completed = new WeakMap<readonly NbcActivity[], Map<string, boolean>>()
const handlerLeavesCache = new WeakMap<readonly NbcActivity[], Map<string, NbcActivity[]>>()
function leavesByHandler(activities: NbcActivity[]) {
  let map = handlerLeavesCache.get(activities)
  if (!map) {
    map = new Map()
    for (const a of activities) {
      if (!a.editable) continue
      const list = map.get(a.handler)
      if (list) list.push(a)
      else map.set(a.handler, [a])
    }
    handlerLeavesCache.set(activities, map)
  }
  return map
}
function completion(activities: NbcActivity[]) {
  let byHandler = completed.get(activities)
  if (!byHandler) {
    byHandler = new Map()
    for (const a of activities) if (a.editable) byHandler.set(a.handler, (byHandler.get(a.handler) ?? true) && a.progress >= 1 - 1e-9)
    completed.set(activities, byHandler)
  }
  return byHandler
}

export function activityHandlers(activity: NbcActivity, activities: NbcActivity[]) {
  if (activity.editable) return activity.handler || 'Unassigned'
  return [...new Set(activities.filter((a) => a.editable && a.wbs.startsWith(`${activity.wbs}.`)).map((a) => a.handler || 'Unassigned'))].join(', ') || 'Unassigned'
}

const groupHandlersCache = new WeakMap<readonly NbcActivity[], Map<string, string[]>>()

/** Precomputed descendant handlers for every group id in a single O(N * depth) bottom-up pass. */
export function groupHandlersMap(activities: readonly NbcActivity[]): Map<string, string[]> {
  let map = groupHandlersCache.get(activities)
  if (!map) {
    const byId = new Map<string, NbcActivity>()
    for (const a of activities) byId.set(a.id, a)
    const sets = new Map<string, Set<string>>()
    for (const a of activities) {
      if (!a.editable) continue
      const h = a.handler || 'Unassigned'
      let pid = a.parentId
      while (pid) {
        let set = sets.get(pid)
        if (!set) sets.set(pid, set = new Set())
        set.add(h)
        pid = byId.get(pid)?.parentId ?? null
      }
    }
    map = new Map()
    for (const [id, set] of sets) map.set(id, [...set])
    groupHandlersCache.set(activities, map)
  }
  return map
}

/** The prototype's handler palette (Apple system colors); unknown names hash onto the same palette. */
const HANDLER_COLORS: Readonly<Record<string, string>> = {
  Sitha: '#5e5ce6', Lychhinh: '#ff9f0a', Chhorvaon: '#30b0c7', Srun: '#ff375f', Kheng: '#0a84ff', Vuth: '#bf5af2', Tola: '#32a852',
}
const FALLBACK_COLORS = ['#5e5ce6', '#30b0c7', '#ff375f', '#0a84ff', '#bf5af2', '#32a852', '#ff9f0a'] as const

const spelled = (name: string) => name.replace(/\s+/g, '').toLowerCase()
const KNOWN_COLORS = new Map(Object.entries(HANDLER_COLORS).map(([name, color]) => [spelled(name), color]))

/** One color per handler, so the same person reads the same on every screen. A shared task ("Kheng, Sitha") takes the first name's color. */
export function handlerColor(name: string) {
  const first = name.split(',')[0]!.trim()
  // The material workbooks also type "LyChhinh" and "Ly Chhinh" (D-104).
  const known = KNOWN_COLORS.get(spelled(first))
  if (known) return known
  let hash = 0
  for (const ch of first) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return FALLBACK_COLORS[hash % FALLBACK_COLORS.length]!
}
