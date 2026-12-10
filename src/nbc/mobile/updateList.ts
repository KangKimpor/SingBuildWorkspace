import { canUpdate } from '../submissions'
import type { Handler, NbcActivity, SubmissionEntry } from '../types'

export type UpdateFilter = 'need' | 'chg' | 'all'

export type UpdateItem =
  | { kind: 'heading'; id: string; path: string }
  | { kind: 'activity'; id: string; activity: NbcActivity; label: string }

export interface UpdateListInput {
  activities: NbcActivity[]
  handler: Handler
  shown?: SubmissionEntry[]
  /** Pre-indexed map from activity id to shown entry; avoids rebuilding a ~10k Map on every keystroke. */
  shownById?: ReadonlyMap<string, SubmissionEntry>
  changed: ReadonlySet<string>
  problems: ReadonlySet<string>
  touched: ReadonlySet<string>
  filter: UpdateFilter
  query: string
  floorId?: string
  focusedId?: string
}

interface TreeIndex {
  byId: Map<string, NbcActivity>
  children: Map<string | null, NbcActivity[]>
  roomLabelByRoot: Map<string, Map<string, string>>
  rootOf: (a: NbcActivity) => string
  pathFor: (parentId: string | null) => string
  leavesFor: (floorId: string | undefined, handler: Handler) => NbcActivity[]
}

const treeCache = new WeakMap<readonly NbcActivity[], TreeIndex>()

function getTreeIndex(activities: readonly NbcActivity[]): TreeIndex {
  const existing = treeCache.get(activities)
  if (existing) return existing

  const byId = new Map<string, NbcActivity>()
  const children = new Map<string | null, NbcActivity[]>()
  for (const a of activities) {
    byId.set(a.id, a)
    const list = children.get(a.parentId)
    if (list) list.push(a)
    else children.set(a.parentId, [a])
  }
  for (const list of children.values()) list.sort((a, b) => a.order - b.order)

  const roomLabelByRoot = new Map<string, Map<string, string>>()
  for (const root of children.get(null) ?? []) {
    if (!root.roomList?.length || !root.roomLabels?.length) continue
    const map = new Map<string, string>()
    for (let i = 0; i < root.roomList.length; i++) {
      const code = root.roomList[i]!
      const label = (root.roomLabels[i] ?? code).replace(/\s*\n\s*/g, ' ').trim()
      if (label) map.set(code, label)
    }
    roomLabelByRoot.set(root.id, map)
  }

  const rootCache = new Map<string, string>()
  const rootOf = (a: NbcActivity): string => {
    const cached = rootCache.get(a.id)
    if (cached !== undefined) return cached
    let cur: NbcActivity | undefined = a
    const chain: NbcActivity[] = []
    while (cur) {
      const hit = rootCache.get(cur.id)
      if (hit !== undefined) {
        for (const n of chain) rootCache.set(n.id, hit)
        return hit
      }
      chain.push(cur)
      if (!cur.parentId) break
      const parent = byId.get(cur.parentId)
      if (!parent) break
      cur = parent
    }
    const rid = cur?.id ?? a.id
    for (const n of chain) rootCache.set(n.id, rid)
    return rid
  }

  const pathCache = new Map<string, string>()
  const pathFor = (parentId: string | null): string => {
    if (!parentId) return ''
    const cached = pathCache.get(parentId)
    if (cached !== undefined) return cached
    const parts: string[] = []
    let cur = byId.get(parentId)
    const seen = new Set<string>()
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id)
      parts.push(cur.name)
      cur = cur.parentId ? byId.get(cur.parentId) : undefined
    }
    const joined = parts.reverse().join(' › ')
    pathCache.set(parentId, joined)
    return joined
  }

  const leavesCache = new Map<string, NbcActivity[]>()
  const leavesFor = (floorId: string | undefined, handler: Handler): NbcActivity[] => {
    const key = `${floorId ?? ''}\0${handler}`
    const cached = leavesCache.get(key)
    if (cached) return cached
    const list: NbcActivity[] = []
    const walk = (parentId: string | null) => {
      for (const a of children.get(parentId) ?? []) {
        if (a.editable) {
          if (canUpdate(a, handler) && (!floorId || rootOf(a) === floorId)) list.push(a)
        } else {
          walk(a.id)
        }
      }
    }
    walk(floorId ?? null)
    leavesCache.set(key, list)
    return list
  }

  const index: TreeIndex = { byId, children, roomLabelByRoot, rootOf, pathFor, leavesFor }
  treeCache.set(activities, index)
  return index
}

/** Flat, ordered list for the phone editor: a heading before each run of leaves that share a parent path. Same visibility rule as UpdateEditor's `visible`. */
export function updateItems(input: UpdateListInput): UpdateItem[] {
  const { activities, handler, shown, changed, problems, touched, filter, query, floorId, focusedId } = input
  const shownById = input.shownById ?? (() => {
    const map = new Map<string, SubmissionEntry>()
    if (shown) for (const e of shown) map.set(e.activityId, e)
    return map
  })()
  if (!activities.length || !shownById.size) return []

  const { byId, roomLabelByRoot, rootOf, pathFor, leavesFor } = getTreeIndex(activities)

  const q = query.trim().toLowerCase()
  const textCache = q ? new Map<string, boolean>() : null
  const textMatch = (a: NbcActivity): boolean => {
    if (!q || !textCache) return true
    const cached = textCache.get(a.id)
    if (cached !== undefined) return cached
    let hit = `${a.wbs} ${a.name} ${a.description}`.toLowerCase().includes(q)
    if (!hit && a.parentId) {
      const parent = byId.get(a.parentId)
      if (parent) hit = textMatch(parent)
    }
    textCache.set(a.id, hit)
    return hit
  }

  const leaves = leavesFor(floorId, handler)
  const items: UpdateItem[] = []
  let lastParent: string | null | undefined

  for (const a of leaves) {
    const e = shownById.get(a.id)
    if (!e) continue
    if (q && !textMatch(a)) continue
    if (filter !== 'all') {
      const flagged = problems.has(a.id) || focusedId === a.id
      if (filter === 'chg') {
        if (!changed.has(a.id) && !flagged) continue
      } else if (e.previous === 1 && e.progress === 1 && !flagged && !touched.has(a.id)) {
        continue
      }
    }
    const key = a.parentId ?? null
    if (key !== lastParent) {
      lastParent = key
      const path = pathFor(key)
      if (path) items.push({ kind: 'heading', id: `h:${key}`, path })
    }
    const label = a.room ? (roomLabelByRoot.get(rootOf(a))?.get(a.room) ?? a.name) : a.name
    items.push({ kind: 'activity', id: a.id, activity: a, label })
  }
  return items
}

export function updateCounts(shown: SubmissionEntry[], changedCount: number): Record<UpdateFilter, number> {
  let need = 0
  for (const e of shown) if (e.previous < 1) need++
  return { need, chg: changedCount, all: shown.length }
}
