import { useCallback, useEffect, useRef, useState } from 'react'
import { useAccount } from '@/data/sync'
import { openWeek } from '@/nbc/submissions'
import { createMatItem, createMatSection, deleteMatItem, fetchPackage, resetItemWeekApi, resetSheetWeek, revertLogEntry, saveCell, saveFields, saveRemark } from './api'
import type { MatLogNet, MatPackage, MatSaved, NewMatItemInput, NewMatSectionInput } from './api'
import { devDataset } from './devData'
import { createQueueOpId, hasLocalMatRef, isNavigatorOnline, isOfflineOrNetworkError, matQueueStore, resetMatQueueForTests } from './offlineQueue'
import type { QueuedMatOp } from './offlineQueue'
import { systemKeysOf } from './stage'
import { remarkKey } from './types'
import type { FieldKey, FieldValue, MatEdits, MatItem, MatLog, Pkg, Sheet, Team } from './types'

export { remarkKey }
export interface MatState {
  week: string
  items: MatItem[]
  remarks: Record<string, string>
  syncedAt: string
  /** Who last wrote each remark, by remark key (D-58). */
  remarkBy: Record<string, string>
  /** Recent activity, newest first (at most LOG_LIMIT entries). */
  log: MatLog[]
  /** Display names by user id. */
  people: Record<string, string>
}
const LOG_LIMIT = 400
export type SaveStatus = 'idle' | 'saving' | 'saved' | 'offline' | 'error'

const DB_NAME = 'kw-mat'
// 4: items carry weekEdits. 5: state carries the activity log, names and remark authors (D-58).
// 6: D-67 workbook reset. 7: D-93 workbook re-import and reset. Older caches are dropped so every row reloads fresh.
const DB_VERSION = 8
const STORE = 'packages'
// A write that starts just before a load can commit just after it. Asking again for this
// overlap catches it; merging by id and by remark key makes the repeated rows harmless.
const DELTA_OVERLAP_MS = 10_000
const HIDDEN_REFRESH_MS = 5 * 60_000
// Switching back to a package synced within this window uses memory directly without firing another Supabase RPC (D-94).
const FRESH_SWITCH_MS = 60_000
const CACHE_WRITE_DEBOUNCE_MS = 600

function request<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}
let dbPromise: Promise<IDBDatabase> | null = null
function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  const open = indexedDB.open(DB_NAME, DB_VERSION)
  open.onupgradeneeded = (e) => {
    const db = open.result
    if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
    else if (e.oldVersion < DB_VERSION) open.transaction?.objectStore(STORE).clear()
  }
  const p = request(open).then((db) => {
    const reset = () => { if (dbPromise === p) dbPromise = null }
    db.onversionchange = () => { db.close(); reset() }
    db.onclose = reset
    db.onerror = reset
    return db
  }, (err) => {
    if (dbPromise === p) dbPromise = null
    throw err
  })
  dbPromise = p
  return p
}
async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await openDb()
  try {
    return await request(run(db.transaction(STORE, mode).objectStore(STORE)))
  } catch (err) {
    if (err instanceof DOMException && err.name === 'InvalidStateError') dbPromise = null
    throw err
  }
}

// One MatState per package. Exported as an object so tests can replace it; without IndexedDB
// (or on any failure) the page behaves as if nothing was cached.
export const cache = {
  async read(pkg: Pkg): Promise<MatState | null> {
    try {
      return (await withStore('readonly', (s) => s.get(pkg) as IDBRequest<MatState | undefined>)) ?? null
    } catch {
      return null
    }
  },
  async write(pkg: Pkg, state: MatState): Promise<void> {
    try {
      await withStore('readwrite', (s) => s.put(state, pkg))
    } catch {
      // Saving to the server never depends on the cache.
    }
  },
}
async function readCache(pkg: Pkg) {
  if (devDataset()) return null
  try {
    const cached = await cache.read(pkg)
    return cached && typeof cached.syncedAt === 'string' && Array.isArray(cached.items) ? cached : null
  } catch {
    return null
  }
}
async function writeCache(pkg: Pkg, state: MatState) {
  if (devDataset()) return
  try {
    await cache.write(pkg, state)
  } catch {
    // As above.
  }
}

// Debounced IndexedDB persistence so rapid edits coalesce into one write, with guaranteed flush on hide/unload.
const pendingCacheWrites = new Map<Pkg, { state: MatState; timer: ReturnType<typeof setTimeout> }>()
function flushCacheWrite(pkg?: Pkg) {
  if (pkg !== undefined) {
    const pending = pendingCacheWrites.get(pkg)
    if (!pending) return
    clearTimeout(pending.timer)
    pendingCacheWrites.delete(pkg)
    void writeCache(pkg, pending.state)
    return
  }
  for (const [k, pending] of pendingCacheWrites) {
    clearTimeout(pending.timer)
    pendingCacheWrites.delete(k)
    void writeCache(k, pending.state)
  }
}
function scheduleWriteCache(pkg: Pkg, state: MatState) {
  if (devDataset()) return
  const existing = pendingCacheWrites.get(pkg)
  if (existing) clearTimeout(existing.timer)
  const timer = setTimeout(() => {
    pendingCacheWrites.delete(pkg)
    void writeCache(pkg, state)
  }, CACHE_WRITE_DEBOUNCE_MS)
  pendingCacheWrites.set(pkg, { state, timer })
}
if (typeof addEventListener === 'function') {
  addEventListener('pagehide', () => flushCacheWrite())
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushCacheWrite()
  })
}

// Module-level memory cache so switching tabs (Overview <-> Material List) and projects (BP02 <-> BP03 <-> BP04)
// renders synchronously with zero skeleton flash, zero IDB re-read, and honors FRESH_SWITCH_MS (D-94).
let memoryUserId: string | null = useAccount.getState().session?.user?.id ?? null
const moduleMemory: Partial<Record<Pkg, MatState>> = {}
const moduleSyncedAtMs: Partial<Record<Pkg, number>> = {}
const moduleSyncedAtIso: Partial<Record<Pkg, string>> = {}

