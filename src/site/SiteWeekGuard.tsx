import '@/nbc/export/export.css'
import * as Dialog from '@radix-ui/react-dialog'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { AlertTriangle, ArrowRight, CalendarDays, X } from '@/components/icons'
import { weekLabel } from '@/nbc/submissions'
import { prefersReducedMotion } from './liquidSpring'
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

function useGlassPointerGlow() {
  const rafRef = useRef(0)
  useEffect(() => () => cancelAnimationFrame(rafRef.current), [])
  return useCallback((e: ReactPointerEvent<HTMLElement>) => {
    if (e.pointerType !== 'mouse' || prefersReducedMotion()) return
    const el = e.currentTarget
    const clientX = e.clientX
    const clientY = e.clientY
    cancelAnimationFrame(rafRef.current)
    rafRef.current = requestAnimationFrame(() => {
      const r = el.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) return
      const x = clientX - r.left
      const y = clientY - r.top
      el.style.setProperty('--mx', `${x}px`)
      el.style.setProperty('--my', `${y}px`)
      el.style.setProperty('--mx-ax', `${40 + (x / r.width) * 40}%`)
      el.style.setProperty('--mx-ay', `${40 + (y / r.height) * 40}%`)
    })
  }, [])
}

/* ── Switch week confirmation ───────────────────────────────────────────────── */

