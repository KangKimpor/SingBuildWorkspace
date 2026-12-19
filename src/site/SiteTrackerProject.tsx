import './site.css'
import '@/nbc/overview/overview.css'
import '@/nbc/ui/ui.css'
import '@/nbc/activities/activities.css'
import '@/nbc/update/update.css'
import './siteWeekGuard.css'
import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { FileDown } from '@/components/icons'
import { useWorkspace } from '@/data'
import type { ProjectSummary } from '@/data'
import { projectTile, Tile } from '@/components/WorkspaceUI'
import { addDays, weekLabel } from '@/nbc/submissions'
import { useCurrentWeek } from '@/nbc/useCurrentWeek'
import { usePhone } from '@/shell/usePhone'
import { useWorkspaceUI } from '@/shell/workspace'
import { sortWeeks } from './calc'
import type { SiteWeekPatch } from './types'
import { useSiteTracker } from './store'
import { SiteOverview } from './SiteOverview'
import { SiteProgress } from './SiteProgress'
import { SiteManpower } from './SiteManpower'
import {
  DeleteWeekDialog,
  FirstEditDialog,
  SwitchWeekDialog,
  toWeekRef,
  useFirstEditGuard,
} from './SiteWeekGuard'
import { SiteWeekDial } from './SiteWeekDial'

const SiteExportDialog = lazy(() =>
  import('./SiteExportDialog').then((m) => ({ default: m.SiteExportDialog })),
)
const PhoneProject = lazy(() => import('@/nbc/mobile/PhoneProject'))

type TabEntry = readonly [string, string]

