import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useWorkspace } from '@/data'
import { useWorkspaceUI } from '@/shell/workspace'
import { calcOverall } from './calc'
import type { SiteTracker, SiteWeek, SiteWeekPatch } from './types'

const DRAFT_PREFIX = 'kw-site-draft:v1:'

interface StoredSiteDraft {
  overrides: Record<string, number | null>
  note: string
}

export interface SiteChangedItem {
  id: string
  floorId: string
  floorName: string
  floorShort: string
  name: string
  prev: number | null
  curr: number | null
}

export interface UseSiteUpdateDraftArgs {
  projectId: string
  tracker: SiteTracker
  week: SiteWeek
  prevWeek?: SiteWeek
  onSaveWeek: (weekStart: string, patch: SiteWeekPatch) => Promise<void>
}

export interface SiteUpdateDraft {
  confirmed: boolean
  busy: boolean
  error: string
  status: 'saved' | 'saving' | 'error'
  dirty: boolean
  effectiveWeek: SiteWeek
  changedItems: SiteChangedItem[]
  loweredCount: number
  contribution: number
  note: string
  setNote: (note: string) => void
  setActivityProgress: (activityId: string, value: number | null) => void
  confirm: () => Promise<boolean>
  reopen: () => Promise<void>
  deleteUpdate: () => Promise<void>
  clearError: () => void
}

function makeDraftKey(scope: string, projectId: string, weekStart: string): string {
  return `${DRAFT_PREFIX}${scope}:${projectId}:${weekStart}`
}

function readDraft(key: string): StoredSiteDraft | null {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const obj = parsed as { overrides?: unknown; note?: unknown }
    if (!obj.overrides || typeof obj.overrides !== 'object' || Array.isArray(obj.overrides)) return null
    const overrides: Record<string, number | null> = {}
    for (const [k, v] of Object.entries(obj.overrides as Record<string, unknown>)) {
      if (v === null || (typeof v === 'number' && Number.isFinite(v))) {
        overrides[k] = v
      }
    }
    return {
      overrides,
      note: typeof obj.note === 'string' ? obj.note : '',
    }
  } catch {
    return null
  }
}

function writeDraft(key: string, draft: StoredSiteDraft, baseNote: string) {
  try {
    if (Object.keys(draft.overrides).length === 0 && draft.note === baseNote) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, JSON.stringify(draft))
    }
  } catch {
    // Private mode or storage quota
  }
}

function clearDraft(key: string) {
  try {
    localStorage.removeItem(key)
  } catch {
    // Private mode or storage quota
  }
}

function sameValue(a: number | null, b: number | null): boolean {
  if (a === null && b === null) return true
  if (a === null || b === null) return false
  return Math.abs(a - b) <= 1e-6
}

