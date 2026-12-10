import { useEffect, useMemo, useRef, useState } from 'react'
import { useWorkspace } from '@/data'
import { useWorkspaceUI } from '@/shell/workspace'
import { confirmUpdate, deleteUpdate, reopenUpdate, saveDraft } from '../actions'
import { draftEntries } from '../submission-actions'
import { clearHandlerDraft, readHandlerDraft, writeHandlerDraft } from '../drafts'
import type { HandlerDraft } from '../drafts'
import { activityById, changedEntries, submissionId } from '../submissions'
import { parseProgress } from '../progress'
import type { Handler, NbcActivity, NbcSubmission, SubmissionEntry } from '../types'

const formatPercent = (progress: number) => String(Number((progress * 100).toFixed(8)))
export type DraftStatus = 'saved' | 'saving' | 'local' | 'error'

/** O(1)-construction overlay over a large base ReadonlyMap so per-keystroke edits never clone ~10k entries. */
class OverlayMap<K, V> implements ReadonlyMap<K, V> {
  private base: ReadonlyMap<K, V>
  private overrides: ReadonlyMap<K, V>
  constructor(base: ReadonlyMap<K, V>, overrides: ReadonlyMap<K, V>) {
    this.base = base
    this.overrides = overrides
  }
  get size() {
    let n = this.base.size
    for (const k of this.overrides.keys()) if (!this.base.has(k)) n++
    return n
  }
  get(key: K) { return this.overrides.has(key) ? this.overrides.get(key) : this.base.get(key) }
  has(key: K) { return this.overrides.has(key) || this.base.has(key) }
  forEach(cb: (value: V, key: K, map: ReadonlyMap<K, V>) => void, thisArg?: unknown) {
    for (const [k, v] of this.entries()) cb.call(thisArg, v, k, this)
  }
  *entries(): MapIterator<[K, V]> {
    for (const [k, v] of this.base) yield [k, this.overrides.has(k) ? this.overrides.get(k)! : v] as [K, V]
    for (const [k, v] of this.overrides) if (!this.base.has(k)) yield [k, v] as [K, V]
  }
  *keys(): MapIterator<K> { for (const [k] of this.entries()) yield k }
  *values(): MapIterator<V> { for (const [, v] of this.entries()) yield v }
  [Symbol.iterator](): MapIterator<[K, V]> { return this.entries() }
}

function sameOwnDraftSnapshot(a: NbcSubmission, b: NbcSubmission) {
  if (a === b) return true
  if (a.status !== b.status || a.note !== b.note || a.entries.length !== b.entries.length) return false
  if (a.entries === b.entries) return true
  for (let i = 0; i < a.entries.length; i++) {
    const l = a.entries[i]!, r = b.entries[i]!
    if (l.activityId !== r.activityId || Math.abs(l.progress - r.progress) > 1e-12 || Math.abs(l.previous - r.previous) > 1e-12 || l.remark !== r.remark || l.baseRevision !== r.baseRevision) return false
  }
  return true
}

function parseEntry(entry: SubmissionEntry, formValue: HandlerDraft): SubmissionEntry {
  const value = formValue.values[entry.activityId], parsed = parseProgress(value?.text ?? formatPercent(entry.progress))
  if (parsed.message) throw new Error(parsed.message)
  return { ...entry, progress: parsed.progress, remark: value?.remark ?? entry.remark, baseRevision: value?.baseRevision ?? entry.baseRevision }
}

interface Args { projectId: string; week: string; handler: Handler; activities: NbcActivity[]; submission?: NbcSubmission }

