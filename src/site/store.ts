import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useWorkspace } from '@/data'
import { useAccount } from '@/data/sync'
import { supabase } from '@/lib/supabase'
import { deleteSiteWeek, fetchSiteTracker, resetSiteGuestForTests, saveSiteInfo, saveSiteWeek } from './api'
import { calcOverall, createNextWeekDraft, normalizeManpowerDays, previousWeekOf, sortWeeks } from './calc'
import type { SiteInfo, SitePayload, SiteSaveState, SiteTracker, SiteWeek, SiteWeekPatch } from './types'

const CACHE_PREFIX = 'kw-site-tracker:v1:'
const CONFIRM_FALLBACK_PREFIX = 'kw-site-confirm-fallback:v1:'
const FRESH_SWITCH_MS = 60_000
const memoryCache = new Map<string, SitePayload>()
const lastFetchedAt = new Map<string, number>()

interface ConfirmFallbackEntry {
  confirmedAt: string | null
  confirmedBy: string | null
  confirmNote: string
}
const confirmFallbackCache = new Map<string, Record<string, ConfirmFallbackEntry>>()

useAccount.subscribe((account) => {
  const uid = account.session?.user?.id ?? null
  for (const key of memoryCache.keys()) {
    if (uid && !key.startsWith(`${uid}:`) && !key.startsWith('guest:')) {
      memoryCache.delete(key)
      lastFetchedAt.delete(key)
    }
  }
  for (const key of confirmFallbackCache.keys()) {
    if (uid && !key.startsWith(`${uid}:`) && !key.startsWith('guest:')) {
      confirmFallbackCache.delete(key)
    }
  }
})

function cacheKey(scope: string, projectId: string) {
  return `${scope}:${projectId}`
}

function readConfirmFallback(scope: string, projectId: string): Record<string, ConfirmFallbackEntry> {
  const key = cacheKey(scope, projectId)
  const mem = confirmFallbackCache.get(key)
  if (mem) return mem
  try {
    const raw = localStorage.getItem(`${CONFIRM_FALLBACK_PREFIX}${key}`)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const map = parsed as Record<string, ConfirmFallbackEntry>
      confirmFallbackCache.set(key, map)
      return map
    }
  } catch {
    // Ignore corrupt local fallback
  }
  return {}
}

function writeConfirmFallback(
  scope: string,
  projectId: string,
  weekStart: string,
  entry: ConfirmFallbackEntry | null,
) {
  const key = cacheKey(scope, projectId)
  const next = { ...readConfirmFallback(scope, projectId) }
  if (entry === null) {
    if (!(weekStart in next)) return
    delete next[weekStart]
  } else {
    next[weekStart] = entry
  }
  if (Object.keys(next).length === 0) {
    confirmFallbackCache.delete(key)
    try {
      localStorage.removeItem(`${CONFIRM_FALLBACK_PREFIX}${key}`)
    } catch {
      // Quota or private mode
    }
  } else {
    confirmFallbackCache.set(key, next)
    try {
      localStorage.setItem(`${CONFIRM_FALLBACK_PREFIX}${key}`, JSON.stringify(next))
    } catch {
      // Quota or private mode
    }
  }
}

function applyConfirmFallback(week: SiteWeek, fallback: Record<string, ConfirmFallbackEntry>): SiteWeek {
  if (week.confirmedAt !== undefined) return week
  const fb = fallback[week.weekStart]
  if (!fb) return week
  return {
    ...week,
    confirmedAt: fb.confirmedAt,
    confirmedBy: fb.confirmedBy,
    confirmNote: week.confirmNote !== undefined ? week.confirmNote : fb.confirmNote,
  }
}

