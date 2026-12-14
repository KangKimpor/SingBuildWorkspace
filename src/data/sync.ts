import Dexie from 'dexie'
import { normalizeActivity } from '@/nbc/normalize'
import type { RealtimeChannel, Session } from '@supabase/supabase-js'
import { supabase, initializeSupabase, hasStoredSession } from '@/lib/supabase'
import { useWorkspaceUI } from '@/shell/workspace'
import { useAccount } from './account'
import { contentFields, contentOf, emptyContent, useWorkspace } from './index'
import { collections, db, purgedRows } from './persistence'
import type { Collection, Content, Pending, SnapshotMeta, SnapshotRow } from './persistence'
import type { WorkspacePage } from './types'
import * as files from './files'
import { changedFields, rebaseWrite } from './sync-merge'
import { allowedEmail, DOMAIN_ERROR } from '@/lib/emailDomain'

export { useAccount } from './account'
export type { AccountState } from './account'
type Data = Record<string, unknown>
type CloudCollection = Collection | 'profiles'
type Write = Pending & { original: Data }
type Row = { id: string; data: Data; updated_at: string }
const pending = new Map<string, Write>()
const versions = new Map<string, string>()
const EPOCH = '1970-01-01T00:00:00+00:00'
const FULL_RECONCILE_MS = 14 * 24 * 60 * 60 * 1000
// Rows deleted on the server never reach a device that only pulls newer rows. A snapshot whose last full read is older than this
// reads everything once more: BP02 Weekly 63 (12 Nov 2026) deleted 134 activities, BP04 Weekly 28 (19 Nov 2026) deleted 25
// activities, and D-48 fixes partial snapshots whose watermark advanced before batched fetches finished.
const RECONCILE_AFTER = Date.parse('2026-11-21T07:00:00Z')
const SNAPSHOT_DELAY_MS = 1200
/**
 * Collections large enough that a full reconcile should read only a small
 * `id,updated_at` manifest and then fetch the rows that actually changed.
 */
const MANIFEST_COLLECTIONS = new Set<CloudCollection>([
  'pages',
  'tasks',
  'nbc_activities',
  'nbc_submissions',
])
const MANIFEST_BATCH_SIZE = 150
const PAGE_SIZE = 1000
const HIDDEN_REALTIME_GRACE_MS = 60_000
/** PostgREST double-quoted filter literal for `.or(...)` values containing `:`, `+`, `,`, or parens. */
const pgQuote = (value: string) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
let applying = false, generation = 0, initialized = false, hydrated = false
let activeRun: Promise<void> | undefined
let realtime: RealtimeChannel | undefined
let retryTimer: ReturnType<typeof setTimeout> | undefined
let snapshotTimer: ReturnType<typeof setTimeout> | undefined
let hiddenTimer: ReturnType<typeof setTimeout> | undefined
let retry = 0, refreshRequested = false, refreshFull = false, refreshHardDeletes = false, live = false, wasLive = false, realtimePaused = false
// Incremental pulls resume from the newest row already seen in each collection. A
// snapshot with no watermarks predates delta sync and gets one full reconcile.
// Only pulls advance a watermark: an acknowledged own write is newer than rows another session may
// still be committing, and advancing past them would skip those rows on the next delta pull.
let watermarks = new Map<string, string>()
/** Delta pulls re-read this much before the watermark, for transactions that commit out of order. */
const WATERMARK_OVERLAP_MS = 10_000
function since(watermark: string) {
  const at = Date.parse(watermark)
  return Number.isFinite(at) && watermark !== EPOCH ? new Date(at - WATERMARK_OVERLAP_MS).toISOString() : watermark
}
let lastFullPull = 0
let cloudInitialization: Promise<void> | undefined
/**
 * Set while an account switch reads its IndexedDB snapshot. A sync started in that window (a
 * TOKEN_REFRESHED emitted during getSession after an idle hour, for example) would see no
 * watermarks and an empty store and pull every row cold, so it waits for the restore instead.
 */
let restoring: Promise<void> | undefined
const tabId = (() => {
  if (typeof navigator !== 'undefined' && navigator.locks) return crypto.randomUUID()
  try {
    const id = sessionStorage.getItem('kw-sync-tab') || crypto.randomUUID()
    sessionStorage.setItem('kw-sync-tab', id)
    return id
  } catch { return crypto.randomUUID() }
})()
const keyFor = (scope: string, collection: CloudCollection, id: string) => `${scope}:${collection}:${id}`
const recoveryKey = (scope: string) => `kw-cloud-pending:${scope}:${tabId}`
/** Journals can still hold writes to a retired collection; they are dropped, never uploaded. */
const retired = (write: Pending) => write.collection !== 'profiles' && !(collections as string[]).includes(write.collection)
// A native lock distinguishes an active tab's recovery journal from an abandoned one.
if (typeof navigator !== 'undefined' && navigator.locks) void navigator.locks.request(`kw-sync-tab:${tabId}`, () => new Promise<void>((release) => addEventListener('pagehide', () => release(), { once: true }))).catch(() => {})
// Closing or backgrounding the tab must not wait for the debounce, and
// localStorage is the reliable synchronous path while IndexedDB flushes in the
// background. A lost snapshot turns the next visit into a multi-megabyte pull.
addEventListener('pagehide', () => {
  saveRecovery()
  const scope = useWorkspace.getState().scope
  if (scope !== 'guest') flushSnapshot(scope)
})
addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    saveRecovery()
    const scope = useWorkspace.getState().scope
    if (scope !== 'guest') flushSnapshot(scope)
    if (scope !== 'guest' && realtime && !hiddenTimer) {
      hiddenTimer = setTimeout(() => {
        hiddenTimer = undefined
        if (document.visibilityState !== 'hidden') return
        const ch = realtime
        if (!ch) return
        realtime = undefined
        live = false
        wasLive = false
        realtimePaused = true
        useAccount.setState({ realtimeScope: '' })
        void supabase?.removeChannel(ch)
      }, HIDDEN_REALTIME_GRACE_MS)
    }
  } else if (document.visibilityState === 'visible') {
    clearTimeout(hiddenTimer)
    hiddenTimer = undefined
    if (realtimePaused) {
      realtimePaused = false
      const session = useAccount.getState().session
      const scope = useWorkspace.getState().scope
      if (session && supabase && scope !== 'guest' && scope === session.user.id) {
        const current = generation
        void supabase.realtime.setAuth(session.access_token).then(() => {
          if (current !== generation || realtimePaused) return
          useAccount.setState({ realtimeScope: scope })
          subscribeWorkspaceChannel(scope, current)
          void syncWorkspace()
        })
      }
    }
  }
})

function profile(content: Content): Data {
  return { scratchpad: content.scratchpad, taskViews: content.taskViews ?? [] }
}
function normalize(content: Content): Content {
  return { ...contentFields(content), taskViews: content.taskViews ?? [], projects: content.projects.map((p) => ({ ...p, workspace: p.workspace === 'team' ? 'team' : 'personal' })) }
}
export function changedAppliedActivityIds(
  appliedEntries: { activityId?: string; progress?: number; previous?: number; remark?: string; previousRemark?: string }[] | undefined,
): Set<string> {
  const ids = new Set<string>()
  for (const e of appliedEntries ?? []) {
    if (!e.activityId) continue
    const progressChanged = typeof e.progress === 'number' && typeof e.previous === 'number' && Math.abs(e.progress - e.previous) > 1e-12
    const remarkChanged = (e.remark ?? '').trim() !== (e.previousRemark ?? '').trim()
    if (progressChanged || remarkChanged) ids.add(e.activityId)
  }
  return ids
}

function compactSubmissionPayload(payload: Data): Data {
  const rawEntries = (payload as { entries?: unknown[] })?.entries
  const rest = { ...payload }
  // The server preserves old.data->'appliedEntries' via coalesce(old.data, '{}'); never re-upload it on draft saves.
  delete rest.appliedEntries
  if (!Array.isArray(rawEntries) || rawEntries.length <= 1) return rest
  const appliedIds = changedAppliedActivityIds(
    (payload as { appliedEntries?: { activityId?: string; progress?: number; previous?: number; remark?: string; previousRemark?: string }[] })?.appliedEntries,
  )
  const changedEntriesOnly = (rawEntries as { activityId?: string; progress: number; previous: number; remark?: string }[]).filter(
    (e) => Math.abs(e.progress - e.previous) > 1e-12 || (e.remark && e.remark.trim().length > 0) || (e.activityId && appliedIds.has(e.activityId)),
  )
  return { ...rest, entries: changedEntriesOnly }
}
/**
 * Write only the pending-write journal. The full workspace lives in IndexedDB;
 * serialising it into localStorage on every keystroke was the editor's worst stall.
 */