function clearModuleMemory() {
  for (const k of Object.keys(moduleMemory) as Pkg[]) delete moduleMemory[k]
  for (const k of Object.keys(moduleSyncedAtMs) as Pkg[]) delete moduleSyncedAtMs[k]
  for (const k of Object.keys(moduleSyncedAtIso) as Pkg[]) delete moduleSyncedAtIso[k]
  for (const [k, pending] of pendingCacheWrites) {
    clearTimeout(pending.timer)
    pendingCacheWrites.delete(k)
  }
}

useAccount.subscribe((account) => {
  const nextUserId = account.session?.user?.id ?? null
  if (nextUserId === memoryUserId) return
  const hadUser = memoryUserId !== null
  memoryUserId = nextUserId
  if (hadUser || nextUserId === null) clearModuleMemory()
})

/** Resets module-level Material List cache, offline queue fallback, and pending cache writes (for unit test isolation). */
export function resetMatCacheForTests() {
  clearModuleMemory()
  resetMatQueueForTests()
  memoryUserId = useAccount.getState().session?.user?.id ?? null
}

function isFreshPackage(pkg: Pkg): boolean {
  const cached = moduleMemory[pkg]
  if (!cached) return false
  const lastSync = moduleSyncedAtMs[pkg] ?? 0
  return Date.now() - lastSync < FRESH_SWITCH_MS && cached.week === openWeek()
}

function overlapSince(syncedAt: string) {
  const at = Date.parse(syncedAt)
  return Number.isFinite(at) ? new Date(at - DELTA_OVERLAP_MS).toISOString() : null
}
function mergeItems(items: MatItem[], changed: MatItem[]) {
  const byId = new Map(items.map((i) => [i.id, i]))
  for (const i of changed) byId.set(i.id, i)
  return [...byId.values()].sort((a, b) => (a.sheet < b.sheet ? -1 : a.sheet > b.sheet ? 1 : a.pos - b.pos))
}
function insertIntoSheet(items: MatItem[], sheet: Sheet, parentId: string | null, inserted: MatItem): { items: MatItem[]; inserted: MatItem } {
  const sheetRows = items.filter((i) => i.sheet === sheet)
  let insertPos = inserted.pos
  let parent: MatItem | undefined
  let secEnd: number | null = null
  if (parentId) {
    parent = sheetRows.find((r) => r.id === parentId && r.kind === 'section')
    if (parent) {
      if (parent.data.end !== undefined) {
        secEnd = parent.data.end
      } else {
        const parentLevel = parent.data.level ?? 0
        const nextSec = sheetRows.find((r) => r.kind === 'section' && r.pos > parent!.pos && (r.data.level ?? 0) <= parentLevel)
        secEnd = nextSec ? nextSec.pos - 1 : Math.max(parent.pos, ...sheetRows.map((r) => r.pos))
      }
      if (inserted.pos === 999999) insertPos = secEnd + 1
    }
  } else if (inserted.pos === 999999) {
    insertPos = sheetRows.reduce((m, r) => Math.max(m, r.pos), 0) + 1
  }
  const newRow: MatItem = inserted.kind === 'section' && inserted.pos === 999999
    ? { ...inserted, pos: insertPos, data: { ...inserted.data, level: parent ? (parent.data.level ?? 0) + 1 : 0, end: insertPos } }
    : { ...inserted, pos: insertPos }
  const shifted = items.map((r) => {
    if (r.sheet !== sheet) return r
    const wasPos = r.pos
    let next = r
    if (parent && wasPos >= insertPos) next = { ...next, pos: wasPos + 1 }
    if (
      parent && secEnd !== null && next.kind === 'section' && next.data.end !== undefined
      && ((wasPos <= parent.pos && next.data.end >= secEnd) || (wasPos >= insertPos && next.data.end >= insertPos))
    ) {
      next = { ...next, data: { ...next.data, end: next.data.end + 1 } }
    }
    return next
  })
  return { items: mergeItems(shifted, [newRow]), inserted: newRow }
}
/** Drops deleted rows (D-113), with their notes and activity. */
function withoutRows(state: MatState, ids: readonly string[]): MatState {
  if (!ids.length) return state
  const gone = new Set(ids)
  if (!state.items.some((i) => gone.has(i.id))) return state
  const keep = (key: string) => !gone.has(key.slice(0, key.indexOf(':')))
  return {
    ...state,
    items: state.items.filter((i) => !gone.has(i.id)),
    remarks: Object.fromEntries(Object.entries(state.remarks).filter(([k]) => keep(k))),
    remarkBy: Object.fromEntries(Object.entries(state.remarkBy).filter(([k]) => keep(k))),
    log: state.log.filter((l) => !gone.has(l.itemId)),
  }
}
function isEmptyDelta(base: MatState | null, loaded: MatPackage): boolean {
  if (!base || base.week !== loaded.week) return false
  if (loaded.items.length > 0 || loaded.remarks.length > 0) return false
  if (loaded.removed && loaded.removed.length > 0) {
    const gone = new Set(loaded.removed)
    if (base.items.some((i) => gone.has(i.id))) return false
  }
  if (loaded.log && loaded.log.length > 0) return false
  const since = new Date(Date.parse(loaded.now) - LOG_DAYS * 864e5).toISOString()
  const liveIds = loaded.logIds ? new Set(loaded.logIds) : null
  if (!base.log.every((l) => l.at > since && (!liveIds || liveIds.has(l.id)))) return false
  const people = loaded.people
  if (people) {
    for (const [k, v] of Object.entries(people)) {
      if (base.people[k] !== v) return false
    }
  }
  return true
}
const sameFieldVal = (a: unknown, b: unknown) => a === b || (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null && JSON.stringify(a) === JSON.stringify(b))

/**
 * Classifies keys in a `fields` log entry into automated status-change side effects vs direct handler edits,
 * so reloads from `kw_mat_load` can distinguish system-written overrides from manual Sheet edits without a DB schema change.
 */
