import { useAccount } from '@/data/account'
import { supabase } from '@/lib/supabase'
import { isChunkLoadError } from './chunkRecovery'

export type ClientErrorKind = 'react' | 'error' | 'unhandledrejection'

export interface ClientErrorRecord {
  id: string
  at: string
  kind: ClientErrorKind
  message: string
  stack: string
  componentStack?: string
  route: string
  release: string
  online: boolean
  userAgent: string
}

export interface CaptureOptions {
  kind: ClientErrorKind
  error: unknown
  componentStack?: string | null
  context?: Record<string, unknown>
}

const STORAGE_KEY = 'kw-client-errors:v1'
const MAX_LOCAL_ERRORS = 30
const DEDUPE_WINDOW_MS = 10_000
const MAX_REMOTE_REPORTS_PER_SESSION = 5
const MAX_MESSAGE_LEN = 500
const MAX_STACK_LEN = 2400
const MAX_ROUTE_LEN = 300
const MAX_COMPONENT_STACK_LEN = 1200

const IGNORED_MESSAGE_RE = /ResizeObserver loop (?:limit exceeded|completed with undelivered notifications)/i

const recentFingerprints = new Map<string, number>()
const listeners = new Set<() => void>()
let remoteReportsSent = 0
let remoteReportingDisabled = false

function currentRelease(): string {
  try {
    return typeof __APP_VERSION__ === 'string' && __APP_VERSION__.trim() ? __APP_VERSION__.trim() : 'dev'
  } catch {
    return 'dev'
  }
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

function extractError(error: unknown): { message: string; stack: string } {
  if (error instanceof Error) {
    const name = error.name && error.name !== 'Error' ? `${error.name}: ` : ''
    return {
      message: truncate(`${name}${error.message || 'Unknown error'}`.trim(), MAX_MESSAGE_LEN),
      stack: truncate(error.stack ?? '', MAX_STACK_LEN),
    }
  }
  if (typeof error === 'string') {
    return { message: truncate(error.trim() || 'Unknown error', MAX_MESSAGE_LEN), stack: '' }
  }
  try {
    const serialized = JSON.stringify(error)
    return { message: truncate(serialized || String(error), MAX_MESSAGE_LEN), stack: '' }
  } catch {
    return { message: truncate(String(error ?? 'Unknown error'), MAX_MESSAGE_LEN), stack: '' }
  }
}

function currentRoute(): string {
  if (typeof location === 'undefined') return '/'
  // Omit query strings/hashes so tokens or personal filter text are not logged.
  return truncate(location.pathname || '/', MAX_ROUTE_LEN)
}

function notify() {
  for (const fn of listeners) {
    try { fn() } catch { /* ignore listener errors */ }
  }
}

export function getClientErrors(): ClientErrorRecord[] {
  if (typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed as ClientErrorRecord[]
  } catch {
    return []
  }
}

function saveClientErrors(records: ClientErrorRecord[]) {
  if (typeof localStorage === 'undefined') return
  try {
    if (records.length === 0) localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(records.slice(0, MAX_LOCAL_ERRORS)))
  } catch {
    // Storage quota or private browsing must never throw during error handling.
  }
}

export function clearClientErrors() {
  saveClientErrors([])
  notify()
}