function saveRecovery(): boolean {
  const scope = useWorkspace.getState().scope
  if (restoring || scope === 'guest') return true
  const key = recoveryKey(scope)
  try {
    if (!pending.size) {
      localStorage.removeItem(key)
    } else {
      try {
        localStorage.setItem(key, JSON.stringify([...pending.values()]))
      } catch {
        // Pending write queue might be large; try storing without large redundant entry lists.
        const compact = [...pending.values()].map((p) => p.collection === 'nbc_submissions' ? { ...p, data: compactSubmissionPayload(p.data) } : p)
        localStorage.setItem(key, JSON.stringify(compact))
      }
    }
    if (useWorkspace.getState().storageError) useWorkspace.setState({ storageError: false })
    return true
  } catch {
    if (typeof indexedDB === 'undefined') {
      useWorkspace.setState({ storageError: true })
      return false
    }
    return true
  }
}
type Snapshot = { content: Content; watermarks?: Record<string, string>; lastFullPull?: string; legacy: boolean }
/**
 * Read an account's local snapshot: one IndexedDB record per row plus a meta record (D-37), or the
 * older single whole-workspace record, which the next write converts and removes.
 */
async function readSnapshot(scope: string): Promise<Snapshot | undefined> {
  const meta = await db.meta?.get(scope)
  if (meta) {
    const content: Content = { pages: [], projects: [], tasks: [], nbc_activities: [], nbc_submissions: [], nbc_summaries: [], scratchpad: meta.scratchpad ?? '', taskViews: meta.taskViews ?? [] }
    const primary = db.rows.where('[scope+collection+id]') as {
      between?: (lower: unknown, upper: unknown) => { toArray: () => Promise<SnapshotRow[]> }
    }
    const allRows = typeof primary.between === 'function'
      ? await primary.between([scope, Dexie.minKey, Dexie.minKey], [scope, Dexie.maxKey, Dexie.maxKey]).toArray()
      : await db.rows.where('scope').equals(scope).toArray()
    for (const { collection, row } of allRows) {
      if ((collections as string[]).includes(collection)) (content[collection] as unknown[]).push(row)
    }
    return { content, watermarks: meta.watermarks, lastFullPull: meta.lastFullPull, legacy: false }
  }
  const legacy = await db.snapshots.get(scope)
  return legacy ? { ...legacy, legacy: true } : undefined
}
/**
 * The rows last handed to IndexedDB, by object identity. Store updates replace only the rows they
 * change, so comparing references finds every changed row without serialising the 17k-row BOQ, and
 * a snapshot write costs only the rows that changed instead of a 26 MB structured clone.
 */
let written: { scope: string; arrays: Map<Collection, readonly unknown[]>; rows: Map<Collection, Map<string, unknown>>; full: boolean; dropLegacy: boolean } | undefined
/** Treat the current store content as what IndexedDB already holds (right after a restore). */
function markWritten(scope: string, dropLegacy: boolean) {
  const state = useWorkspace.getState()
  written = { scope, arrays: new Map(), rows: new Map(), full: dropLegacy, dropLegacy }
  if (dropLegacy) return // A converted snapshot is written in full on the next write.
  for (const collection of collections) {
    const list = (state[collection] ?? []) as unknown as { id: string }[]
    written.arrays.set(collection, list)
    written.rows.set(collection, new Map(list.map((row) => [row.id, row])))
  }
}
/**
 * Writes run one at a time and the baseline advances only after a write commits, so a failed write
 * can never be followed by a meta record whose watermarks claim rows that were not stored.
 */