function classifyLogDetail(detail: Record<string, unknown>): { system: Set<FieldKey>; manual: Set<FieldKey> } {
  const system = new Set<FieldKey>()
  const manual = new Set<FieldKey>()
  if (detail._created) return { system, manual }
  const keys = Object.keys(detail) as FieldKey[]
  if ('batches' in detail || (('production' in detail || 'waiting' in detail || 'shipping' in detail) && keys.length > 1)) {
    for (const k of keys) system.add(k)
    return { system, manual }
  }
  if ('msStatus' in detail && ('msActual' in detail || 'msApproved' in detail)) {
    if ('msActual' in detail && 'msApproved' in detail) {
      for (const k of keys) system.add(k)
    } else {
      for (const k of keys) {
        if (k === 'msStatus' || detail[k] === '' || detail[k] === null) system.add(k)
        else manual.add(k)
      }
    }
    return { system, manual }
  }
  if ('poActual' in detail && 'po' in detail && !('onsite' in detail) && keys.length === 2) {
    system.add('poActual')
    system.add('po')
    return { system, manual }
  }
  if ('onsite' in detail && ('arrActual' in detail || 'poActual' in detail || 'po' in detail)) {
    for (const k of keys) {
      if (k === 'onsite') manual.add(k)
      else system.add(k)
    }
    return { system, manual }
  }
  for (const k of keys) manual.add(k)
  return { system, manual }
}

function recoverEditOrigins(items: MatItem[], baseItems: readonly MatItem[] | undefined, log: readonly MatLog[]): MatItem[] {
  const baseById = new Map(baseItems?.map((i) => [i.id, i]))
  const logByItem = new Map<string, MatLog[]>()
  for (const l of log) {
    if (l.kind !== 'fields' || l.detail._created) continue
    const list = logByItem.get(l.itemId) ?? []
    list.push(l)
    logByItem.set(l.itemId, list)
  }
  let changed = false
  const next = items.map((item) => {
    if (item.kind !== 'item') return item
    const edits = item.edits as Record<string, FieldValue | undefined>
    const editKeys = Object.keys(edits) as FieldKey[]
    const baseItem = baseById.get(item.id)
    if (editKeys.length === 0) {
      if (item.systemEdits || item.manualEdits) {
        changed = true
        return { ...item, systemEdits: undefined, manualEdits: undefined }
      }
      return item
    }
    const sys: Record<string, FieldValue | undefined> = {}
    const man: Partial<Record<FieldKey, true>> = {}
    const srcSys = (item.systemEdits ?? baseItem?.systemEdits) as Record<string, FieldValue | undefined> | undefined
    const srcMan = item.manualEdits ?? baseItem?.manualEdits
    for (const k of editKeys) {
      if (srcSys && k in srcSys && sameFieldVal(edits[k], srcSys[k])) sys[k] = srcSys[k]
      if (srcMan?.[k]) man[k] = true
    }
    const entries = logByItem.get(item.id)
    if (entries) {
      const oldestFirst = [...entries].sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id)
      for (const entry of oldestFirst) {
        const cls = classifyLogDetail(entry.detail)
        for (const [rawKey, rawVal] of Object.entries(entry.detail)) {
          const k = rawKey as FieldKey
          if (!(k in edits) || !sameFieldVal(edits[k], rawVal)) continue
          if (cls.system.has(k)) { sys[k] = edits[k]; delete man[k] }
          else if (cls.manual.has(k)) { delete sys[k]; man[k] = true }
        }
      }
    }
    const nextSys = Object.keys(sys).length ? (sys as Partial<Record<FieldKey, FieldValue>>) : undefined
    const nextMan = Object.keys(man).length ? man : undefined
    if (sameFieldVal(item.systemEdits, nextSys) && sameFieldVal(item.manualEdits, nextMan)) return item
    changed = true
    return { ...item, systemEdits: nextSys, manualEdits: nextMan }
  })
  return changed ? next : items
}

function applyLoad(base: MatState | null, loaded: MatPackage): MatState {
  const sameWeek = !!base && base.week === loaded.week
  let remarks = base?.remarks ?? {}
  let remarkBy = base?.remarkBy ?? {}
  if (!sameWeek || loaded.remarks.length > 0) {
    const merged = { ...base?.remarks }
    const nextRemarkBy = { ...base?.remarkBy }
    for (const r of loaded.remarks) {
      const key = remarkKey(r.itemId, r.team, r.weekStart)
      merged[key] = r.body
      if (r.updatedBy) nextRemarkBy[key] = r.updatedBy
    }
    remarks = latestRemarks(merged, loaded.week)
    for (const key of Object.keys(nextRemarkBy)) if (!(key in remarks)) delete nextRemarkBy[key]
    remarkBy = nextRemarkBy
  }
  // Activity is kept for two weeks (D-80); the server deletes older rows, and a saved state drops them here.
  const since = new Date(Date.parse(loaded.now) - LOG_DAYS * 864e5).toISOString()
  const mergedItems = base && loaded.items.length === 0 ? base.items : mergeItems(base?.items ?? [], loaded.items)
  const baseLog = base?.log ?? []
  const liveIds = loaded.logIds ? new Set(loaded.logIds) : null
  const logUnchanged = (!loaded.log || loaded.log.length === 0)
    && baseLog.every((l) => l.at > since && (!liveIds || liveIds.has(l.id)))
  const log = logUnchanged
    ? baseLog
    : mergeLog(baseLog, loaded.log ?? []).filter((l) => l.at > since && (!liveIds || liveIds.has(l.id)))
  const items = recoverEditOrigins(mergedItems, base?.items, log)
  const people = base && Object.keys(loaded.people ?? {}).length === 0 ? base.people : { ...base?.people, ...loaded.people }
  return withoutRows({ week: loaded.week, items, remarks, syncedAt: loaded.now, remarkBy, log, people }, loaded.removed ?? [])
}
/** Days of activity kept (D-80). */
export const LOG_DAYS = 14
/**
 * Notes kept for each material and team (D-80): this week's (even when empty), and the three latest weeks with a note,
 * whatever their age, so a material keeps showing its last notes until newer ones replace them.
 */