export function SwitchWeekDialog({
  current,
  target,
  currentIsPast = false,
  targetIsPast,
  onCancel,
  onConfirm,
}: {
  current: WeekRef | null
  target: WeekRef | null
  currentIsPast?: boolean
  targetIsPast?: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const open = Boolean(current && target && current.weekStart !== target.weekStart)
  const resolvedTargetPast =
    targetIsPast ?? Boolean(current && target && target.weekStart < current.weekStart)
  const onGlassMove = useGlassPointerGlow()

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onCancel() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="scrim swg-scrim" />
        <Dialog.Content
          className="event-editor project-editor report-sheet site-confirm-sheet site-week-dialog swg-lg"
          data-tone={resolvedTargetPast ? 'past' : undefined}
          onPointerMove={onGlassMove}
        >
          <span className="swg-aurora-clip" aria-hidden="true">
            <span className="swg-aurora" />
          </span>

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
              <button type="button" className="report-sheet-close swg-close" aria-label="Close">
                <X size={16} aria-hidden="true" />
              </button>
            </Dialog.Close>
          </header>

          {current && target && (
            <div className="site-week-compare">
              <div
                className="site-week-compare-row swg-card"
                data-tone={currentIsPast ? 'past' : undefined}
              >
                <span className="swg-card-aurora" aria-hidden="true" />
                <span className="site-week-compare-label">Editing now</span>
                <span className="site-week-compare-value">{weekTitle(current)}</span>
              </div>
              <span className="site-week-compare-arrow" aria-hidden="true">
                <ArrowRight size={14} />
              </span>
              <div
                className="site-week-compare-row swg-card swg-card-target"
                data-tone={resolvedTargetPast ? 'past' : 'target'}
              >
                <span className="swg-card-aurora" aria-hidden="true" />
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
            <button type="button" className="report-cancel swg-cancel" onClick={onCancel}>
              Cancel
            </button>
            <button type="button" className="report-primary swg-primary" onClick={onConfirm}>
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
  isPast = false,
  onCancel,
  onConfirm,
}: {
  week: WeekRef | null
  isPast?: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const onGlassMove = useGlassPointerGlow()

  return (
    <Dialog.Root open={Boolean(week)} onOpenChange={(next) => { if (!next) onCancel() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="scrim swg-scrim" />
        <Dialog.Content
          className="event-editor project-editor report-sheet site-confirm-sheet site-week-dialog swg-lg"
          data-tone={isPast ? 'past' : undefined}
          onPointerMove={onGlassMove}
        >
          <span className="swg-aurora-clip" aria-hidden="true">
            <span className="swg-aurora" />
          </span>

          <header className="report-sheet-head">
            <div className="report-sheet-heading">
              <Dialog.Title className="report-sheet-title">
                {week ? `You\u2019re editing ${weekTitle(week)}` : 'Which week are you editing?'}
              </Dialog.Title>
              <Dialog.Description className="report-sheet-lede">
                Your first update in this week will be saved here. Is this the week you want to update?
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" className="report-sheet-close swg-close" aria-label="Close">
                <X size={16} aria-hidden="true" />
              </button>
            </Dialog.Close>
          </header>

          {week && (
            <p className="site-week-target swg-card swg-card-target" data-tone={isPast ? 'past' : 'target'}>
              <span className="swg-card-aurora" aria-hidden="true" />
              <CalendarDays size={15} aria-hidden="true" />
              <span>{weekTitle(week)}</span>
            </p>
          )}

          <footer className="report-actions">
            <button type="button" className="report-cancel swg-cancel" onClick={onCancel}>
              Change week
            </button>
            <button type="button" className="report-primary swg-primary" onClick={onConfirm}>
              {week ? `Yes, edit ${week.reportNo || weekLabel(week.weekStart)}` : 'Yes, edit this week'}
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/* ── Delete week confirmation ───────────────────────────────────────────────── */

function DeleteWeekForm({
  week,
  onCancel,
  onConfirm,
}: {
  week: WeekRef
  onCancel: () => void
  onConfirm: () => void
}) {
  const inputId = useId()
  const [typed, setTyped] = useState('')
  const expected = week.reportNo || weekLabel(week.weekStart)
  const matches = typed.trim() === expected

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (matches) onConfirm()
      }}
    >
      <div className="swg-confirm-field">
        <label htmlFor={inputId} className="swg-confirm-label">
          Type <strong>{expected}</strong> to confirm
        </label>
        <input
          id={inputId}
          type="text"
          className="swg-confirm-input"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          placeholder={expected}
          autoComplete="off"
          spellCheck={false}
        />
      </div>

      <footer className="report-actions">
        <button type="button" className="report-cancel swg-cancel" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="report-primary swg-primary" disabled={!matches}>
          {`Delete ${expected}`}
        </button>
      </footer>
    </form>
  )
}

export function DeleteWeekDialog({
  week,
  onCancel,
  onConfirm,
}: {
  week: WeekRef | null
  onCancel: () => void
  onConfirm: () => void
}) {
  const onGlassMove = useGlassPointerGlow()

  return (
    <Dialog.Root open={Boolean(week)} onOpenChange={(next) => { if (!next) onCancel() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="scrim swg-scrim" />
        <Dialog.Content
          className="event-editor project-editor report-sheet site-confirm-sheet site-week-dialog swg-lg"
          data-tone="danger"
          onPointerMove={onGlassMove}
          onOpenAutoFocus={(e) => {
            // Land in the confirmation field, not on the close button, so typing works straight away.
            const input = (e.currentTarget as HTMLElement | null)?.querySelector<HTMLInputElement>('.swg-confirm-input')
            if (input) {
              e.preventDefault()
              input.focus()
            }
          }}
        >
          <span className="swg-aurora-clip" aria-hidden="true">
            <span className="swg-aurora" />
          </span>

          <header className="report-sheet-head">
            <div className="report-sheet-heading">
              <Dialog.Title className="report-sheet-title">
                {week ? `Delete ${weekTitle(week)}?` : 'Delete reporting week?'}
              </Dialog.Title>
              <Dialog.Description className="report-sheet-lede">
                This permanently removes the week&apos;s progress, manpower, key works and next-week plan. This can&apos;t be undone.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" className="report-sheet-close swg-close" aria-label="Close">
                <X size={16} aria-hidden="true" />
              </button>
            </Dialog.Close>
          </header>

          {week && (
            <DeleteWeekForm
              key={week.weekStart}
              week={week}
              onCancel={onCancel}
              onConfirm={onConfirm}
            />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/* ── First-edit guard ───────────────────────────────────────────────────────── */

const CONFIRMED_PREFIX = 'kw-site-week-confirmed:v2:'

function confirmedKey(scope: string, projectId: string) {
  return `${CONFIRMED_PREFIX}${scope}:${projectId}`
}

/** Weeks this user already confirmed on this browser, so only their first update in each week asks. */
function readConfirmedWeeks(scope: string, projectId: string): Set<string> {
  try {
    const raw = localStorage.getItem(confirmedKey(scope, projectId))
    if (!raw) return new Set()
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((value): value is string => typeof value === 'string'))
  } catch {
    return new Set()
  }
}

function writeConfirmedWeeks(key: string, weeks: ReadonlySet<string>) {
  try {
    localStorage.setItem(key, JSON.stringify([...weeks]))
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
 * Wraps `saveWeek` so each user confirms the week the first time they update it, for every week.
 * The confirmation is remembered per user and week in this browser, so later edits to the same week
 * save without asking again while another user still gets their own confirmation.
 * Saves that arrive while the question is open queue behind it and are applied in order on confirm,
 * or dropped (with a `resetNonce` bump so the views reload saved values) on cancel.
 */
export function useFirstEditGuard({
  projectId,
  scope,
  saveWeek,
}: {
  projectId: string
  scope: string
  saveWeek: (weekStart: string, patch: SiteWeekPatch) => Promise<void>
}) {
  const [dialogWeek, setDialogWeek] = useState<string | null>(null)
  const [resetNonce, setResetNonce] = useState(0)
  const dialogWeekRef = useRef<string | null>(null)
  const pendingRef = useRef<PendingSave[]>([])
  const confirmedRef = useRef<Set<string>>(new Set())
  const storageKeyRef = useRef('')
  const saveRef = useRef(saveWeek)

  useEffect(() => {
    saveRef.current = saveWeek
  }, [saveWeek])

  // Load this user's confirmed weeks for this project; anything queued for a previous project or
  // user is dropped so the next account always gets its own confirmation.
  useEffect(() => {
    const key = confirmedKey(scope, projectId)
    storageKeyRef.current = key
    confirmedRef.current = readConfirmedWeeks(scope, projectId)
    const pending = pendingRef.current
    pendingRef.current = []
    dialogWeekRef.current = null
    setDialogWeek(null)
    for (const item of pending) item.resolve()
  }, [projectId, scope])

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
    const key = storageKeyRef.current
    if (key) writeConfirmedWeeks(key, next)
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
