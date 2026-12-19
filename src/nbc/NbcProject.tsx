import './nbc.css'
import '@/styles/apple-controls.css'
import '@/site/siteWeekGuard.css'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { FileDown, X } from '@/components/icons'
import type { ProjectSummary } from '@/data'
import { useWorkspace } from '@/data'
import { projectTile, Tile } from '@/components/WorkspaceUI'
import { supabase } from '@/lib/supabase'
import { receiveChangeNotice, receiveDeleteNotice, refreshCollections, useAccount } from '@/data/sync'
import type { ChangeNotice } from '@/data/sync'
import { calculate } from './progress'
import { percent } from './format'
import { issuesEnabled } from './features'
import Overview from './overview/Overview'
import Activities from './activities/Activities'
import UpdateProgress from './update/UpdateProgress'
import { isEditableWeek, openWeek, weekLabel } from './submissions'
import { buildNbcWeeks, reconstructAsOfWeek, resolveSelectedWeek } from './weeks'
import { projectHandlers } from './types'
import type { NbcActivity, NbcSubmission, NbcWeekSummary } from './types'
import { aliases } from './views'
import { usePhone } from '@/shell/usePhone'
import { materialPackage } from '@/mat/types'
import type { Pkg } from '@/mat/types'
import { MatLoading } from '@/mat/MatLoading'
import { hasProgress, isSiteTracker } from './companyProject'
import { WeekDial } from '@/site/SiteWeekDial'
import type { WeekDialItem } from '@/site/SiteWeekDial'
import { SwitchWeekDialog } from '@/site/SiteWeekGuard'

const EMPTY_ACTIVITIES: NbcActivity[] = [], EMPTY_SUBMISSIONS: NbcSubmission[] = [], EMPTY_SUMMARIES: NbcWeekSummary[] = []
const views = [['overview', 'Overview'], ['activities', 'Project Progress'], ['update', 'Update Progress']] as const
const siteTrackerViews = [['overview', 'Overview'], ['activities', 'Project Progress'], ['update', 'Update Progress'], ['manpower', 'Manpower']] as const
const ExportWorkbook = lazy(() => import('./export/ExportWorkbook'))
const PhoneProject = lazy(() => import('./mobile/PhoneProject'))
const PhoneProgress = lazy(() => import('./mobile/PhoneProgress'))
const PhoneUpdate = lazy(() => import('./mobile/PhoneUpdate'))
const MaterialTracker = lazy(() => import('@/mat/MaterialTracker'))
const SiteTrackerProject = lazy(() => import('@/site/SiteTrackerProject'))

type TabEntry = readonly [string, string]

/** Tick once per minute, but only trigger a re-render when the active reporting week actually rolls over. */
function useCurrentWeek() {
  const [current, setCurrent] = useState(() => openWeek(new Date()))
  useEffect(() => {
    const timer = setInterval(() => {
      const next = openWeek(new Date())
      setCurrent((old) => (old === next ? old : next))
    }, 60_000)
    return () => clearInterval(timer)
  }, [])
  return current
}

function ProjectHeading({ project, current, tabs, view, materials, canExport, onExport, actionsRef, subtitle, weekControl, weekParam }: {
  project: ProjectSummary
  current: string
  tabs: readonly TabEntry[]
  view: string
  materials: boolean
  canExport: boolean
  onExport?: () => void
  actionsRef?: (el: HTMLDivElement | null) => void
  subtitle?: string
  weekControl?: React.ReactNode
  weekParam?: string
}) {
  return <>
    <header className="nbc-project-header">
      <Tile name={projectTile(project)}/>
      <div className="nbc-project-title"><h1>{project.name}</h1><p className="small muted">{subtitle ?? (hasProgress(project) ? `${weekLabel(current)} · This week · Due Friday 11:59 PM` : project.description || 'Material list')}</p></div>
      {!materials && <div className="nbc-project-actions nbc-head-controls">{weekControl}<button type="button" className="btn-secondary nbc-page-action" disabled={!canExport} onClick={onExport}><FileDown size={14} aria-hidden="true"/>Export to workbook</button></div>}
      {materials && actionsRef && <div className="nbc-project-actions" ref={actionsRef}/>}
    </header>
    <nav className="view-tabs nbc-tabs" aria-label="Project views">{tabs.map(([key, label]) => {
      const keepWeek = weekParam && key !== 'materials' ? `?week=${encodeURIComponent(weekParam)}` : ''
      return <Link className="view-tab" key={key} aria-current={key === view || key === 'activities' && view === 'issues' ? 'page' : undefined} to={`/projects-progress/${project.id}/${key}${keepWeek}`}>{label}</Link>
    })}</nav>
  </>
}