export default function SiteTrackerProject({
  project,
  view,
  tabs,
}: {
  project: ProjectSummary
  view: string
  tabs: readonly TabEntry[]
}) {
  const phone = usePhone()
  const scope = useWorkspace((s) => s.scope)
  const [params, setParams] = useSearchParams()
  const [exportOpen, setExportOpen] = useState(false)
  const [startingWeek, setStartingWeek] = useState(false)
  const [switchTarget, setSwitchTarget] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
  const deferredView = useDeferredValue(view)

  const {
    tracker,
    weeks,
    loading,
    error,
    saveState,
    reload,
    updateInfo,
    saveWeek,
    startWeek,
    removeWeek,
  } = useSiteTracker(project.id)

  const {
    guardedSaveWeek,
    markWeekConfirmed,
    firstEditWeek,
    confirmFirstEdit,
    cancelFirstEdit,
    resetNonce,
  } = useFirstEditGuard({ projectId: project.id, scope, saveWeek })

  const sortedWeeks = useMemo(() => sortWeeks(weeks), [weeks])
  const latestWeek = sortedWeeks.at(-1)
  const weekParam = params.get('week') ?? ''
  const activeWeek = sortedWeeks.find((w) => w.weekStart === weekParam) ?? latestWeek
  const isPastWeek = Boolean(activeWeek && latestWeek && activeWeek.weekStart !== latestWeek.weekStart)

  // The open reporting week, re-checked every minute so the selector rolls over on its own.
  const currentCalWeek = useCurrentWeek()
  const hasNewerCalendarWeek = Boolean(latestWeek && currentCalWeek > latestWeek.weekStart)
  const nextWeekStart = latestWeek
    ? (currentCalWeek > latestWeek.weekStart ? currentCalWeek : addDays(latestWeek.weekStart, 7))
    : currentCalWeek
  const nextWeekNo = (sortedWeeks.reduce((m, w) => Math.max(m, w.weekNo), 0) || 0) + 1
  const isSwitchTargetPast = Boolean(
    switchTarget && latestWeek && switchTarget !== latestWeek.weekStart,
  )
  const isFirstEditPast = Boolean(
    firstEditWeek && latestWeek && firstEditWeek !== latestWeek.weekStart,
  )

  useEffect(() => {
    if (saveState.kind === 'error') {
      useWorkspaceUI.getState().notify(saveState.message)
    }
  }, [saveState])

  function selectWeek(weekStart: string) {
    const next = new URLSearchParams(params)
    if (latestWeek && weekStart === latestWeek.weekStart) next.delete('week')
    else next.set('week', weekStart)
    setParams(next, { replace: true })
  }

  /** Switching weeks always asks first, so nobody edits last week by accident. */
  function requestSelectWeek(weekStart: string) {
    if (!activeWeek || weekStart === activeWeek.weekStart) return
    setSwitchTarget(weekStart)
  }

  function confirmSwitchWeek() {
    const target = switchTarget
    setSwitchTarget(null)
    if (!target) return
    // The week confirmation still happens on the first update in that week (D-174).
    selectWeek(target)
  }

  async function handleStartNextWeek() {
    if (startingWeek) return
    setStartingWeek(true)
    try {
      const created = await startWeek(nextWeekStart, true)
      // A newly started week still asks for the week confirmation on its first update (D-174).
      selectWeek(created.weekStart)
      useWorkspaceUI.getState().notify(`Started ${created.reportNo} (${weekLabel(created.weekStart)})`)
    } catch (err) {
      useWorkspaceUI.getState().notify(err instanceof Error ? err.message : 'Could not start new week')
    } finally {
      setStartingWeek(false)
    }
  }

  // D-173: when a new reporting week opens, start it and select it automatically — nobody should have
  // to click the dashed "Start WK-NN" bead. Once per week per mount; guests cannot write weeks.
  const autoStartedWeekRef = useRef('')
  useEffect(() => {
    if (!tracker || !latestWeek || startingWeek || scope === 'guest') return
    if (currentCalWeek <= latestWeek.weekStart || autoStartedWeekRef.current === currentCalWeek) return
    autoStartedWeekRef.current = currentCalWeek
    void handleStartNextWeek()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- handleStartNextWeek is recreated each render; its inputs are listed below.
  }, [currentCalWeek, latestWeek, scope, startingWeek, tracker])

  async function confirmDeleteWeek() {
    const target = deleteTarget
    if (!target) return
    const ref = toWeekRef(sortedWeeks, target)
    const label = ref?.reportNo || weekLabel(target)
    const wasActive = activeWeek?.weekStart === target || params.get('week') === target
    setDeleteTarget(null)
    try {
      await removeWeek(target)
      if (wasActive && params.has('week')) {
        const next = new URLSearchParams(params)
        next.delete('week')
        setParams(next, { replace: true })
      }
      useWorkspaceUI.getState().notify(`Deleted ${label}`)
    } catch (err) {
      useWorkspaceUI.getState().notify(err instanceof Error ? err.message : 'Could not delete week.')
    }
  }

  const confirmAndSaveWeek = useCallback(
    (weekStart: string, patch: SiteWeekPatch) => {
      markWeekConfirmed(weekStart)
      return saveWeek(weekStart, patch)
    },
    [markWeekConfirmed, saveWeek],
  )

  const weekControls = (
    <div className="site-head-controls">
      {tracker && sortedWeeks.length > 0 && activeWeek && (
        <SiteWeekDial
          tracker={tracker}
          weeks={sortedWeeks}
          activeWeek={activeWeek}
          nextWeekStart={nextWeekStart}
          nextWeekNo={nextWeekNo}
          startingWeek={startingWeek}
          hasNewerCalendarWeek={hasNewerCalendarWeek}
          phone={phone}
          onChoose={requestSelectWeek}
          onStartNextWeek={() => void handleStartNextWeek()}
          onDelete={(weekStart) => setDeleteTarget(weekStart)}
        />
      )}
      {!phone && (
        <button
          type="button"
          className="btn-secondary nbc-page-action"
          disabled={!tracker || !activeWeek}
          onClick={() => setExportOpen(true)}
        >
          <FileDown size={14} aria-hidden="true" />
          Export to workbook
        </button>
      )}
    </div>
  )

  const body = loading && !tracker ? (
    <p className="quiet-empty" role="status">Loading site progress tracker…</p>
  ) : error && !tracker ? (
    <section className="nbc-banner nbc-warning" role="alert">
      <span>{error}</span>
      <button type="button" className="text-link" onClick={() => void reload()}>Try again</button>
    </section>
  ) : !tracker || !activeWeek ? (
    <p className="quiet-empty">Site progress tracker is not initialized yet.</p>
  ) : (
    <>
      {phone && <div className="site-phone-weekbar">{weekControls}</div>}
      {deferredView === 'overview' && (
        <SiteOverview
          key={`${activeWeek.weekStart}:${resetNonce}`}
          projectId={project.id}
          tracker={tracker}
          weeks={sortedWeeks}
          week={activeWeek}
          onSelectWeek={requestSelectWeek}
          onUpdateInfo={updateInfo}
          onSaveWeek={guardedSaveWeek}
        />
      )}
      {(deferredView === 'activities' || deferredView === 'update') && (
        <SiteProgress
          key={`${deferredView}:${activeWeek.weekStart}:${resetNonce}`}
          mode={deferredView === 'update' ? 'update' : 'view'}
          projectId={project.id}
          tracker={tracker}
          weeks={sortedWeeks}
          week={activeWeek}
          onSaveWeek={deferredView === 'update' ? confirmAndSaveWeek : guardedSaveWeek}
        />
      )}
      {deferredView === 'manpower' && (
        <SiteManpower
          key={`${activeWeek.weekStart}:${resetNonce}`}
          weeks={sortedWeeks}
          week={activeWeek}
          onSaveWeek={guardedSaveWeek}
        />
      )}
    </>
  )

  const subtitle = activeWeek
    ? `${activeWeek.reportNo} · ${weekLabel(activeWeek.weekStart)} · ${activeWeek.confirmedAt ? 'Confirmed' : 'Direct editing'}`
    : project.description || 'Site progress tracker'

  return (
    <div className="workspace-surface project-page nbc-project" data-view={view}>
      {phone ? (
        <Suspense fallback={null}>
          <PhoneProject
            project={project}
            weekText={subtitle}
            onExport={tracker && activeWeek ? () => setExportOpen(true) : undefined}
          >
            {body}
          </PhoneProject>
        </Suspense>
      ) : (
        <>
          <header className="nbc-project-header">
            <Tile name={projectTile(project)} />
            <div className="nbc-project-title">
              <h1>{project.name}</h1>
              <p className="small muted">{subtitle}</p>
            </div>
            <div className="nbc-project-actions">{weekControls}</div>
          </header>
          <nav className="view-tabs nbc-tabs" aria-label="Project views">
            {tabs.map(([key, label]) => (
              <Link
                className="view-tab"
                key={key}
                aria-current={key === view ? 'page' : undefined}
                to={`/projects-progress/${project.id}/${key}${weekParam ? `?week=${weekParam}` : ''}`}
              >
                {label}
              </Link>
            ))}
          </nav>
          {body}
        </>
      )}

      {exportOpen && tracker && activeWeek && (
        <Suspense fallback={<span className="sr-only" role="status">Opening export…</span>}>
          <SiteExportDialog
            tracker={tracker}
            weeks={sortedWeeks}
            initialWeekStart={activeWeek.weekStart}
            onClose={() => setExportOpen(false)}
          />
        </Suspense>
      )}

      <SwitchWeekDialog
        current={
          activeWeek
            ? { weekStart: activeWeek.weekStart, reportNo: activeWeek.reportNo }
            : null
        }
        target={toWeekRef(sortedWeeks, switchTarget)}
        currentIsPast={isPastWeek}
        targetIsPast={isSwitchTargetPast}
        onCancel={() => setSwitchTarget(null)}
        onConfirm={confirmSwitchWeek}
      />
      <FirstEditDialog
        week={toWeekRef(sortedWeeks, firstEditWeek)}
        isPast={isFirstEditPast}
        onCancel={cancelFirstEdit}
        onConfirm={confirmFirstEdit}
      />
      <DeleteWeekDialog
        week={toWeekRef(sortedWeeks, deleteTarget)}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDeleteWeek()}
      />
    </div>
  )
}