export function subscribeClientErrors(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

async function sendRemoteReport(record: ClientErrorRecord, context?: Record<string, unknown>) {
  if (remoteReportingDisabled || remoteReportsSent >= MAX_REMOTE_REPORTS_PER_SESSION) return
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return
  if (!supabase) return
  const session = useAccount.getState().session
  if (!session?.user?.id) return
  remoteReportsSent++
  try {
    const payloadContext: Record<string, unknown> = {
      online: record.online,
      userAgent: truncate(record.userAgent, 200),
      ...(record.componentStack ? { componentStack: truncate(record.componentStack, MAX_COMPONENT_STACK_LEN) } : {}),
      ...context,
    }
    const { error } = await supabase.rpc('kw_report_client_error', {
      p_kind: record.kind,
      p_message: record.message,
      p_stack: record.stack || null,
      p_route: record.route,
      p_release: record.release,
      p_context: payloadContext,
    })
    if (error && (error.code === '42883' || error.code === 'PGRST202')) {
      // Migration not deployed yet — stop retrying for this session.
      remoteReportingDisabled = true
    }
  } catch {
    // Error reporting must never cause secondary failures.
  }
}

/**
 * Records a client error in the local ring buffer and, when signed in and online,
 * sends a rate-limited, sanitized report to Supabase.
 */
export function captureClientError({ kind, error, componentStack, context }: CaptureOptions): ClientErrorRecord | null {
  if (isChunkLoadError(error)) return null
  const { message, stack } = extractError(error)
  if (!message || IGNORED_MESSAGE_RE.test(message)) return null

  const route = currentRoute()
  const now = Date.now()
  const fingerprint = `${kind}:${route}:${message}`
  const lastAt = recentFingerprints.get(fingerprint)
  if (lastAt !== undefined && now - lastAt < DEDUPE_WINDOW_MS) return null
  recentFingerprints.set(fingerprint, now)
  if (recentFingerprints.size > 50) {
    for (const [key, at] of recentFingerprints) {
      if (now - at >= DEDUPE_WINDOW_MS) recentFingerprints.delete(key)
    }
  }

  const id = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const record: ClientErrorRecord = {
    id,
    at: new Date(now).toISOString(),
    kind,
    message,
    stack,
    ...(componentStack ? { componentStack: truncate(componentStack.trim(), MAX_COMPONENT_STACK_LEN) } : {}),
    route,
    release: currentRelease(),
    online: typeof navigator === 'undefined' || navigator.onLine !== false,
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
  }

  const next = [record, ...getClientErrors()].slice(0, MAX_LOCAL_ERRORS)
  saveClientErrors(next)
  notify()
  void sendRemoteReport(record, context)
  return record
}

/** Formats one error record (or all stored records) into a plain-text report suitable for sharing. */
export function formatErrorReport(record?: ClientErrorRecord | null): string {
  const list = record ? [record] : getClientErrors()
  if (list.length === 0) return 'SingBuild Workspace — No client errors recorded.'
  return list.map((r) => [
    `[${r.at}] (${r.kind}) ${r.message}`,
    `Route: ${r.route} | Release: ${r.release} | Online: ${r.online ? 'yes' : 'no'}`,
    r.stack ? `Stack:\n${r.stack}` : '',
    r.componentStack ? `Component stack:\n${r.componentStack}` : '',
  ].filter(Boolean).join('\n')).join('\n\n---\n\n')
}

export function downloadErrorLog(filename = 'singbuild-error-log.json'): boolean {
  const records = getClientErrors()
  const payload = JSON.stringify({ exportedAt: new Date().toISOString(), release: currentRelease(), errors: records }, null, 2)
  const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return true
}

/** Installs global `error` and `unhandledrejection` listeners. Returns a cleanup function. */
export function installGlobalErrorReporting(): () => void {
  if (typeof addEventListener !== 'function') return () => {}
  const onError = (event: ErrorEvent) => {
    const err = event.error ?? (event.message ? new Error(event.message) : null)
    if (!err) return
    captureClientError({
      kind: 'error',
      error: err,
      context: event.filename ? { source: truncate(event.filename, 200), line: event.lineno, col: event.colno } : undefined,
    })
  }
  const onRejection = (event: PromiseRejectionEvent) => {
    if (event.reason === undefined || event.reason === null) return
    captureClientError({ kind: 'unhandledrejection', error: event.reason })
  }
  addEventListener('error', onError)
  addEventListener('unhandledrejection', onRejection)
  return () => {
    removeEventListener('error', onError)
    removeEventListener('unhandledrejection', onRejection)
  }
}

/** Resets in-memory deduplication and rate-limit counters (for unit tests). */
export function resetErrorReportingForTests() {
  recentFingerprints.clear()
  remoteReportsSent = 0
  remoteReportingDisabled = false
  clearClientErrors()
}