/** Material List view: zero BOQ store subscriptions, zero calculate()/baseline work, zero NBC Realtime channel. */
function NbcMaterialsContent({ project, view, current, tabs, phone, pkg }: {
  project: ProjectSummary
  view: string
  current: string
  tabs: readonly TabEntry[]
  phone: boolean
  pkg: Pkg
}) {
  const [actionsSlot, setActionsSlot] = useState<HTMLDivElement | null>(null)
  const body = <Suspense fallback={<MatLoading compact={phone}/>}>
    <MaterialTracker pkg={pkg} actionsSlot={phone ? undefined : actionsSlot}/>
  </Suspense>
  // The material list shares the project frame (header, project tabs, padding) with the other views; its own
  // page-level actions portal into the header slot so the tab bar and page frame never move between tabs.
  if (!phone) return <div className="workspace-surface project-page nbc-project" data-view={view}>
    <ProjectHeading project={project} current={current} tabs={tabs} view={view} materials canExport={false} actionsRef={setActionsSlot}/>
    {body}
  </div>
  return <div className="workspace-surface project-page nbc-project" data-view={view}>
    <Suspense fallback={null}><PhoneProject project={project} weekText={hasProgress(project) ? `${weekLabel(current)} · Due Fri 11:59 PM` : (project.description || 'Material list')}>{body}</PhoneProject></Suspense>
  </div>
}

