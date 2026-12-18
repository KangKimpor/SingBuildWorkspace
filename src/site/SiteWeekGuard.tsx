import '@/nbc/export/export.css'
import * as Dialog from '@radix-ui/react-dialog'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, ArrowRight, CalendarDays, X } from '@/components/icons'
import { weekLabel } from '@/nbc/submissions'
import type { SiteWeek, SiteWeekPatch } from './types'

/** A week as the dialogs need to talk about it: a report number and its Sun–Sat range. */
export interface WeekRef {
  weekStart: string
  reportNo: string
}

export function weekTitle(week: WeekRef) {
  const range = weekLabel(week.weekStart)
  return week.reportNo ? `${week.reportNo} · ${range}` : range
}

/** Resolve a weekStart to the report number shown elsewhere in the tracker (if the week exists). */
export function toWeekRef(weeks: readonly SiteWeek[], weekStart: string | null | undefined): WeekRef | null {
  if (!weekStart) return null
  const week = weeks.find((w) => w.weekStart === weekStart)
  return { weekStart, reportNo: week?.reportNo ?? '' }
}

/* ── Switch week confirmation ───────────────────────────────────────────────── */

export function SwitchWeekDialog({
  current,
  target,
  onCancel,
  onConfirm,
}: {
  current: WeekRef | null
  target: WeekRef | null
  onCancel: () => void
  onConfirm: () => void
}) {
  const open = Boolean(current && target && current.weekStart !== target.weekStart)
  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onCancel() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="scrim" />
        <Dialog.Content
          className="event-editor project-editor glass report-sheet site-confirm-sheet site-week-dialog"
          data-material="thick"
        >
          <header className="report-sheet-head">
            <div className="report-sheet-heading">
              <Dialog.Title className="report-sheet-title">
                {target ? `Switch to ${weekTitle(target)}?` : 'Switch reporting week?'}
              </Dialog.Title>
              <Dialog.Description className="report-sheet-lede">
                The week you pick is the week every change is saved to.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" className="report-sheet-close" aria-label="Close">
                <X size={16} aria-hidden="true" />
              </button>
            </Dialog.Close>
          </header>

          {current && target && (
            <div className="site-week-compare">
              <div className="site-week-compare-row">
                <span className="site-week-compare-label">Editing now</span>
                <span className="site-week-compare-value">{weekTitle(current)}</span>
              </div>
              <span className="site-week-compare-arrow" aria-hidden="true">
                <ArrowRight size={14} />
              </span>
              <div className="site-week-compare-row" data-tone="target">
                <span className="site-week-compare-label">After switch</span>
                <span className="site-week-compare-value">{weekTitle(target)}</span>
              </div>
            </div>
          )}

          <p className="site-week-warning">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>All edits will apply to the selected week — not to today&rsquo;s date.</span>
          </p>

          <footer className="report-actions">
            <button type="button" className="report-cancel" onClick={onCancel}>
              Cancel
            </button>
            <button type="button" className="report-primary" onClick={onConfirm}>
              {target ? `Switch to ${target.reportNo || weekLabel(target.weekStart)}` : 'Switch week'}
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/* ── First edit of a week confirmation ──────────────────────────────────────── */

export function FirstEditDialog({
  week,
  onCancel,
  onConfirm,
}: {
  week: WeekRef | null
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <Dialog.Root open={Boolean(week)} onOpenChange={(next) => { if (!next) onCancel() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="scrim" />
        <Dialog.Content
          className="event-editor project-editor glass report-sheet site-confirm-sheet site-week-dialog"
          data-material="thick"
        >
          <header className="report-sheet-head">
            <div className="report-sheet-heading">
              <Dialog.Title className="report-sheet-title">
                {week ? `You\u2019re editing ${weekTitle(week)}` : 'Which week are you editing?'}
              </Dialog.Title>
              <Dialog.Description className="report-sheet-lede">
                Your first change this session will be saved to this week. Is this the week you want to update?
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" className="report-sheet-close" aria-label="Close">
                <X size={16} aria-hidden="true" />
              </button>
            </Dialog.Close>
          </header>

          {week && (
            <p className="site-week-target">
              <CalendarDays size={15} aria-hidden="true" />
              <span>{weekTitle(week)}</span>
            </p>
          )}

          <footer className="report-actions">
            <button type="button" className="report-cancel" onClick={onCancel}>
              Change week
            </button>
            <button type="button" className="report-primary" onClick={onConfirm}>
              {week ? `Yes, edit ${week.reportNo || weekLabel(week.weekStart)}` : 'Yes, edit this week'}
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/* ── First-edit guard ───────────────────────────────────────────────────────── */

const CONFIRMED_PREFIX = 'kw-site-week-confirmed:v1:'

function confirmedKey(projectId: string) {
  return `${CONFIRMED_PREFIX}${projectId}`
}

/** Weeks the staff already confirmed in this browser tab, so a refresh does not re-ask. */
function readConfirmedWeeks(projectId: string): Set<string> {
  try {
    const raw = sessionStorage.getItem(confirmedKey(projectId))
    if (!raw) return new Set()
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((value): value is string => typeof value === 'string'))
  } catch {
    return new Set()
  }
}

function writeConfirmedWeeks(projectId: string, weeks: ReadonlySet<string>) {
  try {
    sessionStorage.setItem(confirmedKey(projectId), JSON.stringify([...weeks]))
  } catch {
    // Private mode or a full quota: the in-memory set still guards this session.
  }
}

interface PendingSave {
  weekStart: string
  patch: SiteWeekPatch
  resolve: () => void
}

/**
 * Wraps `saveWeek` so the first write to a week in this tab asks "is this the week you want to update?"
 * before it is saved. Saves that arrive while the question is open queue behind it and are applied in
 * order on confirm, or dropped (with a `resetNonce` bump so the views reload saved values) on cancel.
 */
export function useFirstEditGuard({
  projectId,
  saveWeek,
}: {
  projectId: string
  saveWeek: (weekStart: string, patch: SiteWeekPatch) => Promise<void>
}) {
  const [dialogWeek, setDialogWeek] = useState<string | null>(null)
  const [resetNonce, setResetNonce] = useState(0)
  const dialogWeekRef = useRef<string | null>(null)
  const pendingRef = useRef<PendingSave[]>([])
  const confirmedRef = useRef<Set<string>>(new Set())
  const projectRef = useRef<string | null>(null)
  const saveRef = useRef(saveWeek)

  useEffect(() => {
    saveRef.current = saveWeek
  }, [saveWeek])

  // Load the tab's confirmed weeks for this project; anything queued for a previous project is dropped.
  useEffect(() => {
    projectRef.current = projectId
    confirmedRef.current = readConfirmedWeeks(projectId)
    const pending = pendingRef.current
    pendingRef.current = []
    dialogWeekRef.current = null
    setDialogWeek(null)
    for (const item of pending) item.resolve()
  }, [projectId])

  // Resolve anything still queued if this tracker unmounts, so no child awaits forever.
  useEffect(() => () => {
    const pending = pendingRef.current
    pendingRef.current = []
    for (const item of pending) item.resolve()
  }, [])

  const markWeekConfirmed = useCallback((weekStart: string) => {
    if (confirmedRef.current.has(weekStart)) return
    const next = new Set(confirmedRef.current)
    next.add(weekStart)
    confirmedRef.current = next
    const projectId = projectRef.current
    if (projectId) writeConfirmedWeeks(projectId, next)
  }, [])

  const guardedSaveWeek = useCallback((weekStart: string, patch: SiteWeekPatch): Promise<void> => {
    if (confirmedRef.current.has(weekStart)) return saveRef.current(weekStart, patch)
    return new Promise<void>((resolve) => {
      pendingRef.current.push({ weekStart, patch, resolve })
      // One dialog at a time: later saves queue behind the open question.
      if (dialogWeekRef.current === null) {
        dialogWeekRef.current = weekStart
        setDialogWeek(weekStart)
      }
    })
  }, [])

  const confirmFirstEdit = useCallback(() => {
    const pending = pendingRef.current
    pendingRef.current = []
    dialogWeekRef.current = null
    setDialogWeek(null)
    for (const item of pending) markWeekConfirmed(item.weekStart)
    const save = saveRef.current
    void (async () => {
      // Sequential so rapid edits land in the order they were typed, last one winning.
      for (const item of pending) {
        try {
          await save(item.weekStart, item.patch)
        } catch {
          // saveWeek already reports failures through saveState.
        } finally {
          item.resolve()
        }
      }
    })()
  }, [markWeekConfirmed])

  const cancelFirstEdit = useCallback(() => {
    const pending = pendingRef.current
    pendingRef.current = []
    dialogWeekRef.current = null
    setDialogWeek(null)
    for (const item of pending) item.resolve()
    // Remount the views so unsaved input state falls back to the saved week.
    setResetNonce((n) => n + 1)
  }, [])

  return {
    guardedSaveWeek,
    markWeekConfirmed,
    firstEditWeek: dialogWeek,
    confirmFirstEdit,
    cancelFirstEdit,
    resetNonce,
  }
}