/** Draft, autosave and confirmation state for one handler and week. */
export function useUpdateDraft({ projectId, week, handler, activities, submission }: Args) {
  const scope = useWorkspace((s) => s.scope), syncKind = useWorkspace((s) => s.sync.kind)
  const ownId = submissionId(projectId, week, handler)
  const [saved] = useState(() => (submission?.status !== 'confirmed' ? readHandlerDraft(scope, projectId, week, handler, activities[0]?.baselineResetAt) : null))
  // Only edited rows are journaled. The previous full copy wrote every activity to localStorage on each keystroke.
  const [form, setForm] = useState<HandlerDraft>(() => {
    if (!saved) return { values: {}, note: submission?.note ?? '' }
    const initial = draftEntries(week, handler, projectId)
    const byId = new Map(initial.map((e) => [e.activityId, e]))
    const values = Object.fromEntries(Object.entries(saved.values).filter(([id, value]) => {
      const entry = byId.get(id)
      return entry && (value.text !== formatPercent(entry.progress) || value.remark !== entry.remark)
    }))
    return { values, note: saved.note }
  })
  const [dirty, setDirty] = useState(() => !!saved), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set())
  const confirmed = submission?.status === 'confirmed'
  // draftEntries scans every activity in the store; recompute it only when its inputs materially change,
  // skipping self-autosave commits and server updatedAt acknowledgements with identical entries.
  const storeActivities = useWorkspace((s) => s.nbc_activities), storeSubmissions = useWorkspace((s) => s.nbc_submissions), storeProjects = useWorkspace((s) => s.projects)
  const lastPersistedRef = useRef<NbcSubmission | undefined>(undefined)
  const rowsCacheRef = useRef<{
    week: string; handler: Handler; projectId: string
    activities: typeof storeActivities; projects: typeof storeProjects
    newer: NbcSubmission[]; own: NbcSubmission | undefined; rows: SubmissionEntry[]
  } | null>(null)
  const rows = useMemo(() => {
    const subs = storeSubmissions ?? []
    const newer: NbcSubmission[] = []
    let own: NbcSubmission | undefined
    for (const s of subs) {
      if (s.id === ownId) own = s
      else if (s.projectId === projectId && s.weekStart > week) newer.push(s)
    }
    const prev = rowsCacheRef.current
    if (
      prev
      && prev.week === week
      && prev.handler === handler
      && prev.projectId === projectId
      && prev.activities === storeActivities
      && prev.projects === storeProjects
      && prev.newer.length === newer.length
      && prev.newer.every((s, i) => s === newer[i])
      && (
        own === prev.own
        || (own?.status === 'draft' && lastPersistedRef.current && sameOwnDraftSnapshot(lastPersistedRef.current, own))
        || (own?.status === 'draft' && prev.own?.status === 'draft' && sameOwnDraftSnapshot(prev.own, own))
      )
    ) {
      prev.own = own
      return prev.rows
    }
    const next = draftEntries(week, handler, projectId)
    rowsCacheRef.current = { week, handler, projectId, activities: storeActivities, projects: storeProjects, newer, own, rows: next }
    return next
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- draftEntries reads these store slices through getState().
  }, [week, handler, projectId, ownId, storeActivities, storeSubmissions, storeProjects])

  const byId = useMemo(() => activityById(activities), [activities])

  // One pass over `rows` (only when `rows` itself changes, never on keystrokes).
  const base = useMemo(() => {
    const entryById = new Map<string, SubmissionEntry>()
    const baseShownById = new Map<string, SubmissionEntry>()
    const baseProgressOf = new Map<string, number>()
    const baseChanged = new Map<string, SubmissionEntry>()
    const baseInvalid = new Set<string>()
    let needCount = 0
    for (const entry of rows) {
      entryById.set(entry.activityId, entry)
      if (entry.previous < 1) needCount++
      if (Number.isFinite(entry.progress) && entry.progress >= 0 && entry.progress <= 1) {
        const p = Number((entry.progress * 100).toFixed(8)) / 100
        const clean = p === entry.progress ? entry : { ...entry, progress: p }
        baseShownById.set(entry.activityId, clean)
        baseProgressOf.set(entry.activityId, clean.progress)
        if (Math.abs(clean.progress - clean.previous) > 1e-12) baseChanged.set(entry.activityId, clean)
      } else {
        baseInvalid.add(entry.activityId)
        baseShownById.set(entry.activityId, entry)
        baseProgressOf.set(entry.activityId, entry.progress)
        if (Math.abs(entry.progress - entry.previous) > 1e-12) baseChanged.set(entry.activityId, entry)
      }
    }
    return { entryById, baseShownById, baseProgressOf, baseChanged, baseInvalid, needCount }
  }, [rows])

  // Confirmed view maps directly from submission.entries.
  const confirmedState = useMemo(() => {
    if (!confirmed || !submission) return null
    const shownById = new Map<string, SubmissionEntry>()
    const progressOf = new Map<string, number>()
    let needCount = 0
    for (const e of submission.entries) {
      shownById.set(e.activityId, e)
      progressOf.set(e.activityId, e.progress)
      if (e.previous < 1) needCount++
    }
    const changed = changedEntries(submission.entries)
    const changedIds = new Set(changed.map((e) => e.activityId))
    const lowered = changed.filter((e) => e.progress < e.previous)
    const contribution = changed.reduce((sum, e) => sum + (e.progress - e.previous) * (byId.get(e.activityId)?.globalWeight ?? 0), 0)
    return { shown: submission.entries, shownById, progressOf, changed, changedIds, lowered, contribution, invalid: new Set<string>(), needCount, totalCount: submission.entries.length }
  }, [confirmed, submission, byId])

  // Incremental delta over edited IDs only: O(|edited| + |changed|) per keystroke instead of O(10,000).
  const draftState = useMemo(() => {
    if (confirmed) return null
    const editedIds = Object.keys(form.values)
    const editedEntries = new Map<string, SubmissionEntry>()
    const editedProgress = new Map<string, number>()
    const invalid = new Set<string>(base.baseInvalid)
    const changedMap = new Map<string, SubmissionEntry>(base.baseChanged)
    for (const id of editedIds) {
      const entry = base.entryById.get(id)
      if (!entry) continue
      try {
        const next = parseEntry(entry, form)
        invalid.delete(id)
        editedEntries.set(id, next)
        editedProgress.set(id, next.progress)
        if (Math.abs(next.progress - next.previous) > 1e-12) changedMap.set(id, next)
        else changedMap.delete(id)
      } catch {
        invalid.add(id)
        editedEntries.set(id, entry)
        editedProgress.set(id, entry.progress)
        if (Math.abs(entry.progress - entry.previous) > 1e-12) changedMap.set(id, entry)
        else changedMap.delete(id)
      }
    }
    const shownById: ReadonlyMap<string, SubmissionEntry> = editedEntries.size
      ? new OverlayMap(base.baseShownById, editedEntries)
      : base.baseShownById
    const progressOf: ReadonlyMap<string, number> = editedProgress.size
      ? new OverlayMap(base.baseProgressOf, editedProgress)
      : base.baseProgressOf
    const changed = [...changedMap.values()]
    const changedIds: ReadonlySet<string> = new Set(changedMap.keys())
    const lowered = changed.filter((e) => e.progress < e.previous)
    let contribution = 0
    for (const e of changed) contribution += (e.progress - e.previous) * (byId.get(e.activityId)?.globalWeight ?? 0)
    return { editedEntries, shownById, progressOf, changed, changedIds, lowered, contribution, invalid, needCount: base.needCount, totalCount: rows.length }
  }, [confirmed, base, form, byId, rows.length])

  const active = confirmedState ?? draftState!
  const { shownById, progressOf, changed, changedIds, lowered, contribution, invalid, needCount, totalCount } = active

  // Lazily materialize `shown` array only if a consumer accesses `draft.shown` directly.
  const shownRef = useRef<{ key: unknown; list: SubmissionEntry[] } | null>(null)
  const getShown = () => {
    if (confirmedState) return confirmedState.shown
    if (shownRef.current?.key === draftState) return shownRef.current.list
    const list = draftState!.editedEntries.size === 0
      ? rows
      : rows.map((entry) => draftState!.editedEntries.get(entry.activityId) ?? base.baseShownById.get(entry.activityId) ?? entry)
    shownRef.current = { key: draftState, list }
    return list
  }

  function change(next: HandlerDraft) {
    setForm(next); setDirty(true)
    try {
      writeHandlerDraft(scope, projectId, week, handler, next)
      setError('')
    } catch {
      if (scope === 'guest') setError('Could not autosave on this device. Keep this page open.')
    }
  }
  function field(id: string, patch: Partial<HandlerDraft['values'][string]>) {
    const entry = base.entryById.get(id)!
    setTouched((old) => new Set(old).add(id))
    change({ ...form, values: { ...form.values, [id]: { text: formatPercent(entry.progress), remark: entry.remark, baseRevision: entry.baseRevision, ...form.values[id], ...patch } } })
  }
  function persist() {
    // Validate any invalid stored rows that were not fixed in form.values, plus every edited row.
    for (const id of base.baseInvalid) {
      if (!form.values[id]) parseEntry(base.entryById.get(id)!, form)
    }
    const entriesToSave: SubmissionEntry[] = []
    const seen = new Set<string>()
    for (const id of Object.keys(form.values)) {
      const entry = base.entryById.get(id)
      if (!entry) continue
      seen.add(id)
      entriesToSave.push(parseEntry(entry, form))
    }
    if (submission?.entries) {
      for (const e of submission.entries) {
        if (seen.has(e.activityId)) continue
        const row = base.entryById.get(e.activityId)
        if (row) { seen.add(e.activityId); entriesToSave.push(row) }
      }
    }
    for (const [id, entry] of base.baseChanged) {
      if (!seen.has(id)) { seen.add(id); entriesToSave.push(entry) }
    }
    saveDraft(week, handler, entriesToSave, form.note, projectId)
    lastPersistedRef.current = useWorkspace.getState().nbc_submissions?.find((s) => s.id === ownId)
    setDirty(false)
  }
  useEffect(() => {
    if (!dirty || confirmed || busy) return
    const timer = setTimeout(() => { try { persist(); setError('') } catch (e) { setError((e as Error).message) } }, 400)
    return () => clearTimeout(timer)
    // Raw keystrokes are journaled synchronously. Server acknowledgements do not restart the timer.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [form, dirty, confirmed, busy])

  async function run(action: () => Promise<void>) { setBusy(true); try { await action(); setError('') } catch (e) { setError((e as Error).message) } finally { setBusy(false) } }
  const confirm = () => run(async () => {
    persist()
    const result = await confirmUpdate(week, handler, projectId)
    clearHandlerDraft(scope, projectId, week, handler)
    useWorkspaceUI.getState().notify('Update confirmed', () => { void result.undo().catch((e) => useWorkspaceUI.getState().notify((e as Error).message)) })
  })
  const edit = () => run(async () => { await reopenUpdate(week, handler, projectId) })
  const remove = () => run(async () => {
    await deleteUpdate(week, handler, projectId)
    clearHandlerDraft(useWorkspace.getState().scope, projectId, week, handler)
    useWorkspaceUI.getState().notify('Update deleted. Activity values restored.')
  })
  const status: DraftStatus = dirty ? 'saving' : syncKind === 'error' ? 'error' : scope !== 'guest' && syncKind !== 'saved' ? 'local' : 'saved'
  return {
    confirmed, rows,
    get shown() { return getShown() },
    shownById, progressOf, changed, changedIds, lowered, contribution, invalid, touched, needCount, totalCount,
    status, error, busy,
    text: (id: string) => form.values[id]?.text ?? formatPercent(base.entryById.get(id)?.progress ?? 0),
    remark: (id: string) => form.values[id]?.remark ?? base.entryById.get(id)?.remark ?? '',
    setText: (id: string, text: string) => field(id, { text }),
    setRemark: (id: string, remark: string) => field(id, { remark }),
    note: form.note, setNote: (note: string) => change({ ...form, note }),
    confirm, edit, remove,
  }
}
