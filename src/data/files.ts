import { useWorkspace } from './index'
import { db } from './persistence'
import { supabase } from '@/lib/supabase'

const SIGNED_URL_TTL_SECONDS = 6 * 60 * 60
const SIGNED_URL_CACHE_MS = 4.5 * 60 * 60 * 1000
const SIGNED_URL_STORAGE_KEY = 'kw-files-signed-urls'
const IMMUTABLE_CACHE_CONTROL = '31536000'

type SignedUrlEntry = { url: string; expiresAt: number }

const objects = new Map<string, string>()
const signedUrls = new Map<string, SignedUrlEntry>()
const inFlightSignedUrls = new Map<string, Promise<string>>()
let signedUrlsHydrated = false
let signedUrlEpoch = 0

function loadSignedUrlCache() {
  if (signedUrlsHydrated) return
  signedUrlsHydrated = true
  try {
    const raw = sessionStorage.getItem(SIGNED_URL_STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as Record<string, SignedUrlEntry>
    const now = Date.now()
    for (const [path, entry] of Object.entries(parsed)) {
      if (
        entry &&
        typeof entry.url === 'string' &&
        typeof entry.expiresAt === 'number' &&
        entry.expiresAt > now
      ) {
        signedUrls.set(path, entry)
      }
    }
  } catch {
    // Private browsing or corrupt sessionStorage — fall back to memory only.
  }
}

function saveSignedUrlCache() {
  try {
    const now = Date.now()
    const out: Record<string, SignedUrlEntry> = {}
    for (const [path, entry] of signedUrls) {
      if (entry.expiresAt > now) out[path] = entry
      else signedUrls.delete(path)
    }
    if (Object.keys(out).length) {
      sessionStorage.setItem(SIGNED_URL_STORAGE_KEY, JSON.stringify(out))
    } else {
      sessionStorage.removeItem(SIGNED_URL_STORAGE_KEY)
    }
  } catch {
    // Ignore sessionStorage quota or availability errors.
  }
}

export function clearSignedUrlCache() {
  signedUrlEpoch++
  signedUrls.clear()
  inFlightSignedUrls.clear()
  signedUrlsHydrated = false
  try {
    sessionStorage.removeItem(SIGNED_URL_STORAGE_KEY)
  } catch {
    // Ignore storage availability errors.
  }
}

export async function uploadWorkspaceFile(file: File) {
  if (
    file.size > 10 * 1024 * 1024 ||
    ![
      'image/png',
      'image/jpeg',
      'image/webp',
      'image/gif',
      'application/pdf',
      'text/plain',
      'text/markdown',
    ].includes(file.type)
  )
    throw new Error(
      'Use a PNG, JPEG, WebP, GIF, PDF, or text file up to 10 MB.',
    )
  const id = crypto.randomUUID()
  const scope = useWorkspace.getState().scope
  if (scope !== 'guest' && navigator.onLine && supabase) {
    const path = `${scope}/${id}/${file.name.replace(/[^a-zA-Z0-9._-]/g, '-')}`
    const { error } = await supabase.storage
      .from('kw-files')
      .upload(path, file, { cacheControl: IMMUTABLE_CACHE_CONTROL })
    if (error) throw error
    return `storage:${path}`
  }
  await db.files.put({ id, blob: file, name: file.name })
  return `local-file:${id}`
}
export async function resolveFile(url: string) {
  if (url.startsWith('storage:') && supabase) {
    const path = url.slice(8)
    loadSignedUrlCache()
    const cached = signedUrls.get(path)
    if (cached && cached.expiresAt > Date.now()) return cached.url
    const inFlight = inFlightSignedUrls.get(path)
    if (inFlight) return inFlight
    const epoch = signedUrlEpoch
    const request = (async () => {
      const { data, error } = await supabase.storage
        .from('kw-files')
        .createSignedUrl(path, SIGNED_URL_TTL_SECONDS)
      if (error) throw error
      if (epoch === signedUrlEpoch) {
        signedUrls.set(path, {
          url: data.signedUrl,
          expiresAt: Date.now() + SIGNED_URL_CACHE_MS,
        })
        saveSignedUrlCache()
      }
      return data.signedUrl
    })().finally(() => {
      if (inFlightSignedUrls.get(path) === request) {
        inFlightSignedUrls.delete(path)
      }
    })
    inFlightSignedUrls.set(path, request)
    return request
  }
  if (url.startsWith('local-file:')) {
    if (objects.has(url)) return objects.get(url)!
    const file = await db.files.get(url.slice(11))
    if (file) {
      const object = URL.createObjectURL(file.blob)
      objects.set(url, object)
      return object
    }
    return ''
  }
  return /^(https?:|blob:)/i.test(url) ? url : ''
}
export async function syncWorkspaceFiles(
  record: Record<string, unknown>,
  scope: string,
) {
  let serialized = JSON.stringify(record)
  if (!serialized.includes('local-file:')) return record
  const ids = new Set(
    [...serialized.matchAll(/"local-file:([a-f0-9-]{36})"/g)].map(
      (match) => match[1]!,
    ),
  )
  if (ids.size === 0) return record
  for (const id of ids) {
    const file = await db.files.get(id)
    if (!file || !supabase)
      throw new Error(
        'An offline attachment is missing on this device. Reattach it before syncing.',
      )
    const path = `${scope}/${id}/${file.name.replace(/[^a-zA-Z0-9._-]/g, '-')}`
    const { error } = await supabase.storage
      .from('kw-files')
      .upload(path, file.blob, {
        upsert: true,
        cacheControl: IMMUTABLE_CACHE_CONTROL,
      })
    if (error) throw error
    serialized = serialized.replaceAll(
      `"local-file:${id}"`,
      JSON.stringify(`storage:${path}`),
    )
  }
  return JSON.parse(serialized) as Record<string, unknown>
}