export function latestRemarks(remarks: Record<string, string>, week: string): Record<string, string> {
  const groups = new Map<string, string[]>()
  for (const [key, body] of Object.entries(remarks)) {
    const at = key.lastIndexOf(':'), wk = key.slice(at + 1)
    if (wk === week || !body.trim()) continue
    const list = groups.get(key.slice(0, at)) ?? []
    list.push(wk); groups.set(key.slice(0, at), list)
  }
  const keep = new Set<string>()
  for (const [group, weeks] of groups) for (const wk of weeks.sort().reverse().slice(0, 3)) keep.add(`${group}:${wk}`)
  return Object.fromEntries(Object.entries(remarks).filter(([key]) => key.endsWith(`:${week}`) || keep.has(key)))
}
function mergeLog(log: MatLog[], more: MatLog[]) {
  if (!more.length) return log
  const byId = new Map(log.map((l) => [l.id, l]))
  for (const l of more) byId.set(l.id, l)
  return [...byId.values()].sort((a, b) => b.at.localeCompare(a.at) || b.id - a.id).slice(0, LOG_LIMIT)
}
/** Folds what a save returned into the state: its activity row, the writer's name, and who now last edited the row or remark. */
function withSaved(state: MatState, saved: MatSaved | undefined, remark?: string): MatState {
  if (saved?.net) state = withNet(state, saved.net)
  const log = saved?.log
  if (!log) return state
  const people = log.by && saved.byName ? { ...state.people, [log.by]: saved.byName } : state.people
  return {
    ...state,
    log: mergeLog(state.log, [log]),
    people,
    remarkBy: remark && log.by ? { ...state.remarkBy, [remark]: log.by } : state.remarkBy,
    items: state.items.map((item) => item.id === log.itemId ? { ...item, updatedBy: log.by, updatedAt: log.at } : item),
  }
}
/** Drops the activity rows a save cancelled out and trims the ones it shortened (D-103). */
function withNet(state: MatState, net: MatLogNet): MatState {
  const gone = new Set(net.deleted), trimmed = new Map(net.updated.map((u) => [u.id, u]))
  if (!gone.size && !trimmed.size) return state
  return {
    ...state,
    log: state.log.filter((l) => !gone.has(l.id)).map((l) => {
      const u = trimmed.get(l.id)
      return u ? { ...l, detail: u.detail, before: u.before } : l
    }),
  }
}
function withFields(
  state: MatState,
  id: string,
  patch: Partial<Record<FieldKey, FieldValue | undefined>>,
  sysKeys?: ReadonlySet<FieldKey>,
  restoreOrigins?: { systemEdits?: Partial<Record<FieldKey, FieldValue>>; manualEdits?: Partial<Record<FieldKey, true>> },
): MatState {
  const effectiveSys = sysKeys ?? systemKeysOf(patch as Partial<Record<FieldKey, FieldValue>>)
  return {
    ...state,
    items: state.items.map((item) => {
      if (item.id !== id) return item
      const edits: Record<string, FieldValue | undefined> = { ...item.edits }
      const systemEdits: Record<string, FieldValue | undefined> = { ...item.systemEdits }
      const manualEdits: Partial<Record<FieldKey, true>> = { ...item.manualEdits }
      for (const [key, value] of Object.entries(patch) as [FieldKey, FieldValue | undefined][]) {
        if (value === null || value === undefined) {
          delete edits[key]
          delete systemEdits[key]
          delete manualEdits[key]
        } else {
          edits[key] = value
          if (restoreOrigins) {
            if (restoreOrigins.systemEdits && key in restoreOrigins.systemEdits) systemEdits[key] = restoreOrigins.systemEdits[key]
            else delete systemEdits[key]
            if (restoreOrigins.manualEdits?.[key]) manualEdits[key] = true
            else delete manualEdits[key]
          } else if (effectiveSys?.has(key)) {
            systemEdits[key] = value
            delete manualEdits[key]
          } else {
            delete systemEdits[key]
            manualEdits[key] = true
          }
        }
      }
      // As on the server: the first edit of a week keeps the edits it replaces as that week's baseline.
      const weekEdits = item.changedWeek === state.week ? item.weekEdits : item.edits
      return {
        ...item,
        edits: edits as MatEdits,
        systemEdits: Object.keys(systemEdits).length ? (systemEdits as Partial<Record<FieldKey, FieldValue>>) : undefined,
        manualEdits: Object.keys(manualEdits).length ? manualEdits : undefined,
        changedWeek: state.week,
        weekEdits,
        updatedAt: new Date().toISOString(),
      }
    }),
  }
}
function withRemark(state: MatState, key: string, body: string | undefined): MatState {
  const remarks = { ...state.remarks }
  if (body === undefined) delete remarks[key]
  else remarks[key] = body
  return { ...state, remarks }
}
function applyQueuedOp(state: MatState, op: QueuedMatOp): MatState {
  if (op.kind === 'cell') return withFields(state, op.itemId, { [op.cell]: op.value })
  if (op.kind === 'fields') return withFields(state, op.itemId, op.patch)
  return withRemark(state, remarkKey(op.itemId, op.team, op.week), op.body)
}
function applyQueuedOps(state: MatState, ops: readonly QueuedMatOp[]): MatState {
  let next = state
  for (const op of ops) next = applyQueuedOp(next, op)
  return next
}
function replaceLocalRefsInState(state: MatState, itemId: string, replacements: Map<string, string>): MatState {
  if (replacements.size === 0) return state
  return {
    ...state,
    items: state.items.map((item) => {
      if (item.id !== itemId) return item
      let changed = false
      const edits: MatEdits = { ...item.edits }
      for (const key of ['image', 'sample'] as const) {
        const list = edits[key]
        if (!Array.isArray(list)) continue
        const mapped = list.map((ref) => {
          const nextRef = replacements.get(ref)
          if (nextRef) { changed = true; return nextRef }
          return ref
        })
        if (changed) edits[key] = mapped
      }
      return changed ? { ...item, edits } : item
    }),
  }
}
async function resolvePatchImages(patch: Partial<Record<FieldKey, FieldValue>>) {
  if (!hasLocalMatRef(patch)) return { patch, replacements: new Map<string, string>() }
  const { resolveOfflineMatPatch } = await import('./images')
  return resolveOfflineMatPatch(patch)
}

