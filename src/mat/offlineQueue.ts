import type { FieldKey, FieldValue, ImageSet, Pkg, Team } from './types'

export type QueuedMatOp =
  | { id: string; pkg: Pkg; itemId: string; kind: 'cell'; cell: FieldKey; value: FieldValue; createdAt: string }
  | { id: string; pkg: Pkg; itemId: string; kind: 'fields'; patch: Partial<Record<FieldKey, FieldValue>>; createdAt: string }
  | { id: string; pkg: Pkg; itemId: string; kind: 'remark'; team: Team; body: string; week: string; createdAt: string }

export interface OfflineMatBlob {
  id: string
  itemId: string
  set: ImageSet
  blob: Blob
  contentType: string
  ext: string
  createdAt: string
}

const DB_NAME = 'kw-mat-queue'
const DB_VERSION = 1
const OPS_STORE = 'ops'
const BLOBS_STORE = 'blobs'
const LOCAL_FALLBACK_KEY = 'kw-mat-queue-ops:v1'

const memoryOps = new Map<string, QueuedMatOp>()
const memoryBlobs = new Map<string, OfflineMatBlob>()
/**
 * True after localStorage rejected a write (quota, private mode): its copy is then older than
 * `memoryOps`, so reads must come from memory until a later write succeeds, or queued edits vanish.
 */
let localOpsStale = false

function idbAvailable() {
  return typeof indexedDB !== 'undefined'
}

function request<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

let dbPromise: Promise<IDBDatabase> | null = null

function openQueueDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  const open = indexedDB.open(DB_NAME, DB_VERSION)
  open.onupgradeneeded = () => {
    const db = open.result
    if (!db.objectStoreNames.contains(OPS_STORE)) {
      const store = db.createObjectStore(OPS_STORE, { keyPath: 'id' })
      store.createIndex('by_pkg', 'pkg', { unique: false })
    }
    if (!db.objectStoreNames.contains(BLOBS_STORE)) {
      db.createObjectStore(BLOBS_STORE, { keyPath: 'id' })
    }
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

async function withQueueStore<T>(
  storeName: typeof OPS_STORE | typeof BLOBS_STORE,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openQueueDb()
  try {
    return await request(run(db.transaction(storeName, mode).objectStore(storeName)))
  } catch (err) {
    if (err instanceof DOMException && err.name === 'InvalidStateError') dbPromise = null
    throw err
  }
}

function readLocalOps(): QueuedMatOp[] {
  if (typeof localStorage === 'undefined' || localOpsStale) return [...memoryOps.values()]
  try {
    const raw = localStorage.getItem(LOCAL_FALLBACK_KEY)
    if (!raw) return [...memoryOps.values()]
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return [...memoryOps.values()]
    return parsed as QueuedMatOp[]
  } catch {
    return [...memoryOps.values()]
  }
}

function writeLocalOps(ops: QueuedMatOp[]) {
  memoryOps.clear()
  for (const op of ops) memoryOps.set(op.id, op)
  if (typeof localStorage === 'undefined') return
  try {
    if (ops.length === 0) localStorage.removeItem(LOCAL_FALLBACK_KEY)
    else localStorage.setItem(LOCAL_FALLBACK_KEY, JSON.stringify(ops))
    localOpsStale = false
  } catch {
    // Storage quota or private browsing: keep in memory, which is now newer than localStorage.
    localOpsStale = true
  }
}

const byCreatedAt = (a: QueuedMatOp, b: QueuedMatOp) =>
  a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)

/**
 * Durable offline queue for Material List edits and site photo blobs.
 * Exported as an object so unit tests can mock or inspect it directly, matching `cache` in `store.ts`.
 */
