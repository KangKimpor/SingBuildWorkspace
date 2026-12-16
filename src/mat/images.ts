import { useEffect, useState } from 'react'
import { useAccount } from '@/data/sync'
import { initializeSupabase } from '@/lib/supabase'
import { isNavigatorOnline, isOfflineOrNetworkError, matQueueStore } from './offlineQueue'
import type { FieldKey, FieldValue, ImageSet } from './types'

export const MAX_IMAGES_PER_SET = 10
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
const MAX_RESIZED_BYTES = 5 * 1024 * 1024
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

const MAX_LONG_SIDE = 960
// Sign for 6 hours and cache for 4.5 hours so reloads reuse the same URL and hit browser HTTP cache instead of re-fetching Storage.
const SIGNED_EXPIRES_SEC = 6 * 60 * 60
const SIGNED_TTL_MS = 4.5 * 60 * 60_000
const BUCKET = 'kw-mat-images'
const STORAGE_KEY = 'kw-mat-signed-urls:v1'

const urlCache = new Map<string, { url: string; expiresAt: number }>()
const inflight = new Map<string, Promise<string>>()
let hydrated = false

function revokeIfBlob(url: string) {
  if (url.startsWith('blob:') && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url)
  }
}

function setCachedUrl(ref: string, url: string, expiresAt: number) {
  const prev = urlCache.get(ref)
  if (prev && prev.url !== url) revokeIfBlob(prev.url)
  urlCache.set(ref, { url, expiresAt })
}

function evictCachedUrl(ref: string) {
  const prev = urlCache.get(ref)
  if (!prev) return
  revokeIfBlob(prev.url)
  urlCache.delete(ref)
}

function persistUrlCache() {
  if (typeof sessionStorage === 'undefined') return
  const now = Date.now()
  const out: Record<string, { url: string; expiresAt: number }> = {}
  let count = 0
  for (const [ref, entry] of urlCache) {
    if (entry.expiresAt <= now) {
      evictCachedUrl(ref)
      continue
    }
    if (entry.url.startsWith('blob:')) continue
    out[ref] = entry
    count++
  }
  try {
    if (count === 0) sessionStorage.removeItem(STORAGE_KEY)
    else sessionStorage.setItem(STORAGE_KEY, JSON.stringify(out))
  } catch {
    // Storage quota or private browsing restrictions must never block image display.
  }
}

function ensureHydrated() {
  if (hydrated) return
  hydrated = true
  if (typeof sessionStorage === 'undefined') return
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as Record<string, { url?: unknown; expiresAt?: unknown }>
    const now = Date.now()
    let pruned = false
    for (const [ref, entry] of Object.entries(parsed)) {
      if (
        typeof entry?.url === 'string'
        && !entry.url.startsWith('blob:')
        && typeof entry.expiresAt === 'number'
        && entry.expiresAt > now
      ) {
        if (!urlCache.has(ref)) urlCache.set(ref, { url: entry.url, expiresAt: entry.expiresAt })
      } else {
        pruned = true
      }
    }
    if (pruned) persistUrlCache()
  } catch {
    try { sessionStorage.removeItem(STORAGE_KEY) } catch { /* ignore */ }
  }
}

function getFreshCachedUrl(ref: string): string | null {
  ensureHydrated()
  const cached = urlCache.get(ref)
  if (!cached) return null
  if (cached.expiresAt > Date.now()) return cached.url
  evictCachedUrl(ref)
  return null
}

function clearImageUrlCache(clearStorage = true) {
  for (const entry of urlCache.values()) revokeIfBlob(entry.url)
  urlCache.clear()
  hydrated = false
  if (clearStorage && typeof sessionStorage !== 'undefined') {
    try { sessionStorage.removeItem(STORAGE_KEY) } catch { /* ignore */ }
  }
}

let lastImageUserId: string | null = useAccount.getState().session?.user?.id ?? null
useAccount.subscribe((account) => {
  const nextUserId = account.session?.user?.id ?? null
  if (nextUserId === lastImageUserId) return
  const hadUser = lastImageUserId !== null
  lastImageUserId = nextUserId
  if (hadUser || nextUserId === null) clearImageUrlCache(true)
})

/** Clears in-memory image URL cache (and optionally sessionStorage) for unit tests. */
export function resetImageCacheForTests(clearStorage = true) {
  clearImageUrlCache(clearStorage)
  lastImageUserId = useAccount.getState().session?.user?.id ?? null
}

export const isStorageRef = (ref: string) => ref.startsWith('storage:')
export const isLocalMatRef = (ref: string) => ref.startsWith('local-mat:')

function extFor(mime: string): string {
  if (mime === 'image/webp') return 'webp'
  if (mime === 'image/png') return 'png'
  return 'jpg'
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), mime, quality))
}