export function useMat(pkg: Pkg) {
  // Keep each visited package in module memory so switching BP02 <-> BP03 <-> BP04 or Overview <-> Material List
  // renders synchronously without flashing a skeleton, never renders the previous package's rows under the new key,
  // and skips redundant Supabase RPCs while fresh (D-94).
  const [byPkg, setByPkg] = useState<Partial<Record<Pkg, MatState>>>(() => {
    const warm = moduleMemory[pkg]
    return warm ? { [pkg]: warm } : {}
  })
  const state = byPkg[pkg] ?? moduleMemory[pkg] ?? null
  const [loading, setLoading] = useState(() => !isFreshPackage(pkg))
  const [error, setError] = useState<string | null>(null)
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle')
  const [online, setOnline] = useState<boolean>(() => isNavigatorOnline())
  const [pendingCount, setPendingCount] = useState(0)
  const [queueError, setQueueError] = useState<string | null>(null)
  // The latest state, read by async code without waiting for a render.
  const current = useRef<MatState | null>(moduleMemory[pkg] ?? null)
  const live = useRef(pkg)
  const queuedOpsRef = useRef<QueuedMatOp[]>([])
  const flushingRef = useRef(false)
  // Optimistic writes by cell or remark, applied again over every load so that a load which
  // started before a save committed cannot put the old value back on screen. An entry is
  // dropped once a load that started after its save was acknowledged (`ackedAt`) has landed.
  const pending = useRef(new Map<string, { apply: (s: MatState) => MatState; ackedAt: number | null }>())
  const fetches = useRef(0)
  const loads = useRef(0)
  const saves = useRef(0)

  const commit = useCallback((next: MatState) => {
    const active = live.current
    current.current = next
    moduleMemory[active] = next
    setByPkg((prev) => prev[active] === next ? prev : { ...prev, [active]: next })
  }, [])

  const syncQueuedState = useCallback((ops: QueuedMatOp[]) => {
    queuedOpsRef.current = ops
    setPendingCount(ops.length)
  }, [])

  const refresh = useCallback(async () => {
    const stale = () => live.current !== pkg
    loads.current++
    setLoading(true)
    try {
      const queued = devDataset() ? [] : await matQueueStore.list(pkg)
      if (stale()) return
      syncQueuedState(queued)
      if (!current.current) {
        const cached = await readCache(pkg)
        if (stale()) return
        if (cached && !current.current) {
          commit(queued.length ? applyQueuedOps(cached, queued) : cached)
        }
      } else if (queued.length) {
        commit(applyQueuedOps(current.current, queued))
      }
      if (!isNavigatorOnline() && current.current) {
        setError(null)
        return
      }
      const base = current.current
      const since = base ? overlapSince(moduleSyncedAtIso[pkg] ?? base.syncedAt) : null
      const seq = ++fetches.current
      const loaded = await fetchPackage(pkg, since, base?.week === openWeek() ? since : null)
      if (stale()) return
      for (const [key, entry] of pending.current) {
        if (entry.ackedAt !== null && seq > entry.ackedAt) pending.current.delete(key)
      }
      if (isEmptyDelta(current.current, loaded) && queuedOpsRef.current.length === 0) {
        moduleSyncedAtMs[pkg] = Date.now()
        moduleSyncedAtIso[pkg] = loaded.now
        setError(null)
        return
      }
      let next = applyLoad(current.current, loaded)
      if (queuedOpsRef.current.length > 0) {
        next = applyQueuedOps(next, queuedOpsRef.current)
      }
      for (const entry of pending.current.values()) {
        next = entry.apply(next)
      }
      moduleSyncedAtMs[pkg] = Date.now()
      moduleSyncedAtIso[pkg] = loaded.now
      commit(next)
      setError(null)
      scheduleWriteCache(pkg, next)
    } catch (e) {
      if (!stale()) {
        if (current.current && isOfflineOrNetworkError(e)) {
          setError(null)
        } else {
          setError(e instanceof Error ? e.message : 'Could not load the material list.')
        }
      }
    } finally {
      if (--loads.current === 0) setLoading(false)
    }
  }, [pkg, commit, syncQueuedState])

  const loaded = useCallback(() => {
    if (!current.current) throw new Error('The material list has not loaded yet.')
    return current.current
  }, [])

  // Writes to one row reach the server in the order they were made: an Undo right after an edit
  // must not commit before it. Writes to different rows still run side by side.
  const queues = useRef(new Map<string, Promise<unknown>>())
  const inOrder = useCallback(<T,>(id: string, run: () => Promise<T>): Promise<T> => {
    const prev = queues.current.get(id)
    // Nothing in flight for this row: start now, so the request leaves in the same tick as the click.
    const next = prev ? prev.catch(() => undefined).then(run) : run()
    queues.current.set(id, next)
    void next.catch(() => undefined).finally(() => { if (queues.current.get(id) === next) queues.current.delete(id) })
    return next
  }, [])

  const flushQueue = useCallback(async () => {
    if (devDataset() || flushingRef.current) return
    const targetPkg = pkg
    const ops = await matQueueStore.list(targetPkg)
    if (live.current !== targetPkg) return
    syncQueuedState(ops)
    if (ops.length === 0) {
      setQueueError(null)
      return
    }
    if (!isNavigatorOnline()) {
      setSaveStatus('offline')
      return
    }
    flushingRef.current = true
    setSaveStatus('saving')
    setQueueError(null)
    let remaining = [...ops]
    let syncedAny = false
    try {
      for (const op of ops) {
        if (live.current !== targetPkg) return
        if (!isNavigatorOnline()) {
          setSaveStatus('offline')
          return
        }
        try {
          if (op.kind === 'cell') {
            const saved = await inOrder(op.itemId, () => saveCell(op.itemId, op.cell, op.value))
            await matQueueStore.remove(op.id)
            remaining = remaining.filter((entry) => entry.id !== op.id)
            if (live.current === targetPkg) {
              syncQueuedState(remaining)
              if (current.current && (saved?.log || saved?.net)) {
                const next = withSaved(current.current, saved)
                commit(next)
                scheduleWriteCache(targetPkg, next)
              }
            }
          } else if (op.kind === 'fields') {
            const resolved = await resolvePatchImages(op.patch)
            const saved = await inOrder(op.itemId, () => saveFields(op.itemId, resolved.patch))
            await matQueueStore.remove(op.id)
            remaining = remaining.filter((entry) => entry.id !== op.id)
            if (live.current === targetPkg) {
              syncQueuedState(remaining)
              if (current.current) {
                let next = replaceLocalRefsInState(current.current, op.itemId, resolved.replacements)
                if (saved?.log || saved?.net) next = withSaved(next, saved)
                if (next !== current.current) {
                  commit(next)
                  scheduleWriteCache(targetPkg, next)
                }
              }
            }
          } else {
            const saved = await inOrder(op.itemId, () => saveRemark(op.itemId, op.team, op.body))
            await matQueueStore.remove(op.id)
            remaining = remaining.filter((entry) => entry.id !== op.id)
            if (live.current === targetPkg) {
              syncQueuedState(remaining)
              if (current.current && (saved?.log || saved?.net)) {
                const key = remarkKey(op.itemId, op.team, saved.week || op.week)
                const next = withSaved(current.current, saved, key)
                commit(next)
                scheduleWriteCache(targetPkg, next)
              }
            }
          }
          syncedAny = true
        } catch (err) {
          if (live.current !== targetPkg) return
          if (isOfflineOrNetworkError(err)) {
            setSaveStatus('offline')
            return
          }
          setSaveStatus('error')
          setQueueError(err instanceof Error ? err.message : 'Could not sync queued changes.')
          return
        }
      }
      if (live.current === targetPkg) {
        setSaveStatus('saved')
        setQueueError(null)
        if (syncedAny) void refresh()
      }
    } finally {
      flushingRef.current = false
    }
  }, [pkg, inOrder, commit, refresh, syncQueuedState])

  const enqueueOp = useCallback(async (op: QueuedMatOp) => {
    await matQueueStore.put(op)
    if (live.current === op.pkg) {
      const nextOps = [...queuedOpsRef.current, op]
      syncQueuedState(nextOps)
      setSaveStatus('offline')
    }
  }, [syncQueuedState])

  const discardPending = useCallback(async () => {
    await matQueueStore.clearPkg(pkg)
    if (live.current !== pkg) return
    pending.current.clear()
    syncQueuedState([])
    setQueueError(null)
    setSaveStatus('idle')
    // Drop cached state so refresh reloads cleanly from server without stale queued overlays.
    delete moduleMemory[pkg]
    delete moduleSyncedAtMs[pkg]
    delete moduleSyncedAtIso[pkg]
    current.current = null
    await refresh()
  }, [pkg, refresh, syncQueuedState])

  // Shows every part at once, then saves. Each part has its own pending key (one per field or
  // remark), so a newer edit to another field of the same row never hides this one from a reload.
  // When offline or on a transient network error (for queueable edits), keeps the change locally
  // and queues it for replay once back online. On server validation/permission failure, restores
  // only the parts no newer edit has replaced and reloads so the screen settles on server state.
  const edit = useCallback(async <T,>(
    id: string,
    parts: { key: string; apply: (s: MatState) => MatState; restore: (s: MatState) => MatState }[],
    save: () => Promise<T>,
    queueOp?: () => QueuedMatOp,
  ): Promise<{ queued: true; result?: undefined } | { queued: false; result: T }> => {
    const entries = parts.map((part) => {
      const entry = { apply: part.apply, ackedAt: null as number | null }
      pending.current.set(part.key, entry)
      return { ...part, entry }
    })
    commit(parts.reduce((s, part) => part.apply(s), loaded()))

    // Queue immediately if offline or if this item already has queued edits (preserving FIFO order).
    const mustQueue = !!queueOp && !devDataset() && (!isNavigatorOnline() || queuedOpsRef.current.some((o) => o.itemId === id))
    if (mustQueue) {
      const op = queueOp()
      await enqueueOp(op)
      for (const e of entries) if (pending.current.get(e.key) === e.entry) pending.current.delete(e.key)
      if (live.current === pkg && current.current) scheduleWriteCache(pkg, current.current)
      if (isNavigatorOnline()) void flushQueue()
      return { queued: true }
    }

    saves.current++
    setSaveStatus('saving')
    const finish = (nextStatus: SaveStatus) => {
      if (--saves.current === 0) setSaveStatus(nextStatus)
    }
    const mine = (e: (typeof entries)[number]) => pending.current.get(e.key) === e.entry
    try {
      const result = await inOrder(id, save)
      for (const e of entries) if (mine(e)) e.entry.ackedAt = fetches.current
      finish(queuedOpsRef.current.length > 0 ? 'offline' : 'saved')
      return { queued: false, result }
    } catch (err) {
      if (queueOp && !devDataset() && isOfflineOrNetworkError(err)) {
        const op = queueOp()
        await enqueueOp(op)
        for (const e of entries) if (mine(e)) pending.current.delete(e.key)
        finish('offline')
        return { queued: true }
      }
      let next = loaded(), restored = false
      for (const e of entries) if (mine(e)) { pending.current.delete(e.key); next = e.restore(next); restored = true }
      if (restored) commit(next)
      finish('error')
      void refresh()
      throw err
    } finally {
      if (live.current === pkg && current.current) scheduleWriteCache(pkg, current.current)
    }
  }, [pkg, commit, loaded, inOrder, refresh, enqueueOp, flushQueue])

  const itemOf = useCallback((id: string) => loaded().items.find((i) => i.id === id), [loaded])
  const fieldPart = useCallback((
    id: string,
    key: FieldKey,
    value: FieldValue | undefined,
    before: FieldValue | undefined,
    options?: { system?: boolean; beforeSystem?: FieldValue; beforeManual?: true },
  ) => {
    const sysSet = options?.system ? new Set<FieldKey>([key]) : undefined
    const restoreOrigins = {
      systemEdits: options?.beforeSystem !== undefined ? { [key]: options.beforeSystem } : undefined,
      manualEdits: options?.beforeManual ? { [key]: true as const } : undefined,
    }
    return {
      key: `cell:${id}:${key}`,
      apply: (s: MatState) => withFields(s, id, { [key]: value }, sysSet),
      restore: (s: MatState) => withFields(s, id, { [key]: before }, undefined, restoreOrigins),
    }
  }, [])
  const editsOf = useCallback((id: string) => (itemOf(id)?.edits ?? {}) as Record<string, FieldValue | undefined>, [itemOf])

  const setCell = useCallback(async (id: string, cell: FieldKey, value: FieldValue) => {
    const item = itemOf(id)
    const edits = (item?.edits ?? {}) as Record<string, FieldValue | undefined>
    const out = await edit(
      id,
      [fieldPart(id, cell, value, edits[cell], {
        beforeSystem: item?.systemEdits?.[cell],
        beforeManual: item?.manualEdits?.[cell],
      })],
      () => saveCell(id, cell, value),
      () => ({ id: createQueueOpId(), pkg, itemId: id, kind: 'cell', cell, value, createdAt: new Date().toISOString() }),
    )
    if (out.queued) return
    const saved = out.result
    if (saved?.log || saved?.net) {
      const next = withSaved(loaded(), saved)
      commit(next)
      if (live.current === pkg) scheduleWriteCache(pkg, next)
    }
  }, [pkg, edit, fieldPart, itemOf, commit, loaded])

  const setFields = useCallback(async (id: string, patch: Partial<Record<FieldKey, FieldValue>>) => {
    const keys = Object.keys(patch) as FieldKey[]
    if (keys.length === 0) return undefined
    const item = itemOf(id)
    const edits = (item?.edits ?? {}) as Record<string, FieldValue | undefined>
    const sysKeys = systemKeysOf(patch)
    let uploadedRefs = new Map<string, string>()
    const out = await edit(
      id,
      keys.map((k) => fieldPart(id, k, patch[k], edits[k], {
        system: sysKeys?.has(k),
        beforeSystem: item?.systemEdits?.[k],
        beforeManual: item?.manualEdits?.[k],
      })),
      async () => {
        const resolved = await resolvePatchImages(patch)
        uploadedRefs = resolved.replacements
        return saveFields(id, resolved.patch)
      },
      () => ({ id: createQueueOpId(), pkg, itemId: id, kind: 'fields', patch, createdAt: new Date().toISOString() }),
    )
    if (out.queued) return undefined
    const saved = out.result
    let next = loaded()
    if (uploadedRefs.size > 0) next = replaceLocalRefsInState(next, id, uploadedRefs)
    if (saved?.log || saved?.net) next = withSaved(next, saved)
    if (next !== loaded()) {
      commit(next)
      if (live.current === pkg) scheduleWriteCache(pkg, next)
    }
    return saved?.log
  }, [pkg, edit, fieldPart, itemOf, commit, loaded])

  const setRemark = useCallback(async (id: string, team: Team, body: string) => {
    const week = loaded().week
    const key = remarkKey(id, team, week)
    const before = loaded().remarks[key]
    const out = await edit(
      id,
      [{ key: `remark:${key}`, apply: (s) => withRemark(s, key, body), restore: (s) => withRemark(s, key, before) }],
      () => saveRemark(id, team, body),
      () => ({ id: createQueueOpId(), pkg, itemId: id, kind: 'remark', team, body, week, createdAt: new Date().toISOString() }),
    )
    if (out.queued) return
    const saved = out.result
    if (saved?.log || saved?.net) {
      const next = withSaved(loaded(), saved, key)
      commit(next)
      if (live.current === pkg) scheduleWriteCache(pkg, next)
    }
    if (saved.week !== week) {
      // The server filed it under its new week: take the copy off the old week and reload.
      const next = withRemark(loaded(), key, before)
      commit(next)
      if (live.current === pkg) scheduleWriteCache(pkg, next)
      await refresh()
    }
  }, [pkg, edit, loaded, commit, refresh])

  /** Reverts one activity entry cleanly: puts `before` back and removes the log row without writing a second activity entry. */
  const revertLog = useCallback(async (entry: MatLog) => {
    const before = entry.before
    if (!before) return
    const id = entry.itemId
    const removeLog = (s: MatState): MatState => ({ ...s, log: s.log.filter((l) => l.id !== entry.id) })
    const restoreLog = (s: MatState): MatState => ({ ...s, log: mergeLog(s.log, [entry]) })
    if (entry.kind === 'fields') {
      const patch = before as Partial<Record<FieldKey, FieldValue>>
      const keys = Object.keys(patch) as FieldKey[]
      const currentEdits = editsOf(id)
      const parts = [
        ...keys.map((k) => fieldPart(id, k, patch[k], currentEdits[k])),
        { key: `log:${entry.id}`, apply: removeLog, restore: restoreLog },
      ]
      const out = await edit(id, parts, () => revertLogEntry(entry.id))
      const res = out.result
      if (res?.edits) {
        const cur = loaded()
        const remainingLog = cur.log.filter((l) => l.id !== entry.id)
        const updated = cur.items.map((item) => item.id === id ? { ...item, edits: res.edits!, updatedAt: res.updatedAt, systemEdits: undefined, manualEdits: undefined } : item)
        const next: MatState = {
          ...cur,
          log: remainingLog,
          items: recoverEditOrigins(updated, cur.items, remainingLog),
        }
        commit(next)
        if (live.current === pkg) scheduleWriteCache(pkg, next)
      }
      return
    }
    const b = before as { team?: Team; week?: string; body?: string }
    const team = b.team
    if (!team) return
    const week = b.week ?? loaded().week
    const key = remarkKey(id, team, week)
    const prevBody = loaded().remarks[key]
    const nextBody = b.body ?? ''
    await edit(id, [
      { key: `remark:${key}`, apply: (s) => withRemark(s, key, nextBody), restore: (s) => withRemark(s, key, prevBody) },
      { key: `log:${entry.id}`, apply: removeLog, restore: restoreLog },
    ], () => revertLogEntry(entry.id))
  }, [pkg, edit, fieldPart, editsOf, loaded, commit])

  /** Reverts every edit and note made this week on one sheet back to their start-of-week values (D-100). */
  const resetWeek = useCallback(async (sheet: Extract<Sheet, 'id' | 'mep'>) => {
    const res = await resetSheetWeek(pkg, sheet)
    const cur = loaded()
    const sheetItemIds = new Set(cur.items.filter((i) => i.sheet === sheet && i.kind === 'item').map((i) => i.id))
    const weekStartMs = Date.parse(`${cur.week}T00:00:00+07:00`)
    const nowIso = new Date().toISOString()
    const items = cur.items.map((item) => {
      if (item.sheet !== sheet || item.kind !== 'item' || item.changedWeek !== cur.week) return item
      return { ...item, edits: item.weekEdits ? { ...item.weekEdits } : {}, changedWeek: null, weekEdits: null, systemEdits: undefined, manualEdits: undefined, updatedAt: nowIso }
    })
    const remarks = { ...cur.remarks }
    for (const key of Object.keys(remarks)) {
      if (!key.endsWith(`:${cur.week}`)) continue
      const itemId = key.slice(0, key.indexOf(':'))
      if (sheetItemIds.has(itemId)) remarks[key] = ''
    }
    const log = cur.log.filter((l) => !(sheetItemIds.has(l.itemId) && Date.parse(l.at) >= weekStartMs))
    const next: MatState = { ...cur, items: recoverEditOrigins(items, undefined, log), remarks, log }
    commit(next)
    scheduleWriteCache(pkg, next)
    return res
  }, [pkg, loaded, commit])

  /** Reverts one material's edits, notes, and activity from this week back to start-of-week values (D-101). */
  const resetItemWeek = useCallback(async (id: string) => {
    const res = await inOrder(id, () => resetItemWeekApi(id))
    const cur = loaded()
    const weekStartMs = Date.parse(`${cur.week}T00:00:00+07:00`)
    const nowIso = res.updatedAt || new Date().toISOString()
    const log = cur.log.filter((l) => !(l.itemId === id && Date.parse(l.at) >= weekStartMs))
    const items = cur.items.map((item) => {
      if (item.id !== id) return item
      const nextEdits = res.edits ?? (item.changedWeek === cur.week ? (item.weekEdits ? { ...item.weekEdits } : {}) : item.edits)
      return {
        ...item,
        edits: nextEdits,
        changedWeek: item.changedWeek === cur.week ? null : item.changedWeek,
        weekEdits: item.changedWeek === cur.week ? null : item.weekEdits,
        systemEdits: undefined,
        manualEdits: undefined,
        updatedAt: nowIso,
      }
    })
    const remarks = { ...cur.remarks }
    for (const key of Object.keys(remarks)) {
      if (key.startsWith(`${id}:`) && key.endsWith(`:${cur.week}`)) remarks[key] = ''
    }
    const next: MatState = { ...cur, items: recoverEditOrigins(items, cur.items, log), remarks, log }
    commit(next)
    scheduleWriteCache(pkg, next)
    return res
  }, [pkg, inOrder, loaded, commit])

  /** Adds a new material into a chosen section (or at the end of the sheet) and keeps local section bounds aligned. */
  const addItem = useCallback(async (input: Omit<NewMatItemInput, 'package'>) => {
    const created = await createMatItem({ package: pkg, ...input })
    const cur = loaded()
    const { items: nextItems, inserted } = insertIntoSheet(cur.items, input.sheet, input.sectionId, created.item)
    let nextState: MatState = { ...cur, items: nextItems }
    nextState = withSaved(nextState, created)
    commit(nextState)
    scheduleWriteCache(pkg, nextState)
    return inserted
  }, [pkg, loaded, commit])

  /** Adds a new section, location, or material category inside a parent section (or at the end of the sheet) (D-110). */
  const addSection = useCallback(async (input: Omit<NewMatSectionInput, 'package'>) => {
    const created = await createMatSection({ package: pkg, ...input })
    const cur = loaded()
    const { items: nextItems, inserted } = insertIntoSheet(cur.items, input.sheet, input.parentId, created.section)
    const nextState: MatState = { ...cur, items: nextItems }
    commit(nextState)
    scheduleWriteCache(pkg, nextState)
    return inserted
  }, [pkg, loaded, commit])

  /** Deletes a material (D-113). Shown once the server has done it. */
  const remove = useCallback(async (id: string) => {
    await inOrder(id, () => deleteMatItem(id))
    const next = withoutRows(loaded(), [id])
    commit(next)
    scheduleWriteCache(pkg, next)
  }, [pkg, inOrder, loaded, commit])

  useEffect(() => {
    live.current = pkg
    pending.current.clear()
    setQueueError(null)
    const cached = moduleMemory[pkg] ?? null
    current.current = cached
    if (cached) {
      setByPkg((prev) => prev[pkg] === cached ? prev : { ...prev, [pkg]: cached })
    }
    let cancelled = false
    const checkQueue = async () => {
      if (devDataset()) return
      const ops = await matQueueStore.list(pkg)
      if (cancelled || live.current !== pkg) return
      syncQueuedState(ops)
      if (ops.length > 0 && isNavigatorOnline()) {
        void flushQueue()
      }
    }
    if (isFreshPackage(pkg)) {
      setError(null)
      if (loads.current === 0) setLoading(false)
      void checkQueue()
      return () => { cancelled = true }
    }
    void refresh().then(() => {
      if (!cancelled && live.current === pkg && queuedOpsRef.current.length > 0 && isNavigatorOnline()) {
        void flushQueue()
      }
    })
    return () => { cancelled = true }
  }, [pkg, refresh, flushQueue, syncQueuedState])

  useEffect(() => {
    if (typeof addEventListener !== 'function') return
    const onOnline = () => {
      setOnline(true)
      if (queuedOpsRef.current.length > 0) void flushQueue()
      else void refresh()
    }
    const onOffline = () => {
      setOnline(false)
    }
    addEventListener('online', onOnline)
    addEventListener('offline', onOffline)
    return () => {
      removeEventListener('online', onOnline)
      removeEventListener('offline', onOffline)
    }
  }, [flushQueue, refresh])

  useEffect(() => {
    let hiddenAt: number | null = null
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now()
        return
      }
      if (hiddenAt !== null && Date.now() - hiddenAt > HIDDEN_REFRESH_MS) {
        if (queuedOpsRef.current.length > 0 && isNavigatorOnline()) void flushQueue()
        else void refresh()
      }
      hiddenAt = null
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [refresh, flushQueue])

  return {
    state, loading, error, saveStatus, online, pendingCount, queueError,
    refresh, retryPending: flushQueue, discardPending,
    setCell, setFields, setRemark, revertLog, resetWeek, resetItemWeek, addItem, addSection, remove,
  }
}