export const matQueueStore = {
  async list(pkg: Pkg): Promise<QueuedMatOp[]> {
    if (idbAvailable()) {
      try {
        const rows = await withQueueStore<QueuedMatOp[]>(OPS_STORE, 'readonly', (s) =>
          s.index('by_pkg').getAll(pkg) as IDBRequest<QueuedMatOp[]>,
        )
        return (rows ?? []).sort(byCreatedAt)
      } catch {
        // Fall through to local/memory fallback.
      }
    }
    return readLocalOps().filter((op) => op.pkg === pkg).sort(byCreatedAt)
  },

  async put(op: QueuedMatOp): Promise<void> {
    if (idbAvailable()) {
      try {
        await withQueueStore(OPS_STORE, 'readwrite', (s) => s.put(op))
        return
      } catch {
        // Fall through to local/memory fallback.
      }
    }
    const existing = readLocalOps().filter((entry) => entry.id !== op.id)
    existing.push(op)
    writeLocalOps(existing)
  },

  async remove(id: string): Promise<void> {
    if (idbAvailable()) {
      try {
        await withQueueStore(OPS_STORE, 'readwrite', (s) => s.delete(id))
        return
      } catch {
        // Fall through to local/memory fallback.
      }
    }
    writeLocalOps(readLocalOps().filter((entry) => entry.id !== id))
  },

  async clearPkg(pkg: Pkg): Promise<void> {
    const ops = await this.list(pkg)
    for (const op of ops) await this.remove(op.id)
  },

  async putBlob(entry: OfflineMatBlob): Promise<void> {
    memoryBlobs.set(entry.id, entry)
    if (idbAvailable()) {
      try {
        await withQueueStore(BLOBS_STORE, 'readwrite', (s) => s.put(entry))
      } catch {
        // Keep in memory fallback.
      }
    }
  },

  async getBlob(id: string): Promise<OfflineMatBlob | null> {
    const cached = memoryBlobs.get(id)
    if (cached) return cached
    if (idbAvailable()) {
      try {
        const row = await withQueueStore<OfflineMatBlob | undefined>(BLOBS_STORE, 'readonly', (s) =>
          s.get(id) as IDBRequest<OfflineMatBlob | undefined>,
        )
        if (row) {
          memoryBlobs.set(id, row)
          return row
        }
      } catch {
        // Ignore IDB errors.
      }
    }
    return null
  },

  async removeBlob(id: string): Promise<void> {
    memoryBlobs.delete(id)
    if (idbAvailable()) {
      try {
        await withQueueStore(BLOBS_STORE, 'readwrite', (s) => s.delete(id))
      } catch {
        // Ignore IDB errors.
      }
    }
  },
}

let opSeq = 0

export function createQueueOpId(): string {
  const seq = String(++opSeq).padStart(8, '0')
  const rand = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2, 10)
  return `${Date.now().toString(36).padStart(10, '0')}-${seq}-${rand}`
}

export function isNavigatorOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false
}

const NETWORK_ERROR_RE = /failed to fetch|load failed|networkerror|network request failed|err_internet_disconnected|internet connection appears to be offline|net::err_|offline/i

/**
 * True when the browser is offline or the error looks like a transient fetch/network failure
 * (rather than a server validation or permission error that must roll back).
 */
export function isOfflineOrNetworkError(err: unknown): boolean {
  if (!isNavigatorOnline()) return true
  if (err instanceof TypeError && NETWORK_ERROR_RE.test(err.message)) return true
  if (err instanceof Error && NETWORK_ERROR_RE.test(err.message)) return true
  return false
}

/** True when a fields patch contains any offline `local-mat:` photo ref that must upload before saving. */
export function hasLocalMatRef(patch: Partial<Record<FieldKey, FieldValue>>): boolean {
  for (const key of ['image', 'sample'] as const) {
    const list = patch[key]
    if (Array.isArray(list) && list.some((ref) => typeof ref === 'string' && ref.startsWith('local-mat:'))) {
      return true
    }
  }
  return false
}

/** Resets fallback memory/localStorage queue state (for unit test isolation). */
export function resetMatQueueForTests() {
  memoryOps.clear()
  memoryBlobs.clear()
  localOpsStale = false
  if (typeof localStorage !== 'undefined') {
    try { localStorage.removeItem(LOCAL_FALLBACK_KEY) } catch { /* ignore */ }
  }
}