/** Validates image MIME/size and shrinks to max 960 px WebP (with JPEG/raw fallback). */
async function resizeImage(file: File): Promise<{ blob: Blob; contentType: string; ext: string }> {
  if (!ALLOWED_IMAGE_TYPES.has(file.type)) throw new Error('Use a JPEG, PNG, or WebP image.')
  if (file.size > MAX_UPLOAD_BYTES) throw new Error('Use an image up to 10 MB.')

  if (typeof createImageBitmap === 'function' && typeof document !== 'undefined') {
    let bitmap: ImageBitmap | null = null
    try {
      bitmap = await createImageBitmap(file)
      const longSide = Math.max(bitmap.width, bitmap.height)
      const scale = longSide > MAX_LONG_SIDE ? MAX_LONG_SIDE / longSide : 1
      const width = Math.max(1, Math.round(bitmap.width * scale))
      const height = Math.max(1, Math.round(bitmap.height * scale))
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0, width, height)
        let blob = await canvasToBlob(canvas, 'image/webp', 0.82)
        if (!blob || blob.type !== 'image/webp') blob = await canvasToBlob(canvas, 'image/jpeg', 0.85)
        if (blob && blob.size <= MAX_RESIZED_BYTES) {
          return { blob, contentType: blob.type, ext: extFor(blob.type) }
        }
      }
    } catch {
      // Fall back to the original file if decoding/canvas fails (e.g. headless DOM environments).
    } finally {
      bitmap?.close?.()
    }
  }

  if (file.size > MAX_RESIZED_BYTES) throw new Error('Image must be 5 MB or smaller after compression.')
  return { blob: file, contentType: file.type, ext: extFor(file.type) }
}

async function stashOfflineImage(
  itemId: string,
  set: ImageSet,
  resized: { blob: Blob; contentType: string; ext: string },
): Promise<string> {
  const id = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  await matQueueStore.putBlob({
    id,
    itemId,
    set,
    blob: resized.blob,
    contentType: resized.contentType,
    ext: resized.ext,
    createdAt: new Date().toISOString(),
  })
  const ref = `local-mat:${id}`
  if (typeof URL.createObjectURL === 'function') {
    ensureHydrated()
    setCachedUrl(ref, URL.createObjectURL(resized.blob), Date.now() + SIGNED_TTL_MS)
  }
  return ref
}

/** Uploads one photo to the private `kw-mat-images` bucket, or stashes it offline in IndexedDB to upload when reconnected. */
export async function uploadMatImage(itemId: string, set: ImageSet, file: File): Promise<string> {
  const resized = await resizeImage(file)
  if (!isNavigatorOnline()) {
    return stashOfflineImage(itemId, set, resized)
  }
  const client = await initializeSupabase()
  if (!client) throw new Error('Sign in to continue.')
  const path = `${itemId}/${set}/${crypto.randomUUID()}.${resized.ext}`
  try {
    const { error } = await client.storage.from(BUCKET).upload(path, resized.blob, { contentType: resized.contentType, cacheControl: '31536000' })
    if (error) {
      if (isOfflineOrNetworkError(new Error(error.message))) {
        return stashOfflineImage(itemId, set, resized)
      }
      throw new Error(error.message)
    }
  } catch (err) {
    if (isOfflineOrNetworkError(err)) {
      return stashOfflineImage(itemId, set, resized)
    }
    throw err
  }
  const ref = `storage:${path}`
  if (typeof URL.createObjectURL === 'function') {
    ensureHydrated()
    setCachedUrl(ref, URL.createObjectURL(resized.blob), Date.now() + SIGNED_TTL_MS)
  }
  return ref
}

/** Uploads any `local-mat:` refs inside a fields patch to Storage and returns the server-ready patch plus a ref mapping. */
export async function resolveOfflineMatPatch(
  patch: Partial<Record<FieldKey, FieldValue>>,
): Promise<{ patch: Partial<Record<FieldKey, FieldValue>>; replacements: Map<string, string> }> {
  const replacements = new Map<string, string>()
  const nextPatch: Partial<Record<FieldKey, FieldValue>> = { ...patch }
  let changed = false
  for (const key of ['image', 'sample'] as const) {
    const list = nextPatch[key]
    if (!Array.isArray(list) || !list.some((ref) => typeof ref === 'string' && isLocalMatRef(ref))) continue
    const client = await initializeSupabase()
    if (!client) throw new Error('Sign in to continue.')
    const out: string[] = []
    for (const ref of list) {
      if (typeof ref !== 'string') continue
      if (!isLocalMatRef(ref)) {
        out.push(ref)
        continue
      }
      const existing = replacements.get(ref)
      if (existing) {
        out.push(existing)
        changed = true
        continue
      }
      const blobId = ref.slice('local-mat:'.length)
      const entry = await matQueueStore.getBlob(blobId)
      if (!entry) throw new Error('An offline photo is missing on this device. Reattach it before syncing.')
      const path = `${entry.itemId}/${entry.set}/${crypto.randomUUID()}.${entry.ext}`
      const { error } = await client.storage.from(BUCKET).upload(path, entry.blob, {
        contentType: entry.contentType,
        cacheControl: '31536000',
      })
      if (error) throw new Error(error.message)
      const storageRef = `storage:${path}`
      if (typeof URL.createObjectURL === 'function') {
        ensureHydrated()
        setCachedUrl(storageRef, URL.createObjectURL(entry.blob), Date.now() + SIGNED_TTL_MS)
      }
      replacements.set(ref, storageRef)
      out.push(storageRef)
      changed = true
      evictCachedUrl(ref)
      await matQueueStore.removeBlob(blobId)
    }
    nextPatch[key] = out
  }
  return { patch: changed ? nextPatch : patch, replacements }
}

