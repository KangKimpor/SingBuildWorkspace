import './mobile.css'
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useWindowVirtualizer } from '@tanstack/react-virtual'
import { CheckCircle2, ChevronDown, CircleAlert, CloudUpload, LoaderCircle, NotebookPen } from '@/components/icons'
import { useWorkspace } from '@/data'
import { usePhoneHeaderPatch } from '@/shell/phoneHeader'
import { confirmationTime, percent } from '../format'
import { handlerComplete } from '../handlers'
import { activityRootMap, floorPickerLabel, floorTabName, isRoomProject, roomFloors } from '../rooms'
import { activityById, canUpdate, isEditableWeek, openWeek, submissionId, weekLabel } from '../submissions'
import { projectHandlers } from '../types'
import type { Handler, NbcActivity, NbcSubmission } from '../types'
import { ConfirmSheet } from '../update/ConfirmSheet'
import { deadlineNote, useNow } from '../update/deadline'
import { HandlerGate } from '../update/HandlerGate'
import { ReadOnlyUpdateView, ReadOnlyWeekNotice } from '../update/ReadOnlyUpdate'
import { useUpdateDraft } from '../update/useUpdateDraft'
import { MoreMenu } from '../ui/MoreMenu'
import { updateItems } from './updateList'
import type { UpdateFilter } from './updateList'

const FILTERS: [UpdateFilter, string][] = [['need', 'Needs update'], ['chg', 'Changed'], ['all', 'All']]
const STATUS_TEXT = {
  saving: 'Saving…',
  error: 'Sync failed · kept offline',
  local: 'Saved offline · will sync',
  saved: 'Saved',
} as const
const points = (n: number) => `${n > 0 ? '+' : '−'}${Number((Math.abs(n) * 100).toFixed(2))}`
const STEPS = [{ label: '+5', add: 5 }, { label: '+10', add: 10 }, { label: '100%', to: 100 }] as const

function DeleteUpdate({ onDelete, busy }: { onDelete: () => void; busy: boolean }) {
  const [armed, setArmed] = useState(false)
  if (!armed) return <button type="button" className="danger-text" onClick={() => setArmed(true)}>Delete update</button>
  return (
    <div className="nbc-delete">
      <strong>Delete this update?</strong>
      <p className="small muted">Your activities go back to last week’s values. Newer confirmed updates stay applied.</p>
      <div className="inline">
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => setArmed(false)}>Cancel</button>
        <button type="button" className="btn-accent" disabled={busy} onClick={onDelete}>Delete</button>
      </div>
    </div>
  )
}

interface ScreenProps {
  projectId: string
  week: string
  handler: Handler
  activities: NbcActivity[]
  submission?: NbcSubmission
  deadline: ReturnType<typeof deadlineNote>
  onChangeHandler: () => void
}