export function useSiteUpdateDraft({
  projectId,
  tracker,
  week,
  prevWeek,
  onSaveWeek,
}: UseSiteUpdateDraftArgs): SiteUpdateDraft {
  const scope = useWorkspace((s) => s.scope)
  const confirmed = Boolean(week.confirmedAt)
  const draftKey = makeDraftKey(scope, projectId, week.weekStart)
  const baseNote = week.confirmNote ?? ''

  const [overrides, setOverrides] = useState<Record<string, number | null>>(() => {
    if (confirmed) return {}
    return readDraft(draftKey)?.overrides ?? {}
  })
  const [note, setNoteState] = useState<string>(() => {
    if (confirmed) return baseNote
    return readDraft(draftKey)?.note ?? baseNote
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const overridesRef = useRef(overrides)
  const noteRef = useRef(note)
  const prevKeyRef = useRef(draftKey)
  const prevConfirmedRef = useRef(confirmed)

  useEffect(() => {
    overridesRef.current = overrides
  }, [overrides])

  useEffect(() => {
    noteRef.current = note
  }, [note])

  // Reset/reload local draft when switching week, project, or account scope.
  useEffect(() => {
    if (prevKeyRef.current === draftKey) return
    prevKeyRef.current = draftKey
    prevConfirmedRef.current = confirmed
    const stored = confirmed ? null : readDraft(draftKey)
    const nextOverrides = stored?.overrides ?? {}
    const nextNote = stored?.note ?? baseNote
    overridesRef.current = nextOverrides
    noteRef.current = nextNote
    setOverrides(nextOverrides)
    setNoteState(nextNote)
    setError('')
  }, [draftKey, confirmed, baseNote])

  // Keep draft state aligned when confirmation flips externally (e.g. Realtime update or reopen).
  useEffect(() => {
    if (prevConfirmedRef.current === confirmed) return
    prevConfirmedRef.current = confirmed
    const nextOverrides: Record<string, number | null> = {}
    overridesRef.current = nextOverrides
    noteRef.current = baseNote
    setOverrides(nextOverrides)
    setNoteState(baseNote)
    if (confirmed) clearDraft(draftKey)
  }, [confirmed, baseNote, draftKey])

  const effectiveWeek = useMemo<SiteWeek>(() => {
    if (confirmed || Object.keys(overrides).length === 0) return week
    const mergedProgress: Record<string, number> = { ...week.progress }
    for (const [id, value] of Object.entries(overrides)) {
      if (value === null) delete mergedProgress[id]
      else mergedProgress[id] = value
    }
    const next: SiteWeek = { ...week, progress: mergedProgress }
    const actualPct = Math.round(calcOverall(tracker.structure, tracker.info, next, prevWeek).overall * 1e10) / 1e10
    return { ...next, actualPct }
  }, [confirmed, overrides, week, tracker.structure, tracker.info, prevWeek])

  const calc = useMemo(
    () => calcOverall(tracker.structure, tracker.info, effectiveWeek, prevWeek),
    [tracker.structure, tracker.info, effectiveWeek, prevWeek],
  )

  const changedItems = useMemo<SiteChangedItem[]>(() => {
    const items: SiteChangedItem[] = []
    for (const fl of calc.floors) {
      for (const cat of fl.categories) {
        const leaves = cat.subgroups.length > 0
          ? cat.subgroups.flatMap((sub) => sub.activities)
          : cat.activities
        for (const a of leaves) {
          if (Math.abs(a.delta) > 1e-6) {
            items.push({
              id: a.id,
              floorId: fl.id,
              floorName: fl.sheetName,
              floorShort: fl.shortLabel,
              name: a.name,
              prev: a.prev,
              curr: a.curr,
            })
          }
        }
      }
    }
    return items
  }, [calc])

  const loweredCount = useMemo(
    () => changedItems.filter((item) => (item.curr ?? 0) < (item.prev ?? 0) - 1e-6).length,
    [changedItems],
  )

  const contribution = calc.delta
  const dirty = Object.keys(overrides).length > 0 || note !== baseNote
  const status: 'saved' | 'saving' | 'error' = error ? 'error' : busy ? 'saving' : 'saved'

  const setActivityProgress = useCallback((activityId: string, value: number | null) => {
    if (confirmed) return
    const normalized = value === null || !Number.isFinite(value) ? null : value
    const persisted = Object.prototype.hasOwnProperty.call(week.progress, activityId)
      ? week.progress[activityId]!
      : null
    const nextOverrides = { ...overridesRef.current }
    if (sameValue(normalized, persisted)) {
      delete nextOverrides[activityId]
    } else {
      nextOverrides[activityId] = normalized
    }
    overridesRef.current = nextOverrides
    setOverrides(nextOverrides)
    writeDraft(draftKey, { overrides: nextOverrides, note: noteRef.current }, baseNote)
  }, [confirmed, week.progress, draftKey, baseNote])

  const setNote = useCallback((nextNote: string) => {
    if (confirmed) return
    noteRef.current = nextNote
    setNoteState(nextNote)
    writeDraft(draftKey, { overrides: overridesRef.current, note: nextNote }, baseNote)
  }, [confirmed, draftKey, baseNote])

  const confirm = useCallback(async (): Promise<boolean> => {
    setBusy(true)
    setError('')
    const prevSnapshot = {
      progress: { ...week.progress },
      confirmedAt: week.confirmedAt ?? null,
      confirmNote: week.confirmNote ?? '',
    }
    const trimmedNote = noteRef.current.trim()
    try {
      await onSaveWeek(week.weekStart, {
        progress: effectiveWeek.progress,
        confirmedAt: new Date().toISOString(),
        confirmNote: trimmedNote,
      })
      overridesRef.current = {}
      noteRef.current = trimmedNote
      setOverrides({})
      setNoteState(trimmedNote)
      clearDraft(draftKey)
      useWorkspaceUI.getState().notify('Update confirmed', () => {
        void onSaveWeek(week.weekStart, {
          progress: prevSnapshot.progress,
          confirmedAt: prevSnapshot.confirmedAt,
          confirmNote: prevSnapshot.confirmNote,
        }).catch((e) => {
          useWorkspaceUI.getState().notify(e instanceof Error ? e.message : 'Could not undo confirmation.')
        })
      })
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not confirm update.')
      return false
    } finally {
      setBusy(false)
    }
  }, [week, effectiveWeek.progress, onSaveWeek, draftKey])

  const reopen = useCallback(async (): Promise<void> => {
    setBusy(true)
    setError('')
    const savedNote = week.confirmNote ?? ''
    try {
      await onSaveWeek(week.weekStart, { confirmedAt: null })
      overridesRef.current = {}
      noteRef.current = savedNote
      setOverrides({})
      setNoteState(savedNote)
      clearDraft(draftKey)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reopen update.')
    } finally {
      setBusy(false)
    }
  }, [week.weekStart, week.confirmNote, onSaveWeek, draftKey])

  const deleteUpdate = useCallback(async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      await onSaveWeek(week.weekStart, {
        progress: { ...prevWeek?.progress },
        confirmedAt: null,
        confirmNote: '',
      })
      overridesRef.current = {}
      noteRef.current = ''
      setOverrides({})
      setNoteState('')
      clearDraft(draftKey)
      useWorkspaceUI.getState().notify('Update deleted. Activity values restored.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete update.')
    } finally {
      setBusy(false)
    }
  }, [week.weekStart, prevWeek, onSaveWeek, draftKey])

  const clearError = useCallback(() => {
    setError('')
  }, [])

  return {
    confirmed,
    busy,
    error,
    status,
    dirty,
    effectiveWeek,
    changedItems,
    loweredCount,
    contribution,
    note,
    setNote,
    setActivityProgress,
    confirm,
    reopen,
    deleteUpdate,
    clearError,
  }
}