/** Best-effort removal of orphaned `storage:` photos from `kw-mat-images` and local offline photo blobs. */
export async function deleteMatImages(refs: string[]): Promise<void> {
  const localIds = refs.filter(isLocalMatRef).map((r) => r.slice('local-mat:'.length))
  const paths = refs.filter(isStorageRef).map((r) => r.slice(8))
  ensureHydrated()
  for (const ref of refs) {
    if (isStorageRef(ref) || isLocalMatRef(ref)) evictCachedUrl(ref)
  }
  for (const id of localIds) {
    await matQueueStore.removeBlob(id).catch(() => undefined)
  }
  if (paths.length === 0) return
  persistUrlCache()
  try {
    const client = await initializeSupabase()
    if (client) await client.storage.from(BUCKET).remove(paths)
  } catch {
    // Cleanup is best-effort; database references are already removed.
  }
}

/**
 * Refs waiting to be signed. Rows that mount together (a scroll, a sheet switch, the panel's gallery) ask within the same
 * few milliseconds, so they share one `createSignedUrls` request instead of one Storage round trip per photo (D-123).
 */
const queue: { ref: string; resolve: (url: string) => void; reject: (e: Error) => void }[] = []
let flushTimer: ReturnType<typeof setTimeout> | null = null
const SIGN_BATCH_MS = 16
const SIGN_BATCH_MAX = 100

async function signQueued() {
  flushTimer = null
  const batch = queue.splice(0, SIGN_BATCH_MAX)
  if (queue.length) flushTimer = setTimeout(() => void signQueued(), 0)
  try {
    const client = await initializeSupabase()
    if (!client) throw new Error('Sign in to continue.')
    const { data, error } = await client.storage.from(BUCKET).createSignedUrls(batch.map((b) => b.ref.slice(8)), SIGNED_EXPIRES_SEC)
    if (error) throw new Error(error.message)
    const byPath = new Map((data ?? []).map((d) => [d.path, d]))
    let updated = false
    for (const b of batch) {
      const hit = byPath.get(b.ref.slice(8))
      if (!hit?.signedUrl || hit.error) { b.reject(new Error(hit?.error ?? 'Could not load image.')); continue }
      setCachedUrl(b.ref, hit.signedUrl, Date.now() + SIGNED_TTL_MS)
      updated = true
      b.resolve(hit.signedUrl)
    }
    if (updated) persistUrlCache()
  } catch (e) {
    const err = e instanceof Error ? e : new Error('Could not load image.')
    for (const b of batch) b.reject(err)
  }
}

/** Resolves a `/mat/` static hash, a local offline `local-mat:` blob, or a private `storage:` ref into a displayable URL. */
async function resolveMatImage(ref: string): Promise<string> {
  if (isLocalMatRef(ref)) {
    const cached = getFreshCachedUrl(ref)
    if (cached) return cached
    const entry = await matQueueStore.getBlob(ref.slice('local-mat:'.length))
    if (!entry || typeof URL.createObjectURL !== 'function') throw new Error('Could not load local image.')
    const url = URL.createObjectURL(entry.blob)
    ensureHydrated()
    setCachedUrl(ref, url, Date.now() + SIGNED_TTL_MS)
    return url
  }
  if (!isStorageRef(ref)) return `/mat/${ref}`
  const cached = getFreshCachedUrl(ref)
  if (cached) return cached
  const pending = inflight.get(ref)
  if (pending) return pending
  const run = new Promise<string>((resolve, reject) => {
    queue.push({ ref, resolve, reject })
    flushTimer ??= setTimeout(() => void signQueued(), SIGN_BATCH_MS)
  }).finally(() => {
    inflight.delete(ref)
  })
  inflight.set(ref, run)
  return run
}

/** Synchronous URL for `/mat/` hashes and cached uploads; signs `storage:` refs or loads `local-mat:` blobs on demand. */
export function useMatImageSrc(ref: string, enabled = true): string | null {
  const syncUrl = !isStorageRef(ref) && !isLocalMatRef(ref) ? `/mat/${ref}` : getFreshCachedUrl(ref)
  const [resolved, setResolved] = useState<{ ref: string; url: string | null } | null>(null)
  useEffect(() => {
    if (syncUrl !== null || !enabled) return
    let live = true
    void resolveMatImage(ref).then(
      (url) => { if (live) setResolved({ ref, url }) },
      () => { if (live) setResolved({ ref, url: null }) },
    )
    return () => { live = false }
  }, [ref, syncUrl, enabled])
  if (syncUrl !== null) return syncUrl
  return resolved?.ref === ref ? resolved.url : null
}