function normalizePayload(payload: SitePayload, scope?: string, projectId?: string): SitePayload {
  const fallback = scope && projectId ? readConfirmFallback(scope, projectId) : null
  return {
    ...payload,
    weeks: payload.weeks.map((week) => {
      const normalized: SiteWeek = {
        ...week,
        manpower: Array.isArray(week.manpower)
          ? week.manpower.map((row) => ({ ...row, days: normalizeManpowerDays(row?.days) }))
          : [],
      }
      return fallback ? applyConfirmFallback(normalized, fallback) : normalized
    }),
  }
}

function readLocalCache(scope: string, projectId: string): SitePayload | null {
  const mem = memoryCache.get(cacheKey(scope, projectId))
  if (mem) return mem
  try {
    const raw = localStorage.getItem(`${CACHE_PREFIX}${cacheKey(scope, projectId)}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as SitePayload
    if (parsed?.tracker?.projectId === projectId && Array.isArray(parsed.weeks)) {
      const normalized = normalizePayload(parsed, scope, projectId)
      memoryCache.set(cacheKey(scope, projectId), normalized)
      return normalized
    }
  } catch {
    // Ignore corrupt local cache
  }
  return null
}

function writeLocalCache(scope: string, projectId: string, payload: SitePayload) {
  memoryCache.set(cacheKey(scope, projectId), payload)
  try {
    localStorage.setItem(`${CACHE_PREFIX}${cacheKey(scope, projectId)}`, JSON.stringify(payload))
  } catch {
    // Quota or private mode
  }
}

export function resetSiteCacheForTests() {
  memoryCache.clear()
  lastFetchedAt.clear()
  confirmFallbackCache.clear()
  resetSiteGuestForTests()
}

function payloadUnchanged(
  curTracker: SiteTracker | null,
  curWeeks: readonly SiteWeek[],
  nextTracker: SiteTracker,
  nextWeeks: readonly SiteWeek[],
): boolean {
  if (!curTracker || curTracker.updatedAt !== nextTracker.updatedAt) return false
  if (curWeeks.length !== nextWeeks.length) return false
  for (let i = 0; i < curWeeks.length; i++) {
    const a = curWeeks[i]!
    const b = nextWeeks[i]!
    if (
      a.weekStart !== b.weekStart
      || a.updatedAt !== b.updatedAt
      || a.confirmedAt !== b.confirmedAt
      || a.confirmNote !== b.confirmNote
    ) return false
  }
  return true
}

function syncProjectProgressToWorkspace(projectId: string, weeks: readonly SiteWeek[]) {
  const latest = sortWeeks(weeks).at(-1)
  if (!latest || latest.actualPct === null || latest.actualPct === undefined) return
  const nextPct = latest.actualPct
  const state = useWorkspace.getState()
  const existing = state.projects.find((p) => p.id === projectId)
  if (!existing || Math.abs(existing.progress - nextPct) < 1e-9) return
  useWorkspace.setState({
    projects: state.projects.map((p) => (p.id === projectId ? { ...p, progress: nextPct } : p)),
  })
}

/** Puts back, on `current`, only the fields and progress cells that `patch` set, using their values in `before`. */
function revertWeekPatch(current: SiteWeek, before: SiteWeek, patch: SiteWeekPatch): SiteWeek {
  const next: SiteWeek = { ...current }
  if (patch.progress) next.progress = { ...before.progress }
  else if (patch.progressPatch) {
    next.progress = { ...current.progress }
    for (const key of Object.keys(patch.progressPatch)) {
      if (key in before.progress) next.progress[key] = before.progress[key]!
      else delete next.progress[key]
    }
  }
  const fields = ['weekNo', 'reportNo', 'manpower', 'keyWorks', 'nextWeekPlan', 'plannedPct', 'actualPct', 'designPct', 'handoverPct', 'confirmNote'] as const
  for (const field of fields) {
    if (patch[field] !== undefined) (next as unknown as Record<string, unknown>)[field] = before[field]
  }
  if (patch.confirmedAt !== undefined) {
    next.confirmedAt = before.confirmedAt
    next.confirmedBy = before.confirmedBy
  }
  return next
}

export interface SiteTrackerState {
  tracker: SiteTracker | null
  weeks: SiteWeek[]
  people: Record<string, string>
  loading: boolean
  error: string
  saveState: SiteSaveState
  reload: () => Promise<void>
  updateInfo: (patch: Partial<SiteInfo>) => Promise<void>
  saveWeek: (weekStart: string, patch: SiteWeekPatch) => Promise<void>
  startWeek: (weekStart: string, carryOverNextPlan?: boolean) => Promise<SiteWeek>
  removeWeek: (weekStart: string) => Promise<void>
}

export function useSiteTracker(projectId: string): SiteTrackerState {
  const scope = useWorkspace((s) => s.scope)
  const realtimeScope = useAccount((s) => s.realtimeScope)

  const [data, setData] = useState<{ tracker: SiteTracker | null; weeks: SiteWeek[]; people: Record<string, string> }>(() => {
    const initial = readLocalCache(scope, projectId)
    return {
      tracker: initial?.tracker ?? null,
      weeks: initial ? sortWeeks(initial.weeks) : [],
      people: initial?.people ?? {},
    }
  })
  const { tracker, weeks, people } = data
  const [loading, setLoading] = useState(() => !readLocalCache(scope, projectId))
  const [error, setError] = useState('')
  const [saveState, setSaveState] = useState<SiteSaveState>({ kind: 'idle' })

  const stateRef = useRef({ tracker, weeks, people, scope, projectId })
  useLayoutEffect(() => {
    stateRef.current = { tracker, weeks, people, scope, projectId }
  }, [tracker, weeks, people, scope, projectId])

  const inflightWrites = useRef(0)
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const commitLocal = useCallback((nextTracker: SiteTracker, nextWeeks: SiteWeek[], nextPeople: Record<string, string>) => {
    const sorted = sortWeeks(nextWeeks)
    setData({ tracker: nextTracker, weeks: sorted, people: nextPeople })
    const payload: SitePayload = { tracker: nextTracker, weeks: sorted, people: nextPeople, now: new Date().toISOString() }
    writeLocalCache(scope, projectId, payload)
    syncProjectProgressToWorkspace(projectId, sorted)
  }, [scope, projectId])

  const reload = useCallback(async () => {
    const cached = readLocalCache(scope, projectId)
    if (!cached) setLoading(true)
    setError('')
    try {
      const raw = await fetchSiteTracker(projectId, scope)
      if (stateRef.current.projectId !== projectId || stateRef.current.scope !== scope) return
      // Server returned explicit confirmation state: trust it and clear any local fallback for that week.
      for (const week of raw.weeks) {
        if (week.confirmedAt !== undefined) writeConfirmFallback(scope, projectId, week.weekStart, null)
      }
      const loaded = normalizePayload(raw, scope, projectId)
      lastFetchedAt.set(cacheKey(scope, projectId), Date.now())
      const sorted = sortWeeks(loaded.weeks)
      if (!payloadUnchanged(stateRef.current.tracker, stateRef.current.weeks, loaded.tracker, sorted)) {
        commitLocal(loaded.tracker, sorted, loaded.people ?? {})
      }
    } catch (err) {
      if (stateRef.current.projectId !== projectId || stateRef.current.scope !== scope) return
      setError(err instanceof Error ? err.message : 'Could not load site progress tracker.')
    } finally {
      if (stateRef.current.projectId === projectId && stateRef.current.scope === scope) {
        setLoading(false)
      }
    }
  }, [projectId, scope, commitLocal])

  useEffect(() => {
    const key = cacheKey(scope, projectId)
    const cached = readLocalCache(scope, projectId)
    if (cached) {
      setData((prev) =>
        payloadUnchanged(prev.tracker, prev.weeks, cached.tracker, cached.weeks)
          ? prev
          : { tracker: cached.tracker, weeks: sortWeeks(cached.weeks), people: cached.people ?? {} },
      )
      setLoading(false)
    }
    const fetchedAt = lastFetchedAt.get(key) ?? 0
    if (cached && Date.now() - fetchedAt < FRESH_SWITCH_MS) return
    void reload()
  }, [projectId, scope, reload])

  // Subscribe to private kw-nbc:<projectId> Realtime broadcasts for live multi-staff sync.
  useEffect(() => {
    if (!supabase || scope === 'guest' || realtimeScope !== scope) return
    const client = supabase
    let channel: ReturnType<typeof client.channel> | null = null
    let hideTimer: ReturnType<typeof setTimeout> | null = null
    let paused = false
    let disposed = false
    let wasSubscribed = false

    const scheduleReload = () => {
      if (inflightWrites.current > 0) return
      if (reloadTimer.current) clearTimeout(reloadTimer.current)
      reloadTimer.current = setTimeout(() => {
        reloadTimer.current = null
        if (!disposed) void reload()
      }, 200)
    }

    const attach = (catchUp: boolean) => {
      if (disposed || channel) return
      const next = client.channel(`kw-nbc:${projectId}`, { config: { private: true } })
      channel = next
      const onMsg = (message: unknown) => {
        const col = (message as { payload?: { collection?: string } })?.payload?.collection
        if (col === 'site_trackers' || col === 'site_weeks') scheduleReload()
      }
      next.on('broadcast', { event: 'UPSERT' }, onMsg)
      next.on('broadcast', { event: 'DELETE' }, onMsg)
      next.subscribe((status) => {
        if (disposed || channel !== next) return
        if (status === 'SUBSCRIBED') {
          if (wasSubscribed || catchUp) scheduleReload()
          wasSubscribed = true
          catchUp = false
        }
      })
    }

    const detach = () => {
      if (!channel) return
      const prev = channel
      channel = null
      void client.removeChannel(prev)
    }

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (hideTimer || paused) return
        hideTimer = setTimeout(() => {
          hideTimer = null
          if (disposed || document.visibilityState !== 'hidden') return
          paused = true
          detach()
        }, 60_000)
      } else {
        if (hideTimer) { clearTimeout(hideTimer); hideTimer = null }
        if (paused) {
          paused = false
          attach(true)
        }
      }
    }

    attach(false)
    if (document.visibilityState === 'hidden') onVisibility()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      disposed = true
      if (hideTimer) clearTimeout(hideTimer)
      if (reloadTimer.current) { clearTimeout(reloadTimer.current); reloadTimer.current = null }
      document.removeEventListener('visibilitychange', onVisibility)
      detach()
    }
  }, [projectId, scope, realtimeScope, reload])

  const updateInfo = useCallback(async (patch: Partial<SiteInfo>) => {
    const cur = stateRef.current
    if (!cur.tracker) return
    const prevTracker = cur.tracker
    const optimistic: SiteTracker = {
      ...prevTracker,
      info: { ...prevTracker.info, ...patch },
      updatedAt: new Date().toISOString(),
    }
    commitLocal(optimistic, cur.weeks, cur.people)
    setSaveState({ kind: 'saving' })
    inflightWrites.current++
    try {
      const saved = await saveSiteInfo(cur.projectId, patch, cur.scope)
      const latest = stateRef.current
      if (latest.tracker) {
        commitLocal(
          { ...latest.tracker, info: saved.info, updatedAt: saved.updatedAt, updatedBy: saved.updatedBy },
          latest.weeks,
          latest.people,
        )
      }
      setSaveState({ kind: 'saved', at: saved.updatedAt })
    } catch (err) {
      commitLocal(prevTracker, cur.weeks, cur.people)
      setSaveState({ kind: 'error', message: err instanceof Error ? err.message : 'Could not save project info.' })
      throw err
    } finally {
      inflightWrites.current = Math.max(0, inflightWrites.current - 1)
    }
  }, [commitLocal])

  const saveWeek = useCallback(async (weekStart: string, patch: SiteWeekPatch) => {
    const cur = stateRef.current
    if (!cur.tracker) return
    const prevWeeks = cur.weeks
    const existing = prevWeeks.find((w) => w.weekStart === weekStart)
    const base = existing ?? createNextWeekDraft(cur.projectId, prevWeeks, weekStart)

    const nextProgress = { ...(patch.progress ?? base.progress) }
    if (patch.progressPatch) {
      for (const [k, v] of Object.entries(patch.progressPatch)) {
        if (v === null) delete nextProgress[k]
        else nextProgress[k] = v
      }
    }

    const draft: SiteWeek = {
      ...base,
      weekNo: patch.weekNo ?? base.weekNo,
      reportNo: patch.reportNo ?? base.reportNo,
      progress: nextProgress,
      manpower: patch.manpower ?? base.manpower,
      keyWorks: patch.keyWorks ?? base.keyWorks,
      nextWeekPlan: patch.nextWeekPlan ?? base.nextWeekPlan,
      plannedPct: patch.plannedPct !== undefined ? patch.plannedPct : base.plannedPct,
      designPct: patch.designPct !== undefined ? patch.designPct : base.designPct,
      handoverPct: patch.handoverPct !== undefined ? patch.handoverPct : base.handoverPct,
      actualPct: patch.actualPct !== undefined ? patch.actualPct : base.actualPct,
      confirmedAt: patch.confirmedAt === null
        ? null
        : typeof patch.confirmedAt === 'string'
          ? patch.confirmedAt
          : (base.confirmedAt ?? null),
      confirmedBy: patch.confirmedAt === null ? null : (base.confirmedBy ?? null),
      confirmNote: patch.confirmNote ?? base.confirmNote ?? '',
      updatedAt: new Date().toISOString(),
    }

    // Recompute actualPct whenever progress, designPct, or handoverPct changed (unless explicitly overridden)
    const prevW = previousWeekOf(prevWeeks, weekStart)
    const touchesProgress = Boolean(patch.progress || patch.progressPatch || patch.designPct !== undefined || patch.handoverPct !== undefined)
    let computedActual = draft.actualPct
    if (touchesProgress && patch.actualPct === undefined) {
      computedActual = Math.round(calcOverall(cur.tracker.structure, cur.tracker.info, draft, prevW).overall * 1e10) / 1e10
      draft.actualPct = computedActual
    }

    const optimisticWeeks = sortWeeks([...prevWeeks.filter((w) => w.weekStart !== weekStart), draft])
    commitLocal(cur.tracker, optimisticWeeks, cur.people)
    setSaveState({ kind: 'saving' })
    inflightWrites.current++
    try {
      const serverPatch: SiteWeekPatch = {
        ...patch,
        ...(touchesProgress && patch.actualPct === undefined ? { actualPct: computedActual } : {}),
      }
      const saved = await saveSiteWeek(cur.projectId, weekStart, serverPatch, cur.scope)
      let resolvedSaved = saved
      if (saved.confirmedAt !== undefined) {
        writeConfirmFallback(cur.scope, cur.projectId, weekStart, null)
      } else {
        if (patch.confirmedAt !== undefined || patch.confirmNote !== undefined) {
          writeConfirmFallback(cur.scope, cur.projectId, weekStart, {
            confirmedAt: draft.confirmedAt ?? null,
            confirmedBy: draft.confirmedBy ?? null,
            confirmNote: draft.confirmNote ?? '',
          })
        }
        resolvedSaved = applyConfirmFallback(saved, readConfirmFallback(cur.scope, cur.projectId))
      }
      const latest = stateRef.current
      // While newer edits are still in flight, this older response would roll their optimistic values back
      // for a moment (cells flicker to the old number). Keep the local copy; the last response reconciles.
      if (latest.tracker && inflightWrites.current <= 1) {
        const merged = sortWeeks([...latest.weeks.filter((w) => w.weekStart !== weekStart), resolvedSaved])
        commitLocal(latest.tracker, merged, latest.people)
      }
      setSaveState({ kind: 'saved', at: saved.updatedAt })
    } catch (err) {
      // Undo only what this save changed, on top of the latest state: restoring the whole
      // pre-save snapshot would also wipe edits made to other cells or weeks while it was in flight.
      const latest = stateRef.current
      const tracker = latest.tracker ?? cur.tracker
      const current = latest.weeks.find((w) => w.weekStart === weekStart)
      let rolledBack: SiteWeek[]
      if (!current || (!existing && current === draft)) {
        rolledBack = latest.weeks.filter((w) => w.weekStart !== weekStart)
        if (existing) rolledBack.push(existing)
      } else {
        const reverted = revertWeekPatch(current, existing ?? base, patch)
        if (touchesProgress && patch.actualPct === undefined) {
          reverted.actualPct = Math.round(
            calcOverall(tracker.structure, tracker.info, reverted, previousWeekOf(latest.weeks, weekStart)).overall * 1e10,
          ) / 1e10
        }
        rolledBack = [...latest.weeks.filter((w) => w.weekStart !== weekStart), reverted]
      }
      commitLocal(tracker, rolledBack, latest.people)
      setSaveState({ kind: 'error', message: err instanceof Error ? err.message : 'Could not save week.' })
      throw err
    } finally {
      inflightWrites.current = Math.max(0, inflightWrites.current - 1)
    }
  }, [commitLocal])

  const startWeek = useCallback(async (weekStart: string, carryOverNextPlan = false): Promise<SiteWeek> => {
    const cur = stateRef.current
    if (!cur.tracker) throw new Error('Site tracker is not loaded.')
    const existing = cur.weeks.find((w) => w.weekStart === weekStart)
    if (existing) return existing
    const draft = createNextWeekDraft(cur.projectId, cur.weeks, weekStart, carryOverNextPlan)
    const prevW = previousWeekOf(cur.weeks, weekStart)
    draft.actualPct = Math.round(calcOverall(cur.tracker.structure, cur.tracker.info, draft, prevW).overall * 1e10) / 1e10
    await saveWeek(weekStart, {
      weekNo: draft.weekNo,
      reportNo: draft.reportNo,
      progress: draft.progress,
      manpower: draft.manpower,
      keyWorks: draft.keyWorks,
      nextWeekPlan: draft.nextWeekPlan,
      plannedPct: draft.plannedPct,
      actualPct: draft.actualPct,
      designPct: draft.designPct,
      handoverPct: draft.handoverPct,
    })
    return stateRef.current.weeks.find((w) => w.weekStart === weekStart) ?? draft
  }, [saveWeek])

  const removeWeek = useCallback(async (weekStart: string) => {
    const cur = stateRef.current
    if (!cur.tracker) return
    const prevWeeks = cur.weeks
    const nextWeeks = prevWeeks.filter((w) => w.weekStart !== weekStart)
    commitLocal(cur.tracker, nextWeeks, cur.people)
    setSaveState({ kind: 'saving' })
    inflightWrites.current++
    try {
      await deleteSiteWeek(cur.projectId, weekStart, cur.scope)
      setSaveState({ kind: 'saved', at: new Date().toISOString() })
    } catch (err) {
      commitLocal(cur.tracker, prevWeeks, cur.people)
      setSaveState({ kind: 'error', message: err instanceof Error ? err.message : 'Could not delete week.' })
      throw err
    } finally {
      inflightWrites.current = Math.max(0, inflightWrites.current - 1)
    }
  }, [commitLocal])

  return {
    tracker,
    weeks,
    people,
    loading,
    error,
    saveState,
    reload,
    updateInfo,
    saveWeek,
    startWeek,
    removeWeek,
  }
}