let snapshotQueue: Promise<void> = Promise.resolve()
function persistSnapshot(scope: string): Promise<void> {
  snapshotQueue = snapshotQueue.then(() => writeChangedRows(scope), () => writeChangedRows(scope))
  return snapshotQueue
}
function writeChangedRows(scope: string): Promise<void> {
  if (restoring || scope !== useWorkspace.getState().scope || scope === 'guest') return Promise.resolve()
  const state = useWorkspace.getState()
  const base = written && written.scope === scope ? written : undefined
  const full = !base || base.full, dropLegacy = !!base?.dropLegacy
  const next = { scope, arrays: new Map(base?.arrays), rows: new Map(base?.rows), full: false, dropLegacy: false }
  const puts: SnapshotRow[] = [], deletes: [string, string, string][] = []
  for (const collection of collections) {
    const list = (state[collection] ?? []) as unknown as { id: string }[]
    if (!full && base!.arrays.get(collection) === list) continue
    const before = full ? new Map<string, unknown>() : base!.rows.get(collection) ?? new Map<string, unknown>(), after = new Map<string, unknown>()
    for (const row of list) {
      after.set(row.id, row)
      if (before.get(row.id) !== row) puts.push({ scope, collection, id: row.id, row })
    }
    for (const id of before.keys()) if (!after.has(id)) deletes.push([scope, collection, id])
    next.arrays.set(collection, list)
    next.rows.set(collection, after)
  }
  const meta: SnapshotMeta = {
    scope, scratchpad: state.scratchpad, taskViews: state.taskViews ?? [],
    watermarks: Object.fromEntries(watermarks) as Record<string, string>,
    lastFullPull: lastFullPull ? new Date(lastFullPull).toISOString() : undefined,
  }
  // A failed write leaves no baseline, so the next write replaces the whole snapshot.
  const failed = () => { if (written === base) written = undefined }
  try {
    return db.transaction('rw', db.rows, db.meta, db.snapshots, async () => {
      if (full) await db.rows.where('scope').equals(scope).delete()
      if (puts.length) await db.rows.bulkPut(puts)
      if (deletes.length) await db.rows.bulkDelete(deletes)
      await db.meta.put(meta)
      if (dropLegacy) await db.snapshots.delete(scope)
    }).then(() => { if (written === base) written = next }, failed)
  } catch {
    // IndexedDB can be missing or closed (private windows, blocked storage); the cloud path goes on.
    failed()
    return Promise.resolve()
  }
}
async function writeSnapshot(scope: string) {
  clearTimeout(snapshotTimer)
  snapshotTimer = undefined
  // Cache failure must never prevent a server write or its acknowledgement.
  await persistSnapshot(scope)
}
function flushSnapshot(scope: string) {
  clearTimeout(snapshotTimer)
  snapshotTimer = undefined
  void persistSnapshot(scope)
}
/** Coalesce full-workspace clones so typing does not clone an 8 MB BOQ per key. */
function cacheSnapshot(scope: string) {
  if (scope !== useWorkspace.getState().scope || scope === 'guest') return
  saveRecovery()
  clearTimeout(snapshotTimer)
  snapshotTimer = setTimeout(() => { snapshotTimer = undefined; whenIdle(() => void writeSnapshot(scope)) }, SNAPSHOT_DELAY_MS)
}
/** Run the large snapshot write between interactions instead of in the middle of typing or scrolling. */
function whenIdle(callback: () => void) {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(callback, { timeout: 2000 })
  else callback()
}
function queueRow(scope: string, collection: CloudCollection, id: string, before: Data, after: Data) {
  const key = keyFor(scope, collection, id), previous = pending.get(key)
  pending.set(key, { key, scope, collection, id, data: after, original: previous?.original ?? before, base: previous ? previous.base : versions.get(key) ?? (typeof before.updatedAt === 'string' ? before.updatedAt : null), version: crypto.randomUUID() })
}
function queueChanges(next: Content, previous: Content) {
  const scope = useWorkspace.getState().scope
  for (const collection of collections) {
    if (next[collection] === previous[collection]) continue
    const old = new Map((previous[collection] ?? []).map((row) => [row.id, row]))
    for (const row of next[collection] ?? []) {
      const before = old.get(row.id)
      // Store updates replace only the rows they change, so an identical object is unchanged.
      // Skipping it avoids serialising every row of a 17k-activity BOQ twice per edit.
      if (row !== before && JSON.stringify(row) !== JSON.stringify(before)) queueRow(scope, collection, row.id, (before ?? {}) as unknown as Data, row as unknown as Data)
    }
    if (collection === 'pages' || collection === 'tasks') {
      for (const row of purgedRows(collection, previous, next)) {
        const key = keyFor(scope, collection, row.id), queued = pending.get(key)
        pending.set(key, { key, scope, collection, id: row.id, data: { id: row.id }, original: row as unknown as Data, version: crypto.randomUUID(), base: queued ? queued.base : versions.get(key) ?? null, remove: true })
      }
    }
  }

  if (JSON.stringify(profile(next)) !== JSON.stringify(profile(previous))) queueRow(scope, 'profiles', scope, profile(previous), { id: scope, ...profile(next) })
  cacheSnapshot(scope)
  void syncWorkspace(false)
}
export function pendingCollectionIds(collection: Collection) {
  const scope = useWorkspace.getState().scope
  return new Set([...pending.values()].filter((p) => p.scope === scope && p.collection === collection).map((p) => p.id))
}
export function acknowledgeSavedRow(scope: string, collection: CloudCollection, id: string, row: Row) {
  if (scope !== useWorkspace.getState().scope) return
  const key = keyFor(scope, collection, id)
  versions.set(key, row.updated_at)
  pending.delete(key)
  void db.outbox.delete(key).catch(() => {})
  applyRow(collection, row, id)
  cacheSnapshot(scope)
}
export async function reassignNbcActivities(projectId: string, ids: string[], handler: string, expected: Record<string, string>) {
  const scope = useWorkspace.getState().scope
  if (scope === 'guest' || !supabase || !useAccount.getState().session) throw new Error('Sign in before reassigning activities.')
  const { data, error } = await supabase.rpc('kw_nbc_reassign_activities', {
    p_project_id: projectId,
    p_activity_ids: ids,
    p_handler: handler,
    p_expected: expected,
  })
  if (error) throw error
  const result = data as { conflict?: boolean; rows?: (Partial<Row> & { id: string; updated_at: string; editor?: string })[] } | null
  if (result?.conflict) throw new Error('Activities changed in another session. Reload and try again.')
  if (!result?.rows || result.rows.length !== ids.length) throw new Error('The server did not confirm every assignment.')
  const saved = new Map(result.rows.map((row) => [row.id, row]))
  for (const row of result.rows) {
    const key = keyFor(scope, 'nbc_activities', row.id)
    versions.set(key, row.updated_at)
    pending.delete(key)
    void db.outbox.delete(key).catch(() => {})
  }
  applyRemotePatch({ nbc_activities: (useWorkspace.getState().nbc_activities ?? []).map((activity) => {
    const row = saved.get(activity.id)
    if (!row) return activity
    if (row.data) return rowEntity('nbc_activities', row as Row)
    const entry = {
      id: crypto.randomUUID(),
      at: row.updated_at,
      recordedAt: row.updated_at,
      editor: row.editor ?? scope,
      previous: activity.progress,
      progress: activity.progress,
      remark: activity.remark,
      handler,
    }
    return {
      ...activity,
      handler,
      updatedAt: row.updated_at,
      history: [...(activity.history ?? []), entry],
    }
  }) as unknown as Content['nbc_activities'] })
  cacheSnapshot(scope)
}
export async function initializeData() {
  if (initialized) return
  initialized = true
  try { void navigator.storage?.persist?.().catch(() => {}) } catch { /* ignore */ }
  useWorkspace.subscribe((state, previous) => {
    if (!applying && state.scope !== 'guest' && state.scope === previous.scope && (
      collections.some((c) => state[c] !== previous[c]) || state.scratchpad !== previous.scratchpad || state.taskViews !== previous.taskViews
    )) queueChanges(contentOf(state), contentOf(previous))
  })
  addEventListener('online', () => { void syncWorkspace() })
  addEventListener('offline', () => { if (useWorkspace.getState().scope !== 'guest') useWorkspace.setState({ sync: { kind: 'offline', pending: pending.size } }) })
  if (hasStoredSession() || /^\/settings\/(account|accounts)/.test(location.pathname)) {
    // Skip guest IndexedDB read when a stored session exists; switchAccount immediately replaces it.
    if (!hasStoredSession()) {
      try { const guest = await db.snapshots.get('guest'); if (guest && !localStorage.getItem('kw-workspace-v1') && useWorkspace.getState().scope === 'guest') applyRemotePatch(normalize(guest.content)) } catch { /* In-memory only. */ }
    }
    await initializeCloud()
  } else {
    try {
      const guest = await db.snapshots.get('guest')
      if (guest && !localStorage.getItem('kw-workspace-v1')) applyRemotePatch(normalize(guest.content))
    } catch { /* The demo can work in memory when browser storage is unavailable. */ }
    useAccount.setState({ ready: true })
  }
}
export function initializeCloud() {
  if (cloudInitialization) return cloudInitialization
  useAccount.setState({ ready: false, error: '' })
  cloudInitialization = (async () => {
    const client = await initializeSupabase()
    if (!client) { useAccount.setState({ ready: true }); return }
    let bootstrappingAuth = true
    client.auth.onAuthStateChange((event, session) => {
      if (event === 'INITIAL_SESSION') return
      if (event === 'PASSWORD_RECOVERY') useAccount.setState({ recovering: true })
      if (bootstrappingAuth && (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN')) {
        if (session) {
          useAccount.setState({ session })
          void supabase?.realtime.setAuth(session.access_token)
        }
        return
      }
      if (
        (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') &&
        session &&
        session.user.id === useWorkspace.getState().scope &&
        (event === 'TOKEN_REFRESHED' || live || realtimePaused)
      ) {
        useAccount.setState({ session })
        void supabase?.realtime.setAuth(session.access_token)
        return
      }
      setTimeout(() => void switchAccount(session), 0)
    })
    const { data, error } = await client.auth.getSession()
    bootstrappingAuth = false
    if (error) useAccount.setState({ error: error.message })
    await switchAccount(data.session)
    useAccount.setState({ ready: true })
  })().catch((error) => {
    cloudInitialization = undefined
    useAccount.setState({ ready: true, error: error instanceof Error ? error.message : 'Could not connect to your account.' })
  })
  return cloudInitialization
}
function subscribeWorkspaceChannel(scope: string, current: number) {
  if (!supabase || current !== generation) return
  if (realtime) {
    const old = realtime
    realtime = undefined
    void supabase.removeChannel(old)
  }
  const channel = supabase.channel(`kw-workspace:${scope}`, { config: { private: true } })
  realtime = channel
  // The server broadcasts only {collection, rows:[{id, updated_at}]} per write statement (D-37). Rows this
  // client already holds at that version (its own acknowledged writes, mostly) are never downloaded.
  channel.on('broadcast', { event: 'UPSERT' }, (message) => {
    if (current !== generation || channel !== realtime) return
    const payload = (message as { payload?: ChangeNotice } | undefined)?.payload
    if (payload?.collection && WORKSPACE_TOPIC_COLLECTIONS.has(payload.collection as CloudCollection)) receiveChangeNotice(payload.collection as CloudCollection, payload)
  })
  // Deletes carry the collection and id (kw_private.workspace_deleted).
  channel.on('broadcast', { event: 'DELETE' }, (message) => {
    if (current !== generation || channel !== realtime) return
    const payload = (message as { payload?: { collection?: string; id?: string } } | undefined)?.payload
    if (payload?.id && (payload.collection === 'pages' || payload.collection === 'tasks' || payload.collection === 'projects')) {
      applyDeletedRow(payload.collection, payload.id)
      return
    }
    void refreshCollections(['pages', 'tasks'], { full: true })
  })
  channel.subscribe((status) => {
    if (current !== generation || channel !== realtime) return
    const reconnect = wasLive
    live = status === 'SUBSCRIBED'
    if (live) {
      wasLive = true
      // A reconnected channel missed broadcasts, so reconcile hard deletes in the same pass as deltas.
      if (reconnect) {
        refreshHardDeletes = true
        void syncWorkspace(true)
      } else if (!activeRun && useWorkspace.getState().sync.kind !== 'saving') {
        useWorkspace.setState({ sync: pending.size ? { kind: 'saving' } : { kind: 'saved' } })
      }
    } else if (['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'].includes(status)) {
      refreshRequested = true
      useWorkspace.setState({ sync: { kind: 'error', reason: 'Live updates disconnected. Reconnecting; pending changes are retained.' } })
    }
  })
}
async function switchAccount(session: Session | null) {
  // Accounts outside @singbuild.com are signed straight back out; the server refuses to create them too.
  if (session && !allowedEmail(session.user.email)) {
    void supabase?.auth.signOut()
    useAccount.setState({ error: DOMAIN_ERROR })
    session = null
  }
  const scope = session?.user.id ?? 'guest'
  const previousScope = useWorkspace.getState().scope
  useAccount.setState({ session })
  if (scope === previousScope) {
    if (session) {
      await supabase?.realtime.setAuth(session.access_token)
      if (!live && !realtimePaused) void syncWorkspace()
    }
    return
  }
  saveRecovery()
  if (previousScope !== 'guest') flushSnapshot(previousScope)
  try {
    if ('clearSignedUrlCache' in files && typeof files.clearSignedUrlCache === 'function') files.clearSignedUrlCache()
  } catch { /* test mocks may omit clearSignedUrlCache */ }
  useAccount.setState({ realtimeScope: '' })
  const current = ++generation
  clearTimeout(retryTimer)
  clearTimeout(hiddenTimer); hiddenTimer = undefined
  if (realtime) { const old = realtime; realtime = undefined; void supabase?.removeChannel(old) }
  pending.clear(); versions.clear(); hydrated = false; live = false; wasLive = false; realtimePaused = false; retry = 0
  notices.clear(); clearTimeout(noticeTimer); noticeTimer = undefined
  watermarks = new Map(); lastFullPull = 0
  activeRun = undefined; refreshRequested = false; refreshFull = false; refreshHardDeletes = false
  useWorkspaceUI.setState({ commandOpen: false, toast: null })
  // Clear the previous account synchronously, before any asynchronous initialization.
  applyRemotePatch({ ...structuredClone(emptyContent) })
  useWorkspace.setState({ scope, sync: scope === 'guest' ? { kind: 'saved' } : { kind: 'saving' }, storageError: false })
  let restored!: () => void
  const restore = new Promise<void>((resolve) => { restored = resolve })
  restoring = restore
  try {
    if (scope === 'guest') {
      const raw = localStorage.getItem('kw-workspace-v1')
      if (raw) applyRemotePatch(normalize(JSON.parse(raw)))
      // A project too large for localStorage (BP02) is kept only in the IndexedDB snapshot.
      else { const snapshot = await db.snapshots.get('guest'); if (current !== generation) return; if (snapshot) applyRemotePatch(normalize(snapshot.content)) }
    } else {
      const snapshot = await readSnapshot(scope).catch(() => undefined)
      if (current !== generation) return
      written = undefined
      if (snapshot) {
        watermarks = new Map(Object.entries(snapshot.watermarks ?? {}))
        lastFullPull = snapshot.lastFullPull ? Date.parse(snapshot.lastFullPull) || Date.now() : (watermarks.size > 0 ? Date.now() : 0)
        // A snapshot with watermarks can resume incrementally instead of pulling 8 MB of BOQ again.
        hydrated = watermarks.size > 0 && (Date.parse(snapshot.lastFullPull ?? '') || 0) >= RECONCILE_AFTER
        const normalized = normalize(snapshot.content)
        for (const col of collections) {
          for (const item of (normalized[col] ?? []) as { id?: string; updatedAt?: string }[]) {
            if (item?.id && item.updatedAt) versions.set(keyFor(scope, col, item.id), item.updatedAt)
          }
        }
        const profileWatermark = watermarks.get('profiles')
        if (profileWatermark && profileWatermark !== EPOCH) {
          versions.set(keyFor(scope, 'profiles', scope), profileWatermark)
        }
        applyRemotePatch(normalized)
        markWritten(scope, snapshot.legacy)
      }
      // The full-workspace localStorage cache is obsolete; IndexedDB holds the snapshot.
      try { for (const key of Object.keys(localStorage)) if (key.startsWith('kw-cloud-cache:')) localStorage.removeItem(key) } catch { /* ignore */ }
      const writes: Write[] = JSON.parse(localStorage.getItem(recoveryKey(scope)) || '[]')
      for (const write of writes) if (write.scope === scope && !retired(write)) { pending.set(write.key, write); applyRow(write.collection, write.remove ? null : { id: write.id, data: write.data, updated_at: String(write.data.updatedAt || '') }, write.id) }
    }
  } catch { /* An invalid cache cannot replace cloud content. */ } finally {
    if (restoring === restore) restoring = undefined
    restored()
  }
  if (current !== generation) return
  if (!session || !supabase) return
  await supabase.realtime.setAuth(session.access_token)
  if (current !== generation) return
  useAccount.setState({ realtimeScope: scope })
  subscribeWorkspaceChannel(scope, current)
  // Recovery work does not gate online writes.
  void recoverAbandoned(scope, current)
  void recoverLegacy(scope, current)
  if (hydrated) {
    // Hydrated local snapshot is ready to render immediately; refresh deltas in the background.
    useAccount.setState({ ready: true })
    void syncWorkspace()
  } else {
    await syncWorkspace()
  }
}
async function recoverAbandoned(scope: string, current: number) {
  if (!navigator.locks) return
  const prefix = `kw-cloud-pending:${scope}:`
  try {
    const keys = Object.keys(localStorage).filter((key) => key.startsWith(prefix) && key !== recoveryKey(scope))
    for (const key of keys) await navigator.locks.request(`kw-sync-tab:${key.slice(prefix.length)}`, { ifAvailable: true }, (lock) => {
      if (!lock || current !== generation) return
      const writes: Write[] = JSON.parse(localStorage.getItem(key) || '[]')
      for (const write of writes) {
        if (write.scope !== scope || retired(write)) continue
        const existing = pending.get(write.key)
        if (existing && JSON.stringify(existing.data) !== JSON.stringify(write.data)) recoverConflict(write)
        else {
          pending.set(write.key, write)
          applyRow(write.collection, write.remove ? null : { id: write.id, data: write.data, updated_at: String(write.data.updatedAt || '') }, write.id)
        }
      }
      if (saveRecovery()) localStorage.removeItem(key)
    })
    if (current === generation && pending.size) void syncWorkspace()
  } catch { /* Keep unreadable recovery journals for manual backup. */ }
}
async function recoverLegacy(scope: string, current: number) {
  try {
    const old = await db.outbox.where('scope').equals(scope).toArray().catch(() => [] as Pending[])
    const legacy = localStorage.getItem(`kw-recovery:${scope}`)
    const snapshot = legacy ? await readSnapshot(scope).catch(() => undefined) : null
    if (current !== generation) return
    for (const item of old) if (retired(item)) void db.outbox.delete(item.key).catch(() => {}); else if (!pending.has(item.key)) pending.set(item.key, { ...item, original: {} })
    if (legacy) {
      const recovered = normalize(JSON.parse(legacy))
      queueChanges(recovered, snapshot?.content ?? emptyContent)
      if (saveRecovery()) localStorage.removeItem(`kw-recovery:${scope}`)
    }
    if (old.length) { saveRecovery(); void syncWorkspace() }
  } catch { /* IndexedDB is optional for the cloud path. */ }
}
function laterStamp(a: string | undefined, b: string | undefined): string | undefined {
  if (!a) return b
  if (!b) return a
  const at = Date.parse(a), bt = Date.parse(b)
  if (Number.isFinite(at) && Number.isFinite(bt) && at !== bt) return at > bt ? a : b
  return a > b ? a : b
}
function rowEntity(collection: CloudCollection, row: Row): Data {
  return { ...(collection === 'nbc_activities' ? normalizeActivity(row.data) : row.data), ...(collection === 'projects' ? { workspace: row.data.workspace === 'team' ? 'team' : 'personal' } : {}), id: row.id, updatedAt: row.updated_at }
}
/**
 * Apply one Realtime row without re-reading its collection. A pending local write
 * owns the row until its acknowledgement, and an event older than the version we
 * already rendered is ignored.
 */
export function applyRealtimeRow(collection: CloudCollection, incoming: { id?: string; data?: Data; updated_at?: string }): boolean {
  const scope = useWorkspace.getState().scope
  if (scope === 'guest' || !incoming.data || !incoming.updated_at) return false
  const id = collection === 'profiles' ? scope : String(incoming.id ?? incoming.data.id ?? '')
  if (!id) return false
  const key = keyFor(scope, collection, id)
  if (pending.has(key)) return false
  const seen = versions.get(key)
  if (seen && laterStamp(incoming.updated_at, seen) !== incoming.updated_at) return false
  versions.set(key, incoming.updated_at)
  applyRow(collection, { id, data: incoming.data, updated_at: incoming.updated_at }, id)
  cacheSnapshot(scope)
  return true
}
/** Apply a `DELETE` broadcast from a company project topic ({collection, rows:[{id}]}). */
export function receiveDeleteNotice(collection: CloudCollection, notice: ChangeNotice) {
  if (notice.refresh) { void refreshCollections([collection as Collection], { full: true }); return }
  for (const row of notice.rows ?? []) if (row.id) applyDeletedRow(collection, row.id)
}
/** Remove a row whose server delete has no table id in the broadcast payload. */
export function applyDeletedRow(collection: CloudCollection, id: string) {
  const scope = useWorkspace.getState().scope
  if (scope === 'guest') return
  const key = keyFor(scope, collection, id)
  pending.delete(key)
  versions.delete(key)
  applyRow(collection, null, id)
  cacheSnapshot(scope)
}
/** Payload of the `UPSERT` broadcasts sent by kw_private.broadcast_changes(). */
export type ChangeNotice = { collection?: string; rows?: { id?: string; updated_at?: string }[]; refresh?: boolean }
const WORKSPACE_TOPIC_COLLECTIONS = new Set<CloudCollection>(['pages', 'tasks', 'projects', 'profiles'])
const NBC_TOPIC_COLLECTIONS = new Set<CloudCollection>(['nbc_activities', 'nbc_submissions', 'nbc_summaries', 'projects'])
export const NOTICE_DELAY_MS = 150
type NoticeBatch = { collection: CloudCollection; projectId?: string; ids: Map<string, string>; refresh: boolean }
const notices = new Map<string, NoticeBatch>()
let noticeTimer: ReturnType<typeof setTimeout> | undefined
/** Whether a broadcast `updated_at` is newer than the version this client already renders. */
function isNewer(incoming: string, seen: string | undefined) {
  if (!seen) return true
  if (incoming === seen) return false
  const a = Date.parse(incoming), b = Date.parse(seen)
  // Postgres stamps carry microseconds; equal milliseconds fall back to the (identically formatted) strings.
  if (Number.isFinite(a) && Number.isFinite(b) && a !== b) return a > b
  return incoming > seen
}
/**
 * Queue the rows named by a change broadcast. Notices are coalesced for {@link NOTICE_DELAY_MS}, so a
 * burst of statements (a Confirm writes a submission, its activities and two summaries) becomes one
 * request and one store update per collection instead of one re-render per row.
 */
export function receiveChangeNotice(collection: CloudCollection, notice: ChangeNotice, projectId?: string) {
  const scope = useWorkspace.getState().scope
  if (scope === 'guest') return
  if (!(projectId ? NBC_TOPIC_COLLECTIONS : WORKSPACE_TOPIC_COLLECTIONS).has(collection)) return
  const key = `${collection}:${projectId ?? ''}`
  const batch = notices.get(key) ?? { collection, projectId, ids: new Map<string, string>(), refresh: false }
  if (notice.refresh) batch.refresh = true
  for (const row of notice.rows ?? []) {
    const id = collection === 'profiles' ? scope : row.id
    if (!id || !row.updated_at) continue
    const rowKey = keyFor(scope, collection, id)
    // A pending local write owns the row until it is acknowledged.
    if (pending.has(rowKey) || !isNewer(row.updated_at, versions.get(rowKey))) continue
    batch.ids.set(id, laterStamp(batch.ids.get(id), row.updated_at)!)
  }
  if (!batch.refresh && !batch.ids.size) return
  notices.set(key, batch)
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => { noticeTimer = undefined; void flushNotices() }, NOTICE_DELAY_MS)
}
async function flushNotices() {
  if (!supabase || !useAccount.getState().session || useWorkspace.getState().scope === 'guest' || !notices.size) return
  if (!navigator.onLine) { refreshRequested = true; notices.clear(); return }
  // Pulls and fetches share one run so neither applies a collection read before the other's write.
  while (activeRun) await activeRun
  if (!hydrated) { refreshRequested = true; notices.clear(); void syncWorkspace(); return }
  const current = generation, scope = useWorkspace.getState().scope
  const batches = [...notices.values()]
  notices.clear()
  // Re-check versions after activeRun completes so rows already downloaded by refreshCollections are never fetched twice.
  const hasWork = batches.some((batch) => {
    if (batch.refresh) return true
    for (const [id, at] of batch.ids) {
      const rowKey = keyFor(scope, batch.collection, id)
      if (!pending.has(rowKey) && isNewer(at, versions.get(rowKey))) return true
    }
    return false
  })
  if (!hasWork) return
  let finished = false, run: Promise<void> | undefined
  run = (async () => {
    try {
      let anyFetched = false
      for (const batch of batches) {
        if (current !== generation) return
        if (batch.refresh) {
          anyFetched = true
          await pullCloud(scope, current, [batch.collection], false, batch.projectId)
          continue
        }
        const staleIds: string[] = []
        for (const [id, at] of batch.ids) {
          const rowKey = keyFor(scope, batch.collection, id)
          if (!pending.has(rowKey) && isNewer(at, versions.get(rowKey))) staleIds.push(id)
        }
        if (!staleIds.length) continue
        anyFetched = true
        await fetchRows(scope, current, batch.collection, staleIds, batch.projectId)
      }
      if (anyFetched && current === generation) cacheSnapshot(scope)
    } catch { refreshRequested = true }
    finally {
      finished = true
      if (activeRun === run) activeRun = undefined
      if (current === generation && (pending.size || refreshRequested)) queueMicrotask(() => void syncWorkspace(false))
    }
  })()
  if (!finished) activeRun = run
  return run
}
async function fetchRows(scope: string, current: number, collection: CloudCollection, ids: string[], projectId?: string) {
  if (!ids.length) return
  if (collection === 'profiles') {
    const result = await supabase!.from('kw_profiles').select('id,data,updated_at').eq('user_id', scope).maybeSingle()
    if (result.error) throw result.error
    if (current !== generation) return
    const row = result.data as Row | null, key = keyFor(scope, collection, scope)
    if (row && !pending.has(key) && isNewer(row.updated_at, versions.get(key))) { versions.set(key, row.updated_at); applyRow(collection, row, scope) }
    return
  }
  const fetched: Row[] = []
  for (let i = 0; i < ids.length; i += MANIFEST_BATCH_SIZE) {
    let query = supabase!.from(`kw_${collection}`).select('id,data,updated_at')
    if (collection !== 'projects' && !collection.startsWith('nbc_')) query = query.eq('user_id', scope)
    if (projectId && collection.startsWith('nbc_')) query = query.eq('project_id', projectId)
    const result = await query.in('id', ids.slice(i, i + MANIFEST_BATCH_SIZE))
    if (result.error) throw result.error
    if (current !== generation) return
    fetched.push(...(result.data as Row[]))
  }
  const list = new Map(((useWorkspace.getState()[collection as Collection] ?? []) as unknown as Data[]).map((row) => [String(row.id), row]))
  let changed = false
  for (const row of fetched) {
    const key = keyFor(scope, collection, row.id)
    if (pending.has(key) || !isNewer(row.updated_at, versions.get(key))) continue
    versions.set(key, row.updated_at)
    list.set(row.id, rowEntity(collection, row))
    changed = true
  }
  if (changed) applyRemotePatch({ [collection]: [...list.values()] } as Partial<Content>)
}
function applyRow(collection: CloudCollection, row: Row | null, id: string) {
  if (collection === 'profiles') {
    const data = row?.data ?? {}
    applyRemotePatch({ scratchpad: String(data.scratchpad || ''), taskViews: (data.taskViews ?? []) as Content['taskViews'] })
  } else {
    const list = (useWorkspace.getState()[collection] ?? []).filter((r) => r.id !== id)
    if (row) list.push(rowEntity(collection, row) as unknown as (typeof list)[number])
    applyRemotePatch({ [collection]: list })
  }
}
async function pullCloud(
  scope: string,
  current: number,
  only: CloudCollection[] = [...collections, 'profiles'],
  full = false,
  projectId?: string,
  hardDeletes = false,
) {
  const pullCollection = async (collection: CloudCollection): Promise<{ mutated: boolean; watermarkChanged: boolean }> => {
    // Older deployments and ordinary projects do not need the NBC tables.
    if (collection.startsWith('nbc_') && !useWorkspace.getState().projects.some((p) => p.nbcBp03)) {
      return { mutated: false, watermarkChanged: false }
    }
    const watermarkKey = projectId && collection.startsWith('nbc_') ? `${collection}:${projectId}` : collection
    const watermark = laterStamp(watermarks.get(watermarkKey), watermarks.get(collection))
    // A collection without a watermark has never been read in full.
    const reconcile = full || !watermark || (hardDeletes && (collection === 'pages' || collection === 'tasks'))
    const updateWatermark = (nextWatermark: string | undefined) => {
      if (!nextWatermark) return false
      const prevKey = watermarks.get(watermarkKey)
      const prevCol = !projectId ? watermarks.get(collection) : undefined
      watermarks.set(watermarkKey, nextWatermark)
      if (!projectId) watermarks.set(collection, nextWatermark)
      return prevKey !== nextWatermark || (!projectId && prevCol !== nextWatermark)
    }

    const fetchPaged = async <T extends { id: string; updated_at: string }>(
      table: string,
      applyFilters: (q: ReturnType<NonNullable<typeof supabase>['from']>) => unknown,
    ): Promise<T[] | null> => {
      const items: T[] = []
      const floor = !reconcile ? since(watermark!) : undefined
      let lastId: string | undefined
      let cursor: { at: string; id: string } | undefined
      let fallbackOffset = 0
      for (;;) {
        let query = applyFilters(supabase!.from(table)) as {
          select: (fields: string) => typeof query
          gt: (col: string, val: string) => typeof query
          or?: (filter: string) => typeof query
          order: (col: string, opts: { ascending: boolean }) => typeof query
          range: (from: number, to: number) => Promise<{ error: Error | null; data: T[] }>
        }
        // Keyset pagination: reconcile pages by immutable `id` so concurrent updates shifting `updated_at`
        // cannot push rows across page boundaries and falsely mark them deleted; deltas page by `(updated_at, id)`.
        let start = 0
        if (reconcile) {
          if (lastId !== undefined) query = query.gt('id', lastId)
          query = query.order('id', { ascending: true })
        } else {
          if (!cursor) {
            query = query.gt('updated_at', floor!)
          } else if (typeof query.or === 'function') {
            query = query.or(`updated_at.gt.${pgQuote(cursor.at)},and(updated_at.eq.${pgQuote(cursor.at)},id.gt.${pgQuote(cursor.id)})`)
          } else {
            query = query.gt('updated_at', floor!)
            start = fallbackOffset
          }
          query = query.order('updated_at', { ascending: true }).order('id', { ascending: true })
        }
        const result = await query.range(start, start + PAGE_SIZE - 1)
        if (result.error) throw result.error
        if (current !== generation) return null
        const page = result.data
        items.push(...page)
        if (page.length < PAGE_SIZE) break
        const tail = page[page.length - 1]!
        if (reconcile) {
          if (tail.id === lastId) break
          lastId = tail.id
        } else {
          fallbackOffset += page.length
          if (cursor && tail.updated_at === cursor.at && tail.id === cursor.id) break
          cursor = { at: tail.updated_at, id: tail.id }
        }
      }
      return items
    }

    if (collection === 'profiles') {
      const rows = await fetchPaged<Row>('kw_profiles', (t) => t.select('id,data,updated_at'))
      if (!rows) return { mutated: false, watermarkChanged: false }
      let newest = watermark
      for (const row of rows) newest = laterStamp(newest, row.updated_at)
      const key = keyFor(scope, collection, scope)
      let mutated = false
      if (!pending.has(key) && (rows.length || reconcile)) {
        const row = rows[0] ?? null
        const seen = versions.get(key)
        const unchanged = row ? (!reconcile && !isNewer(row.updated_at, seen)) || (seen === row.updated_at && !reconcile) : (useWorkspace.getState().scratchpad === '' && (useWorkspace.getState().taskViews?.length ?? 0) === 0)
        if (!unchanged) {
          if (row) versions.set(key, row.updated_at)
          applyRow(collection, row, scope)
          mutated = true
        }
      }
      const nextWatermark = reconcile ? (newest ?? EPOCH) : newest
      return { mutated, watermarkChanged: updateWatermark(nextWatermark) }
    }

    const initialList = (useWorkspace.getState()[collection] ?? []) as unknown as Data[]
    const useManifest = initialList.length > 0 && MANIFEST_COLLECTIONS.has(collection)
    let nextWatermark: string | undefined
    let mutated = false
    const hasPendingForCollection = () => {
      for (const w of pending.values()) if (w.collection === collection) return true
      return false
    }

    if (useManifest) {
      const manifest = await fetchPaged<{ id: string; updated_at: string }>(`kw_${collection}`, (t) => {
        let query = t.select('id,updated_at')
        if (collection !== 'projects' && !collection.startsWith('nbc_')) query = query.eq('user_id', scope)
        if (projectId && collection.startsWith('nbc_')) query = query.eq('project_id', projectId)
        return query
      })
      if (!manifest) return { mutated: false, watermarkChanged: false }
      if (!reconcile && manifest.length === 0 && !hasPendingForCollection()) {
        return { mutated: false, watermarkChanged: false }
      }
      const currentList = (useWorkspace.getState()[collection] ?? []) as unknown as Data[]
      const merged = new Map<string, Data>(currentList.map((row) => [String(row.id), row]))
      let deletedIds: string[] | undefined
      if (reconcile) {
        const present = new Set(manifest.map((r) => r.id))
        for (const [id, row] of Array.from(merged.entries())) {
          if (projectId && collection.startsWith('nbc_') && row.projectId !== projectId) continue
          if (!present.has(id) && !pending.has(keyFor(scope, collection, id))) {
            merged.delete(id)
            versions.delete(keyFor(scope, collection, id))
            ;(deletedIds ??= []).push(id)
            mutated = true
          }
        }
      }
      const toFetchSet = new Set<string>()
      let newest = watermark
      for (const item of manifest) {
        newest = laterStamp(newest, item.updated_at)
        const local = merged.get(item.id)
        if (!local || local.updatedAt !== item.updated_at) {
          toFetchSet.add(item.id)
        }
      }
      const toFetch = [...toFetchSet]
      if (toFetch.length > 0) {
        const fetchedRows: Row[] = []
        for (let i = 0; i < toFetch.length; i += MANIFEST_BATCH_SIZE) {
          const batch = toFetch.slice(i, i + MANIFEST_BATCH_SIZE)
          let query = supabase!.from(`kw_${collection}`).select('id,data,updated_at')
          if (collection !== 'projects' && !collection.startsWith('nbc_')) query = query.eq('user_id', scope)
          if (projectId && collection.startsWith('nbc_')) query = query.eq('project_id', projectId)
          if (typeof (query as unknown as { in?: (k: string, v: string[]) => unknown }).in === 'function') {
            const result = await (query as unknown as { in: (k: string, v: string[]) => Promise<{ error: Error | null; data: Row[] }> }).in('id', batch)
            if (result.error) throw result.error
            if (current !== generation) return { mutated: false, watermarkChanged: false }
            fetchedRows.push(...result.data)
          } else {
            for (const id of batch) {
              const res = await supabase!.from(`kw_${collection}`).select('id,data,updated_at').eq('id', id).maybeSingle()
              if (current !== generation) return { mutated: false, watermarkChanged: false }
              if (res.data) fetchedRows.push(res.data as Row)
            }
          }
        }
        // Refresh base map after awaiting network so concurrent local updates are never clobbered.
        const latestList = (useWorkspace.getState()[collection] ?? []) as unknown as Data[]
        merged.clear()
        for (const row of latestList) merged.set(String(row.id), row)
        if (deletedIds) {
          for (const id of deletedIds) {
            if (!pending.has(keyFor(scope, collection, id))) merged.delete(id)
          }
        }
        for (const row of fetchedRows) {
          const key = keyFor(scope, collection, row.id)
          const queued = pending.get(key)
          if (!queued) {
            versions.set(key, row.updated_at)
            merged.set(row.id, rowEntity(collection, row))
            mutated = true
          } else if (collection === 'nbc_submissions' && !queued.base) {
            versions.set(key, row.updated_at)
            pending.set(key, { ...queued, base: row.updated_at, original: row.data })
          }
        }
      }
      for (const write of pending.values()) {
        if (write.collection !== collection) continue
        if (write.remove) {
          if (merged.delete(write.id)) mutated = true
        } else if (merged.get(write.id) !== write.data) {
          merged.set(write.id, write.data)
          mutated = true
        }
      }
      if (mutated) applyRemotePatch({ [collection]: [...merged.values()] } as Partial<Content>)
      nextWatermark = reconcile ? (newest ?? EPOCH) : newest
    } else {
      const rows = await fetchPaged<Row>(`kw_${collection}`, (t) => {
        let query = t.select('id,data,updated_at')
        // RLS returns the caller's private projects plus the one shared NBC project.
        if (collection !== 'projects' && !collection.startsWith('nbc_')) query = query.eq('user_id', scope)
        if (projectId && collection.startsWith('nbc_')) query = query.eq('project_id', projectId)
        return query
      })
      if (!rows) return { mutated: false, watermarkChanged: false }
      if (!reconcile && rows.length === 0 && !hasPendingForCollection()) {
        return { mutated: false, watermarkChanged: false }
      }
      const currentList = (useWorkspace.getState()[collection] ?? []) as unknown as Data[]
      const merged = new Map<string, Data>(currentList.map((row) => [String(row.id), row]))
      let newest = watermark
      for (const row of rows) newest = laterStamp(newest, row.updated_at)
      const present = new Set(rows.map((row) => row.id))
      for (const row of rows) {
        const key = keyFor(scope, collection, row.id)
        const queued = pending.get(key)
        if (!queued) {
          const local = merged.get(row.id)
          if (!reconcile && local && local.updatedAt === row.updated_at && versions.get(key) === row.updated_at) continue
          versions.set(key, row.updated_at)
          merged.set(row.id, rowEntity(collection, row))
          mutated = true
        } else if (collection === 'nbc_submissions' && !queued.base) {
          versions.set(key, row.updated_at)
          pending.set(key, { ...queued, base: row.updated_at, original: row.data })
        }
      }
      // Only a full read can reveal rows deleted while this client was away.
      if (reconcile) {
        for (const [id, row] of Array.from(merged.entries())) {
          if (projectId && collection.startsWith('nbc_') && row.projectId !== projectId) continue
          if (!present.has(id) && !pending.has(keyFor(scope, collection, id))) {
            merged.delete(id)
            versions.delete(keyFor(scope, collection, id))
            mutated = true
          }
        }
      }
      for (const write of pending.values()) {
        if (write.collection !== collection) continue
        if (write.remove) {
          if (merged.delete(write.id)) mutated = true
        } else if (merged.get(write.id) !== write.data) {
          merged.set(write.id, write.data)
          mutated = true
        }
      }
      if (mutated) applyRemotePatch({ [collection]: [...merged.values()] } as Partial<Content>)
      nextWatermark = reconcile ? (newest ?? EPOCH) : newest
    }

    // Advance watermarks only after every fetched batch is applied to the store so a failed fetch
    // or a pagehide/visibilitychange flush can never persist a watermark ahead of the stored rows.
    return { mutated, watermarkChanged: updateWatermark(nextWatermark) }
  }

  let anyMutated = false
  let anyWatermarkChanged = false
  const runBatch = async (cols: CloudCollection[]) => {
    const results = await Promise.allSettled(cols.map((c) => pullCollection(c)))
    let firstError: unknown
    for (const r of results) {
      if (r.status === 'rejected') {
        if (firstError === undefined) firstError = r.reason
      } else {
        if (r.value.mutated) anyMutated = true
        if (r.value.watermarkChanged) anyWatermarkChanged = true
      }
    }
    if (firstError !== undefined) throw firstError
  }

  // Pull projects before nbc_* when we don't yet know if this account has an NBC project.
  const hasProjects = only.includes('projects')
  const hasNbc = only.some((c) => c.startsWith('nbc_'))
  if (hasProjects && hasNbc && !useWorkspace.getState().projects.some((p) => p.nbcBp03)) {
    await runBatch(['projects'])
    if (current !== generation) return
    const rest = only.filter((c) => c !== 'projects')
    if (rest.length) await runBatch(rest)
  } else {
    await runBatch(only)
  }
  if (current !== generation) return

  let metaChanged = false
  if (only.length >= collections.length + 1) {
    if (!hydrated) metaChanged = true
    hydrated = true
    if (full || !lastFullPull) { lastFullPull = Date.now(); metaChanged = true }
  }
  if (anyMutated || anyWatermarkChanged || metaChanged || written?.dropLegacy) {
    await writeSnapshot(scope)
  }
}

/**
 * Re-read only the named collections after a server-side operation.
 *
 * A confirmation writes one submission, its activities and two summaries. Pulling
 * the whole workspace for that costs a request per collection (plus a second page
 * for a large BOQ), which is what made Confirm/Edit/Delete feel slow. Passing
 * `full` also reconciles rows deleted elsewhere; ordinary refreshes only read rows
 * newer than the persisted watermark.
 */
export async function refreshCollections(
  names: Collection[],
  options: { full?: boolean; projectId?: string } = {},
): Promise<void> {
  if (!supabase || !useAccount.getState().session || useWorkspace.getState().scope === 'guest') return
  if (!hydrated) { await syncWorkspace(); return }
  if (!navigator.onLine) return
  if (activeRun) await activeRun
  const current = generation, scope = useWorkspace.getState().scope
  if (current !== generation || scope !== useWorkspace.getState().scope) return
  let finished = false, run: Promise<void> | undefined
  run = (async () => {
    try { await pullCloud(scope, current, names as CloudCollection[], !!options.full, options.projectId) }
    catch { refreshRequested = true }
    finally {
      finished = true
      if (activeRun === run) activeRun = undefined
      // A write queued while this run held the queue joined it instead of starting its own push.
      if (current === generation && pending.size) queueMicrotask(() => void syncWorkspace(false))
    }
  })()
  if (!finished) activeRun = run
  return run
}

/**
 * Wait until `blocked()` is false, pushing the queue as many times as it takes.
 *
 * One `syncWorkspace(false)` is not enough before a server operation: when an autosave run is
 * already in flight it returns that run, which finishes before the draft just queued is sent, or
 * it fails once on a flaky connection and leaves the write for the backoff timer. Retrying here
 * (bounded) makes Confirm seamless instead of surfacing a transient "draft is kept" error.
 */
export async function flushPending(blocked: () => boolean, timeoutMs = 20000): Promise<boolean> {
  if (!blocked()) return true
  const deadline = Date.now() + timeoutMs
  for (let attempt = 0; ; attempt++) {
    await syncWorkspace(false)
    if (!blocked()) return true
    // A follow-up run is started in a microtask when writes remain; join it too.
    await Promise.resolve()
    if (activeRun) await activeRun
    if (!blocked()) return true
    if (!navigator.onLine || Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, Math.min(150 * (attempt + 1), 1000)))
  }
}
function recoverConflict(write: Write) {
  const state = useWorkspace.getState()
  const title = `Recovered edit · ${write.data.title || write.data.name || write.collection}`
  const id = state.addPage(title)
  state.updatePage(id, write.collection === 'pages' ? { ...write.data, id, title, parentId: null, deletedAt: null } as Partial<WorkspacePage> : {
    // Keep only what the author changed: a BP02 draft carried every assigned activity, which made each
    // recovered page about 200 KB that synced to every device of its owner (D-37).
    blocks: [{ id: crypto.randomUUID(), kind: 'paragraph', text: JSON.stringify(write.collection === 'nbc_submissions' ? compactSubmissionPayload(write.data) : write.data, null, 2) }],
  })
  useWorkspaceUI.getState().notify('A concurrent edit was kept in the cloud. Your draft is preserved in a Recovered edit page; find it in Search.')
}
/** No routine workspace polling: fetch on subscribe/reconnect, change events, and explicit retry. */
export function syncWorkspace(refresh = true, full = false): Promise<void> {
  if (!supabase || !useAccount.getState().session || useWorkspace.getState().scope === 'guest') return Promise.resolve()
  if (restoring) return restoring.then(() => syncWorkspace(refresh, full))
  refreshRequested ||= refresh
  refreshFull ||= full
  if (activeRun) return activeRun
  if (!navigator.onLine) { useWorkspace.setState({ sync: { kind: 'offline', pending: pending.size } }); return Promise.resolve() }
  clearTimeout(retryTimer)
  const current = generation, scope = useWorkspace.getState().scope
  const valid = () => current === generation && scope === useAccount.getState().session?.user.id
  let finished = false, run: Promise<void> | undefined
  run = (async () => {
    useWorkspace.setState({ sync: { kind: 'saving' } })
    try {
      const reconcileDue = lastFullPull > 0 && Date.now() - lastFullPull > FULL_RECONCILE_MS
      // A missing snapshot or an overdue reconcile reads everything once; otherwise only newer rows travel.
      if (!hydrated || refreshFull || reconcileDue) { refreshRequested = false; refreshFull = false; refreshHardDeletes = false; await pullCloud(scope, current, undefined, true) }
      else if (refreshRequested && !pending.size) { const hardDeletes = refreshHardDeletes; refreshRequested = false; refreshHardDeletes = false; await pullCloud(scope, current, undefined, false, undefined, hardDeletes) }
      if (!valid()) return
      let conflicts = 0
      let hadWrites = false
      for (;;) {
        const write = pending.values().next().value
        if (!write) break
        hadWrites = true
        if (write.remove) {
          if (!['pages', 'tasks'].includes(write.collection)) throw new Error('Only trashed pages and tasks can be permanently deleted.')
          let remote: Row | null = null
          if (write.base) {
            const removed = await supabase!.from(`kw_${write.collection}`).delete().eq('user_id', scope).eq('id', write.id).eq('updated_at', write.base).select('id')
            if (!valid()) return
            if (removed.error) throw removed.error
            if (!removed.data.length) {
              const result = await supabase!.from(`kw_${write.collection}`).select('id,data,updated_at').eq('user_id', scope).eq('id', write.id).maybeSingle()
              if (!valid()) return
              if (result.error) throw result.error
              remote = result.data as Row | null
            }
          } else {
            const result = await supabase!.from(`kw_${write.collection}`).select('id,data,updated_at').eq('user_id', scope).eq('id', write.id).maybeSingle()
            if (!valid()) return
            if (result.error) throw result.error
            remote = result.data as Row | null
          }
          pending.delete(write.key)
          if (remote) versions.set(write.key, remote.updated_at)
          else versions.delete(write.key)
          if (remote) useWorkspaceUI.getState().notify('An item changed in another session and was kept. Review it before deleting again.')
          applyRow(write.collection, remote, write.id)
          void db.outbox.delete(write.key).catch(() => {})
          cacheSnapshot(scope)
          continue
        }
        if (!valid()) return
        // NBC rows never carry local-file: attachments; skip JSON stringify/parse on large drafts.
        const rawPayload = write.collection.startsWith('nbc_')
          ? write.data
          : await files.syncWorkspaceFiles(write.data, scope)
        if (!valid()) return
        const fullEntries = write.collection === 'nbc_submissions' ? (rawPayload as { entries?: unknown[] })?.entries : undefined
        const payload = write.collection === 'nbc_submissions' ? compactSubmissionPayload(rawPayload as unknown as Data) : (rawPayload as unknown as Data)
        let { data, error } = await supabase!.rpc('kw_workspace_write', { collection: write.collection, record_id: write.id, payload, expected: write.base })
        if (!valid()) return
        if (error && write.collection === 'nbc_submissions' && ['P0001', '23505', '23514', '57014'].includes(error.code)) {
          if (Array.isArray(fullEntries) && (error.message.includes('Invalid draft') || error.code === '57014')) {
            const compactPayload = compactSubmissionPayload({ ...rawPayload, entries: fullEntries })
            const retryResult = await supabase!.rpc('kw_workspace_write', {
              collection: write.collection,
              record_id: write.id,
              payload: compactPayload,
              expected: write.base,
            })
            if (!valid()) return
            if (!retryResult.error && retryResult.data) {
              data = retryResult.data
              error = null
            }
          }
          if (error) {
            // Preserve rejected autosaves for recovery without retrying an invalid draft forever.
            const saved = await supabase!.from('kw_nbc_submissions').select('id,data,updated_at').eq('id', write.id).maybeSingle()
            if (!valid()) return
            if (saved.error) throw saved.error
            const remoteSaved = saved.data as Row | null
            if (remoteSaved?.data?.status !== 'confirmed') recoverConflict(pending.get(write.key)!)
            pending.delete(write.key)
            applyRow(write.collection, remoteSaved, write.id)
            refreshRequested = true
            if (remoteSaved?.data?.status !== 'confirmed') useWorkspaceUI.getState().notify(`Draft could not be saved: ${error.message}. Your edits were preserved in Search.`)
            cacheSnapshot(scope)
            continue
          }
        }
        if (error) throw error
        const latest = pending.get(write.key)!
        const row = data.row as Row | null
        if (data.conflict) {
          if (++conflicts > 8) throw new Error('This item is changing in another session. Your edits are retained; retry shortly.')
          if (latest.remove) {
            pending.delete(write.key)
            if (row) versions.set(write.key, row.updated_at)
            applyRow(write.collection, row, write.id)
            useWorkspaceUI.getState().notify('An item changed in another session and was kept. Review it before deleting again.')
            cacheSnapshot(scope)
            continue
          }
          if (write.collection === 'nbc_submissions') {
            if (!row) {
              // No server draft exists yet (e.g. local draft had a client timestamp); insert with expected = null.
              versions.delete(write.key)
              pending.set(write.key, { ...latest, original: {}, base: null })
              continue
            }
            if (row.data?.status === 'confirmed') {
              versions.set(write.key, row.updated_at)
              pending.delete(write.key)
              applyRow(write.collection, row, write.id)
              cacheSnapshot(scope)
              continue
            }
            versions.set(write.key, row.updated_at)
            pending.set(write.key, { ...latest, data: { ...row.data, ...latest.data, updatedAt: row.updated_at }, original: row.data, base: row.updated_at })
            continue
          }
          const rebased = rebaseWrite(write.original, latest.data, row?.data ?? null)
          if (rebased.conflicts) {
            recoverConflict(latest)
            pending.delete(write.key)
            applyRow(write.collection, row, write.id)
          } else {
            pending.set(write.key, { ...latest, data: rebased.data, original: row!.data, base: row!.updated_at })
          }
        } else {
          if (!row?.updated_at) throw new Error('The server did not confirm this write.')
          const baseData: Data = row.data ? { ...write.data, ...row.data } : { ...write.data }
          const appliedRow: Row = write.collection === 'nbc_submissions' && Array.isArray(fullEntries)
            ? { id: row.id ?? write.id, updated_at: row.updated_at, data: { ...baseData, entries: fullEntries, updatedAt: row.updated_at } }
            : { id: row.id ?? write.id, updated_at: row.updated_at, data: { ...baseData, updatedAt: row.updated_at } }
          versions.set(write.key, row.updated_at)
          if (latest.version === write.version) {
            pending.delete(write.key)
            applyRow(write.collection, appliedRow, write.id)
          } else {
            // Preserve keystrokes entered while the server request was in flight.
            pending.set(write.key, { ...latest, data: { ...appliedRow.data, ...changedFields(write.data, latest.data) }, original: appliedRow.data, base: row.updated_at })
          }
        }
        // Remove only legacy entries that have now received a server decision.
        void db.outbox.delete(write.key).catch(() => {})
        cacheSnapshot(scope)
      }
      if (refreshRequested || refreshFull || refreshHardDeletes) {
        const full = refreshFull
        const hardDeletes = refreshHardDeletes
        refreshRequested = false; refreshFull = false; refreshHardDeletes = false
        await pullCloud(scope, current, undefined, full, undefined, hardDeletes)
      }
      if (!valid()) return
      retry = 0
      useWorkspace.setState({ sync: pending.size ? { kind: 'saving' } : (live || realtimePaused) ? { kind: 'saved' } : { kind: 'error', reason: 'Cloud loaded; live updates are connecting. Check Realtime configuration if this persists.' } })
      if (hadWrites) cacheSnapshot(scope)
    } catch (error) {
      if (!valid()) return
      useWorkspace.setState({ sync: { kind: 'error', reason: error instanceof Error ? error.message : 'Server write failed. Pending edits are retained; retry to save.' } })
      retry++
      clearTimeout(retryTimer)
      retryTimer = setTimeout(() => void syncWorkspace(), Math.min(60000, 1000 * 2 ** Math.min(retry, 6)))
    } finally {
      finished = true
      if (activeRun === run) activeRun = undefined
      if (valid() && !retry && (refreshRequested || refreshFull || pending.size)) queueMicrotask(() => void syncWorkspace(false))
    }
  })()
  if (!finished) activeRun = run
  return run
}
export function applyRemotePatch(patch: Partial<Content>) {
  applying = true
  try { useWorkspace.setState(patch) } finally { applying = false }
}