function PhoneUpdateScreen({ projectId, week, handler, activities, submission, deadline, onChangeHandler }: ScreenProps) {
  const draft = useUpdateDraft({ projectId, week, handler, activities, submission })
  const { confirmed, busy } = draft
  const StatusIcon = draft.status === 'saving' ? LoaderCircle : draft.status === 'error' ? CircleAlert : draft.status === 'local' ? CloudUpload : CheckCircle2

  const [filter, setFilter] = useState<UpdateFilter>(confirmed ? 'chg' : 'need')
  const [query, setQuery] = useState('')
  const [floorId, setFloorId] = useState('')
  const [focusedId, setFocusedId] = useState('')
  const [sheet, setSheet] = useState(false)
  const [tried, setTried] = useState(false)
  const [remarkOpen, setRemarkOpen] = useState<ReadonlySet<string>>(new Set())
  const [jump, setJump] = useState<{ id: string; kind: 'value' | 'remark' } | null>(null)

  usePhoneHeaderPatch({ title: `${handler} · Update`, search: { value: query, onChange: setQuery, placeholder: 'Search activity' } })

  const deferredQuery = useDeferredValue(query)
  const deferredFloorId = useDeferredValue(floorId)
  const roomMode = useMemo(() => isRoomProject(activities), [activities])
  const floors = useMemo(
    () => roomMode ? roomFloors(activities).filter((f) => f.rows.some((r) => r.task && r.leaves.some((l) => canUpdate(l, handler)))) : [],
    [activities, handler, roomMode],
  )
  const defaultFloor = useMemo(
    () => floors.find((f) => f.rows.some((r) => r.task && r.leaves.some((l) => canUpdate(l, handler) && l.progress < 1))) ?? floors[0],
    [floors, handler],
  )
  const floor = floors.find((f) => f.root.id === deferredFloorId) ?? defaultFloor
  const pressedFloor = floors.find((f) => f.root.id === floorId) ?? defaultFloor

  const byId = useMemo(() => activityById(activities), [activities])
  const rootMap = useMemo(() => activityRootMap(activities), [activities])
  const { shownById, changedIds, invalid: problems } = draft

  const items = useMemo(
    () => updateItems({
      activities,
      handler,
      shownById,
      changed: changedIds,
      problems,
      touched: draft.touched,
      filter,
      query: deferredQuery,
      floorId: roomMode ? floor?.root.id : undefined,
      focusedId,
    }),
    [activities, handler, shownById, changedIds, problems, draft.touched, filter, deferredQuery, roomMode, floor?.root.id, focusedId],
  )

  const counts = useMemo<Record<UpdateFilter, number>>(
    () => ({ need: draft.needCount, chg: draft.changed.length, all: draft.totalCount }),
    [draft.needCount, draft.changed.length, draft.totalCount],
  )
  const activityItems = useMemo(() => items.filter((it): it is Extract<typeof it, { kind: 'activity' }> => it.kind === 'activity'), [items])

  const values = useRef(new Map<string, HTMLInputElement>())
  const remarks = useRef(new Map<string, HTMLInputElement>())
  const beforeFocus = useRef('')
  const listRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const topRef = useRef<HTMLDivElement>(null)
  const chipsRef = useRef<HTMLDivElement>(null)
  const [scrollMargin, setScrollMargin] = useState(0)
  const [topHeight, setTopHeight] = useState(0)

  // The virtualizer needs the list's document offset; it moves whenever the sticky controls change height or the window resizes.
  useEffect(() => {
    const measure = () => {
      const el = listRef.current
      if (el) setScrollMargin(Math.round(el.getBoundingClientRect().top + window.scrollY))
      if (topRef.current) setTopHeight(Math.round(topRef.current.getBoundingClientRect().height))
    }
    measure()
    window.addEventListener('resize', measure)
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    if (topRef.current) watch?.observe(topRef.current)
    return () => { window.removeEventListener('resize', measure); watch?.disconnect() }
  }, [items.length, roomMode, pressedFloor?.root.id])

  // Keep the pressed floor chip in view when the floor changes.
  useEffect(() => {
    const row = chipsRef.current, chip = row?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (row && chip) row.scrollTo?.({ left: chip.offsetLeft - (row.clientWidth - chip.offsetWidth) / 2, behavior: 'smooth' })
  }, [pressedFloor?.root.id])

  // Floors holding an unconfirmed edit get a dot, so changes are findable without opening every floor.
  const changedFloors = useMemo(() => {
    const set = new Set<string>()
    if (roomMode) for (const id of changedIds) { const root = rootMap.get(id); if (root) set.add(root) }
    return set
  }, [roomMode, changedIds, rootMap])

  // oxlint-disable-next-line react/incompatible-library -- React Compiler is not enabled; this virtualizer is not memoized.
  const virtualizer = useWindowVirtualizer({
    count: items.length,
    estimateSize: (i) => (items[i]?.kind === 'heading' ? 36 : 112),
    overscan: 8,
    scrollMargin,
    initialRect: { width: 390, height: 844 },
  })

  function keepAboveBar(el: HTMLElement) {
    requestAnimationFrame(() => {
      const bar = barRef.current
      if (!bar) return
      const br = bar.getBoundingClientRect()
      const er = el.getBoundingClientRect()
      const margin = 12
      if (er.bottom > br.top - margin) {
        window.scrollBy({ top: er.bottom - (br.top - margin), behavior: 'instant' as ScrollBehavior })
      }
    })
  }

  useEffect(() => {
    if (!jump) return
    const index = items.findIndex((it) => it.kind === 'activity' && it.id === jump.id)
    if (index >= 0) virtualizer.scrollToIndex(index, { align: 'center' })
    let frame = 0
    let cancelled = false
    const focus = () => {
      if (cancelled) return
      const el = (jump.kind === 'remark' ? remarks : values).current.get(jump.id)
      if (el) {
        el.focus()
        el.scrollIntoView?.({ block: 'center' })
        keepAboveBar(el)
        setJump(null)
        return
      }
      if (++frame < 120) requestAnimationFrame(focus)
      else setJump(null)
    }
    focus()
    return () => { cancelled = true }
  }, [jump, items, virtualizer])

  function toggleRemark(id: string) {
    const opening = !remarkOpen.has(id)
    setRemarkOpen((old) => {
      const next = new Set(old)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    if (opening) setJump({ id, kind: 'remark' })
  }

  // One-tap quick steps: add to what is typed (or last week's value when the field is empty), capped at 100.
  function bump(id: string, step: (typeof STEPS)[number], currentValue: number) {
    const text = draft.text(id).replace('%', '').trim()
    const typed = text === '' ? NaN : Number(text)
    const base = Number.isFinite(typed) ? typed : currentValue * 100
    const next = 'to' in step ? step.to : Math.min(100, Math.round((base + step.add) * 100) / 100)
    draft.setText(id, String(next))
  }
  function advance(id: string) {
    const i = activityItems.findIndex((it) => it.id === id)
    const next = activityItems[i + 1]?.id
    if (next) setJump({ id: next, kind: 'value' })
    else values.current.get(id)?.blur()
  }

  function focusFirstProblem() {
    const first = draft.rows.find((e) => problems.has(e.activityId))?.activityId
    if (!first) return
    if (roomMode) {
      const rootId = rootMap.get(first)
      if (rootId) setFloorId(rootId)
    }
    setJump({ id: first, kind: 'value' })
  }

  function start() {
    setTried(true)
    if (problems.size) focusFirstProblem()
    else setSheet(true)
  }

  const sheetItems = useMemo(() => {
    if (!sheet || confirmed) return []
    return draft.changed.map((e) => {
      const l = byId.get(e.activityId)
      return {
        id: e.activityId,
        wbs: l?.wbs ?? e.activityId,
        name: l?.room && l.parentId ? `${byId.get(l.parentId)?.name ?? ''} — ${l.name}` : l?.name ?? '',
        previous: e.previous,
        progress: e.progress,
        remark: e.remark,
      }
    })
  }, [sheet, confirmed, draft.changed, byId])

  const emptyText = filter === 'chg'
    ? confirmed ? 'No changes in this update.' : 'No changes yet. Type a new percentage on Needs update or All.'
    : filter === 'need'
      ? 'Nothing needs an update — everything assigned to you is complete.'
      : 'No activities match.'

  return (
    <section className="ph-update" aria-label="Weekly progress update" style={topHeight ? ({ '--ph-top-h': `${topHeight}px` } as React.CSSProperties) : undefined}>
      <div ref={topRef} className="ph-update-top">
        <div className="ph-update-meta">
          <button
            type="button"
            className="ph-handler-btn"
            aria-label={`Change handler, currently ${handler}`}
            onClick={onChangeHandler}
          >
            <span>{handler}</span>
            <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
          {submission?.status !== 'confirmed' && (
            <span className="nbc-deadline" data-tone={deadline.late ? 'calm' : deadline.tone} title={deadline.text}>
              <span className="ph-deadline-text">{deadline.late ? 'Deadline passed' : deadline.text}</span>
            </span>
          )}
        </div>

        <div className="nbc-seg ph-update-seg" role="group" aria-label="Show activities">
          {FILTERS.map(([key, label]) => (
            <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>
              {label} <span className="nbc-count">{counts[key]}</span>
            </button>
          ))}
        </div>

        {roomMode && pressedFloor && floors.length > 1 && (
          <div ref={chipsRef} className="ph-floor-chips" role="group" aria-label={floorPickerLabel(floors)}>
            {floors.map((f) => {
              const hasChanges = changedFloors.has(f.root.id)
              return (
                <button
                  key={f.root.id}
                  type="button"
                  className="nbc-chip"
                  aria-pressed={f.root.id === pressedFloor.root.id}
                  aria-label={hasChanges ? `${f.root.name}, has changes` : f.root.name}
                  data-changed={hasChanges || undefined}
                  onClick={() => setFloorId(f.root.id)}
                >
                  {floorTabName(f.root)}
                  {hasChanges && <span className="ph-floor-dot" aria-hidden="true" />}
                </button>
              )
            })}
          </div>
        )}
      </div>

      {draft.error && !sheet && <p className="form-error" role="alert">{draft.error}</p>}

      {items.length === 0 ? (
        <div className="ph-empty-box">
          <p className="ph-empty">{emptyText}</p>
          {filter !== 'all' && (
            <button type="button" className="btn-secondary" onClick={() => setFilter('all')}>Show all activities</button>
          )}
        </div>
      ) : (
        <div
          ref={listRef}
          className="ph-update-list"
          style={{ height: `${virtualizer.getTotalSize()}px`, position: 'relative' }}
        >
          {virtualizer.getVirtualItems().map((vItem) => {
            const item = items[vItem.index]!
            const style: React.CSSProperties = {
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              transform: `translateY(${vItem.start - virtualizer.options.scrollMargin}px)`,
            }

            if (item.kind === 'heading') {
              return (
                <div
                  key={item.id}
                  data-index={vItem.index}
                  ref={virtualizer.measureElement}
                  style={style}
                  className="ph-update-heading"
                >
                  {item.path}
                </div>
              )
            }

            const a = item.activity
            const e = shownById.get(a.id)
            const previousValue = e?.previous ?? a.progress
            const currentValue = e?.progress ?? a.progress
            const diff = currentValue - previousValue
            const changed = changedIds.has(a.id)
            const invalid = problems.has(a.id)
            const remarkValue = draft.remark(a.id)
            const hasRemark = remarkOpen.has(a.id) || remarkValue.trim().length > 0

            return (
              <div
                key={item.id}
                data-index={vItem.index}
                ref={virtualizer.measureElement}
                style={style}
                className="ph-update-slot"
              >
                <article
                  className="ph-ucard"
                  data-activity-id={a.id}
                  data-changed={changed ? 'true' : undefined}
                  data-problem={invalid ? 'true' : undefined}
                >
                  <div className="ph-ucard-head">
                    <span className="ph-ucard-idx">{a.wbs}</span>
                    <div className="ph-ucard-main">
                      <span className="ph-ucard-name">{item.label}</span>
                      <span className="ph-ucard-sub">Prev {percent(previousValue)}</span>
                    </div>
                    {Math.abs(diff) > 1e-12 && (
                      <span className="ph-ucard-delta" data-dir={diff > 0 ? 'up' : 'down'}>{points(diff)}</span>
                    )}
                  </div>

                  {confirmed ? (
                    <div className="ph-ucard-ctrl">
                      <span className="ph-ucard-locked">{percent(currentValue)}</span>
                    </div>
                  ) : (
                    <div className="ph-ucard-ctrl">
                      <label className="ph-ucard-input-wrap">
                        <input
                          ref={(el) => {
                            if (el) values.current.set(a.id, el)
                            else values.current.delete(a.id)
                          }}
                          className="ph-ucard-input"
                          disabled={busy}
                          aria-label={`This week % for ${a.wbs}`}
                          aria-invalid={invalid || undefined}
                          inputMode="decimal"
                          enterKeyHint="next"
                          autoComplete="off"
                          value={draft.text(a.id)}
                          onFocus={(event) => {
                            const input = event.currentTarget
                            beforeFocus.current = input.value
                            setFocusedId(a.id)
                            // Select on focus so the next keystroke overwrites; mobile browsers need it again after the tap settles.
                            input.select()
                            requestAnimationFrame(() => { if (document.activeElement === input) input.select() })
                            keepAboveBar(input)
                          }}
                          onBlur={() => setFocusedId((old) => (old === a.id ? '' : old))}
                          onChange={(event) => draft.setText(a.id, event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Escape') draft.setText(a.id, beforeFocus.current)
                            if (event.key === 'Enter') advance(a.id)
                          }}
                        />
                        <span className="ph-ucard-unit" aria-hidden="true">%</span>
                      </label>
                      {STEPS.map((step) => (
                        <button
                          key={step.label}
                          type="button"
                          className="ph-step"
                          disabled={busy || currentValue >= 1 - 1e-9}
                          aria-label={'to' in step ? `Set ${a.wbs} to 100%` : `Add ${step.add} points to ${a.wbs}`}
                          onClick={() => bump(a.id, step, currentValue)}
                        >
                          {step.label}
                        </button>
                      ))}
                      {!hasRemark && (
                        <button
                          type="button"
                          className="ph-remark-icon"
                          aria-expanded={false}
                          aria-label={`Add remark for ${a.wbs}`}
                          onClick={() => toggleRemark(a.id)}
                        >
                          <NotebookPen size={18} strokeWidth={1.75} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  )}

                  {!confirmed && tried && invalid && (
                    <p className="ph-ucard-error" role="status">Enter 0 to 100</p>
                  )}

                  {confirmed ? (
                    remarkValue.trim() && <p className="ph-ucard-remark-text">{remarkValue}</p>
                  ) : hasRemark && (
                    <div className="ph-ucard-remark-row">
                      {!remarkOpen.has(a.id) ? (
                        <button
                          type="button"
                          className="ph-remark-btn"
                          data-filled={remarkValue.trim() ? true : undefined}
                          aria-expanded={false}
                          aria-label={`Edit remark for ${a.wbs}`}
                          onClick={() => toggleRemark(a.id)}
                        >
                          <NotebookPen size={16} strokeWidth={1.75} aria-hidden="true" />
                          <span>{remarkValue}</span>
                        </button>
                      ) : (
                        <>
                          <input
                            ref={(el) => {
                              if (el) remarks.current.set(a.id, el)
                              else remarks.current.delete(a.id)
                            }}
                            className="ph-remark-input"
                            disabled={busy}
                            aria-label={`Remark for ${a.wbs}`}
                            placeholder="Add remark…"
                            maxLength={4000}
                            enterKeyHint="done"
                            value={remarkValue}
                            onFocus={(event) => keepAboveBar(event.currentTarget)}
                            onChange={(event) => draft.setRemark(a.id, event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === 'Escape' || event.key === 'Enter') toggleRemark(a.id)
                            }}
                          />
                          <button
                            type="button"
                            className="ph-remark-done"
                            aria-label={`Done with remark for ${a.wbs}`}
                            onClick={() => toggleRemark(a.id)}
                          >
                            Done
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </article>
              </div>
            )
          })}
        </div>
      )}

      {confirmed && submission?.note && <p className="nbc-note small">{submission.note}</p>}

      <div ref={barRef} className="ph-update-bar" role="group" aria-label="Update actions">
        {confirmed ? (
          <>
            <span role="status" className="nbc-status" data-status="saved">
              <CheckCircle2 size={18} strokeWidth={1.75} aria-hidden="true" />
              <span>Confirmed {confirmationTime(submission!.confirmedAt!)} · {draft.changed.length} changed</span>
            </span>
            <div className="ph-update-bar-actions">
              <MoreMenu label="Update actions">
                <DeleteUpdate busy={busy} onDelete={() => void draft.remove()} />
              </MoreMenu>
              <button type="button" className="btn-accent" disabled={busy} onClick={() => void draft.edit()}>
                Edit
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="ph-update-bar-info">
              <span role="status" className="nbc-status" data-status={draft.status}>
                <StatusIcon size={16} strokeWidth={1.75} aria-hidden="true" />
                <span>{STATUS_TEXT[draft.status]}</span>
              </span>
              <span className="ph-update-metrics">
                {draft.changed.length} changed · {draft.contribution > 0 ? '+' : ''}{(draft.contribution * 100).toFixed(2)}% overall
              </span>
              {tried && problems.size > 0 && (
                <button type="button" className="ph-jump-btn" onClick={focusFirstProblem}>
                  {problems.size} to fix · Jump
                </button>
              )}
            </div>
            <button type="button" className="btn-accent ph-confirm-btn" disabled={busy} aria-haspopup="dialog" onClick={start}>
              {draft.changed.length ? 'Confirm update' : 'Confirm, no changes'}
            </button>
          </>
        )}
      </div>

      {sheet && !confirmed && (
        <ConfirmSheet
          handler={handler}
          weekText={weekLabel(week)}
          items={sheetItems}
          lowered={draft.lowered.length}
          contribution={draft.contribution}
          note={draft.note}
          onNote={draft.setNote}
          error={draft.error}
          busy={busy}
          onCancel={() => setSheet(false)}
          onConfirm={() => void draft.confirm()}
          scrim
        />
      )}
    </section>
  )
}

export default function PhoneUpdate({ projectId, activities, submissions, week: weekProp }: { projectId: string; activities: NbcActivity[]; submissions: NbcSubmission[]; /** Reporting week selected in the Week Dial. Defaults to openWeek(). */ week?: string }) {
  const scope = useWorkspace((s) => s.scope)
  const now = useNow()
  const [params, setParams] = useSearchParams()
  const validHandlers = useMemo(() => projectHandlers(projectId), [projectId])
  const handler = validHandlers.find((h) => h === params.get('handler')) ?? null

  function choose(value: Handler | null) {
    const next = new URLSearchParams(params)
    if (value) next.set('handler', value)
    else next.delete('handler')
    setParams(next, { replace: true })
  }

  const week = weekProp ?? openWeek(new Date(now))
  const editable = isEditableWeek(week, new Date(now))

  if (!handler) {
    return (
      <section className="ph-update-gate" aria-label="Choose your handler">
        {!editable && <ReadOnlyWeekNotice week={week} />}
        <HandlerGate projectId={projectId} week={week} activities={activities} submissions={submissions} onChoose={choose} />
      </section>
    )
  }

  const selected = submissions.find((s) => s.id === submissionId(projectId, week, handler))

  if (!editable) {
    return (
      <ReadOnlyUpdateView
        week={week}
        handler={handler}
        activities={activities}
        submission={selected}
        onChangeHandler={() => choose(null)}
      />
    )
  }

  if (handlerComplete(activities, handler)) {
    return (
      <section className="ph-update-gate" aria-label="Update complete">
        <div className="nbc-gate" data-complete="true">
          <h2>{handler} is complete</h2>
          <p className="muted">
            Every activity assigned to {handler} is at 100%, so this update is locked. If more work is needed, an activity must first be reassigned or corrected.
          </p>
          <button type="button" className="btn-secondary nbc-gate-go" onClick={() => choose(null)}>
            Choose another handler
          </button>
        </div>
      </section>
    )
  }

  const deadline = deadlineNote(week, now)

  return (
    <PhoneUpdateScreen
      key={`${scope}:${week}:${handler}:${selected?.status === 'confirmed' ? 'confirmed' : 'editing'}:${activities[0]?.baselineResetAt ?? ''}`}
      projectId={projectId}
      week={week}
      handler={handler}
      activities={activities}
      submission={selected}
      deadline={deadline}
      onChangeHandler={() => choose(null)}
    />
  )
}