/** NBC BOQ workspace views (Overview, Project Progress, Update Progress, Issues). */
function NbcWorkspaceContent({ project, view, current, tabs, phone }: {
  project: ProjectSummary
  view: string
  current: string
  tabs: readonly TabEntry[]
  phone: boolean
}) {
  const scope = useWorkspace((s) => s.scope)
  const syncSaved = useWorkspace((s) => s.sync.kind === 'saved')
  const [params, setParams] = useSearchParams()
  const [dismissed, setDismissed] = useState(false), [reloading, setReloading] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [switchTarget, setSwitchTarget] = useState<string | null>(null)
  const healedProject = useRef<string>('')

  const allActivities = useWorkspace((s) => s.nbc_activities ?? EMPTY_ACTIVITIES)
  const allSubmissions = useWorkspace((s) => s.nbc_submissions ?? EMPTY_SUBMISSIONS)
  const allSummaries = useWorkspace((s) => s.nbc_summaries ?? EMPTY_SUMMARIES)
  const activities = useMemo(() => allActivities.filter((a) => a.projectId === project.id), [allActivities, project.id])
  const submissions = useMemo(() => allSubmissions.filter((s) => s.projectId === project.id), [allSubmissions, project.id])
  const summaries = useMemo(() => allSummaries.filter((s) => s.projectId === project.id), [allSummaries, project.id])

  const calculation = useMemo(() => { try { return calculate(activities) } catch { return null } }, [activities])
  const weeks = useMemo(
    () => buildNbcWeeks(summaries, submissions, current, calculation?.overall ?? null),
    [summaries, submissions, current, calculation?.overall],
  )
  const selectedWeek = useMemo(
    () => resolveSelectedWeek(params.get('week'), weeks, current),
    [params, weeks, current],
  )
  const isPastWeek = selectedWeek.weekStart !== current
  const selectedEditable = isEditableWeek(selectedWeek.weekStart)
  const weekParam = isPastWeek ? selectedWeek.weekStart : undefined

  const asOf = useMemo(
    () => reconstructAsOfWeek(activities, submissions, selectedWeek.weekStart),
    [activities, submissions, selectedWeek.weekStart],
  )
  // End-of-selected-week calculation; reuses live calculation whenever no later weeks moved anything.
  const endCalc = useMemo(() => {
    if (!asOf.endDiffers) return calculation ?? undefined
    try { return calculate(asOf.activitiesAsOf) } catch { return undefined }
  }, [asOf.endDiffers, asOf.activitiesAsOf, calculation])
  // Only Project Progress shows start-of-week values; reuse endCalc when no confirmed update moved anything that week.
  const usesBefore = view === 'activities' || view === 'issues'
  const before = useMemo(() => {
    if (!usesBefore) return undefined
    if (!asOf.beforeDiffers) return endCalc
    try { return calculate(asOf.activitiesAsOf, asOf.startValues) } catch { return undefined }
  }, [usesBefore, asOf.beforeDiffers, asOf.activitiesAsOf, asOf.startValues, endCalc])
  const rollups = useMemo(() => ({ live: endCalc, before }), [endCalc, before])
  const phoneRollups = useMemo(() => (endCalc ? { live: endCalc, before } : null), [endCalc, before])

  const totalHandlers = projectHandlers(project.id).length
  const dialWeeks = useMemo<WeekDialItem[]>(
    () => weeks.map((w) => {
      const diff = w.actual - w.previous
      const changeText = Math.abs(diff) < 1e-10 ? '0.00 pts' : `${diff > 0 ? '+' : '−'}${(Math.abs(diff) * 100).toFixed(2)} pts`
      return {
        weekStart: w.weekStart,
        reportNo: w.reportNo,
        actual: w.actual,
        stats: [
          { label: 'Actual', value: percent(w.actual) },
          { label: 'Change', value: changeText },
          { label: 'Updated', value: `${w.confirmedCount} of ${totalHandlers}` },
        ],
      }
    }),
    [weeks, totalHandlers],
  )

  const selectWeek = useCallback((weekStart: string) => {
    const next = new URLSearchParams(params)
    if (weekStart === current) next.delete('week')
    else next.set('week', weekStart)
    setParams(next, { replace: true })
  }, [params, current, setParams])

  const requestSelectWeek = useCallback((weekStart: string) => {
    if (weekStart === selectedWeek.weekStart) return
    if (view === 'update') setSwitchTarget(weekStart)
    else selectWeek(weekStart)
  }, [selectedWeek.weekStart, view, selectWeek])

  const confirmSwitchWeek = useCallback(() => {
    const target = switchTarget
    setSwitchTarget(null)
    if (target) selectWeek(target)
  }, [switchTarget, selectWeek])

  const switchTargetWeek = switchTarget ? weeks.find((w) => w.weekStart === switchTarget) ?? null : null

  // A private topic is authorised by the JWT Realtime holds, so wait until sync has handed it over.
  // Pause the channel after 60 s when the tab is hidden to conserve Supabase Realtime connections,
  // and resume with one coalesced project-scoped refresh when visible again.
  const realtimeScope = useAccount((s) => s.realtimeScope)
  useEffect(() => {
    if (!supabase || scope === 'guest' || realtimeScope !== scope) return
    const client = supabase
    const collectionOf = (notice: ChangeNotice | undefined) => {
      const collection = notice?.collection
      return collection === 'nbc_activities' || collection === 'nbc_submissions' || collection === 'nbc_summaries' || collection === 'projects' ? collection : undefined
    }
    let channel: ReturnType<typeof client.channel> | null = null
    let hideTimer: ReturnType<typeof setTimeout> | null = null
    let paused = false
    let disposed = false
    let wasSubscribed = false
    let missed = false

    const attach = (catchUp: boolean) => {
      if (disposed || channel) return
      // Private company topic: the server broadcasts {collection, rows:[{id, updated_at}]} per write
      // statement and the client fetches only rows it does not already hold (D-37).
      const next = client.channel(`kw-nbc:${project.id}`, { config: { private: true } })
      channel = next
      next.on('broadcast', { event: 'UPSERT' }, (message) => {
        const notice = (message as { payload?: ChangeNotice }).payload, collection = collectionOf(notice)
        if (collection) receiveChangeNotice(collection, notice!, project.id)
      })
      next.on('broadcast', { event: 'DELETE' }, (message) => {
        const notice = (message as { payload?: ChangeNotice }).payload, collection = collectionOf(notice)
        if (collection) receiveDeleteNotice(collection, notice!)
      })
      next.subscribe((status) => {
        if (disposed || channel !== next) return
        if (status === 'SUBSCRIBED') {
          // Broadcasts sent while disconnected or paused while hidden are not replayed; one delta pull catches up.
          if (wasSubscribed || missed || catchUp) {
            void refreshCollections(['nbc_activities', 'nbc_submissions', 'nbc_summaries'], { projectId: project.id })
            catchUp = false
          }
          wasSubscribed = true; missed = false
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          missed = true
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
      document.removeEventListener('visibilitychange', onVisibility)
      detach()
    }
  }, [scope, realtimeScope, project.id])

  // A partial or stale local snapshot can make calculate() throw even though cloud data is intact.
  // Run one manifest reconcile for this project automatically, and keep a manual reload action on the banner.
  useEffect(() => {
    const key = `${scope}:${project.id}`
    if (calculation) {
      if (healedProject.current === key) healedProject.current = ''
      return
    }
    if (scope === 'guest' || !activities.length || !syncSaved || healedProject.current === key) return
    healedProject.current = key
    void refreshCollections(['nbc_activities'], { full: true, projectId: project.id })
  }, [scope, project.id, activities.length, calculation, syncSaved])

  async function reloadActivities() {
    setReloading(true)
    try { await refreshCollections(['nbc_activities'], { full: true, projectId: project.id }) }
    finally { setReloading(false) }
  }

  const activityView = view === 'issues' ? view : 'activities'
  const canExport = !!activities.length && !!calculation
  const openExport = useCallback(() => setExportOpen(true), [])
  const onUpdate = view === 'update'
  const subtitle = `${selectedWeek.reportNo} · ${weekLabel(selectedWeek.weekStart)} · ${!selectedEditable ? 'Read-only past week' : isPastWeek ? 'Last week' : 'Due Friday 11:59 PM'}`
  const weekDial = activities.length > 0 ? (
    <WeekDial
      weeks={dialWeeks}
      activeWeekStart={selectedWeek.weekStart}
      activeActual={selectedWeek.actual}
      phone={phone}
      onChoose={requestSelectWeek}
      srPrefix={onUpdate && selectedEditable ? 'Editing week' : 'Viewing week'}
      description={onUpdate ? 'Current and previous reporting weeks can be edited. Older weeks are read-only.' : 'Switch weeks to inspect progress as of the end of that week.'}
      activeTag={onUpdate && selectedEditable ? 'Editing' : 'Viewing'}
      activeButtonLabel={onUpdate && selectedEditable ? 'Editing this week' : 'Viewing this week'}
      chooseVerb={onUpdate ? 'Switch to' : 'View'}
      pastFlag={selectedEditable ? 'Past week' : 'Read-only'}
    />
  ) : null

  const body = !activities.length
    ? <section><h2>BOQ data has not been initialized.</h2><p>Complete the private project setup.</p></section>
    : <>
      {phone && weekDial && <div className="nbc-phone-weekbar"><div className="nbc-head-controls">{weekDial}</div></div>}
      {!calculation && !dismissed && <div className="nbc-banner nbc-warning" role="status"><span>Calculation needs attention. Progress editing is paused.</span>{scope !== 'guest' && <button className="text-link" disabled={reloading} onClick={() => void reloadActivities()}>{reloading ? 'Reloading…' : 'Reload from cloud'}</button>}<button className="ibtn" aria-label="Dismiss calculation warning" onClick={() => setDismissed(true)}><X size={16}/></button></div>}
      {view === 'overview' && <Overview project={project} activities={asOf.activitiesAsOf} submissions={submissions} summaries={summaries} baseline={asOf.startValues} overall={selectedWeek.actual} selectedWeek={selectedWeek.weekStart}/>}
      {view === 'update' && calculation && (
        phone
          ? <Suspense fallback={null}><PhoneUpdate projectId={project.id} activities={activities} submissions={submissions} week={selectedWeek.weekStart}/></Suspense>
          : <UpdateProgress projectId={project.id} activities={activities} submissions={submissions} week={selectedWeek.weekStart}/>
      )}
      {(view === 'activities' || view === 'issues') && (endCalc || activityView !== 'activities') && (
        phone && activityView === 'activities' && phoneRollups
          ? <Suspense fallback={null}><PhoneProgress projectId={project.id} activities={asOf.activitiesAsOf} rollups={phoneRollups}/></Suspense>
          : <Activities projectId={project.id} activities={asOf.activitiesAsOf} baseline={asOf.startValues} view={activityView} rollups={rollups}/>
      )}
    </>

  return <div className="workspace-surface project-page nbc-project" data-view={view}>
    {phone
      // Phones: the top bar names the project and holds Export; the tab bar switches views.
      ? <Suspense fallback={null}><PhoneProject project={project} weekText="" onExport={canExport ? openExport : undefined}>{body}</PhoneProject></Suspense>
      : <>
        <ProjectHeading project={project} current={current} tabs={tabs} view={view} materials={false} canExport={canExport} onExport={openExport} subtitle={subtitle} weekControl={weekDial} weekParam={weekParam}/>
        {body}
      </>}
    {exportOpen && <Suspense fallback={<span className="sr-only" role="status">Opening export…</span>}><ExportWorkbook projectId={project.id} activities={activities} submissions={submissions} onClose={() => setExportOpen(false)}/></Suspense>}
    <SwitchWeekDialog
      current={{ weekStart: selectedWeek.weekStart, reportNo: selectedWeek.reportNo }}
      target={switchTargetWeek ? { weekStart: switchTargetWeek.weekStart, reportNo: switchTargetWeek.reportNo } : null}
      currentIsPast={isPastWeek}
      targetIsPast={switchTargetWeek ? switchTargetWeek.weekStart !== current : false}
      onCancel={() => setSwitchTarget(null)}
      onConfirm={confirmSwitchWeek}
    />
  </div>
}

export default function NbcProject({ project, view }: { project: ProjectSummary; view: string }) {
  const phone = usePhone()
  const current = useCurrentWeek()
  // Page-wide NBC styling keys off html[data-nbc]. A document-level :has(.nbc-project) selector made the
  // browser re-check the whole page on DOM changes; layout effects keep it in place before the first paint.
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.nbc = ''
    return () => { delete root.dataset.nbc }
  }, [])

  if (aliases[view]) return <Navigate to={`/projects-progress/${project.id}/${aliases[view]}${location.search}`} replace/>
  if (!issuesEnabled && view === 'issues') return <Navigate to={`/projects-progress/${project.id}/activities${location.search}`} replace/>
  const pkg = materialPackage(project)
  const siteTracker = isSiteTracker(project)
  const progress = hasProgress(project)
  const materialTab: readonly TabEntry[] = pkg ? [['materials', 'Material List']] : []
  // A project added in the app has no BOQ yet: only its Material List (D-141).
  const baseViews: readonly TabEntry[] = siteTracker ? siteTrackerViews : views
  const tabs: readonly TabEntry[] = progress ? [...baseViews, ...materialTab] : materialTab
  const materials = view === 'materials' ? pkg : null
  if (!progress && !materials) {
    return pkg
      ? <Navigate to={`/projects-progress/${project.id}/materials${location.search}`} replace/>
      : <div className="workspace-surface project-page nbc-project"><ProjectHeading project={project} current={current} tabs={tabs} view={view} materials canExport={false}/><p className="quiet-empty">This project has no views yet.</p></div>
  }
  if (!tabs.some(([key]) => key === view) && (siteTracker || view !== 'issues')) return <Navigate to={`/projects-progress/${project.id}/overview`} replace/>

  if (materials) {
    return <NbcMaterialsContent project={project} view={view} current={current} tabs={tabs} phone={phone} pkg={materials}/>
  }
  if (siteTracker) {
    return <Suspense fallback={<p className="quiet-empty">Loading site progress tracker…</p>}><SiteTrackerProject project={project} view={view} tabs={tabs}/></Suspense>
  }
  return <NbcWorkspaceContent project={project} view={view} current={current} tabs={tabs} phone={phone}/>
}
