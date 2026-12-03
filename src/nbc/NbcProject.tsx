import './nbc.css'
import '@/styles/apple-controls.css'
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { Download, X } from '@/components/icons'
import type { ProjectSummary } from '@/data'
import { useWorkspace } from '@/data'
import { BRAND_ICON, Tile } from '@/components/WorkspaceUI'
import { supabase } from '@/lib/supabase'
import { receiveChangeNotice, receiveDeleteNotice, refreshCollections, useAccount } from '@/data/sync'
import type { ChangeNotice } from '@/data/sync'
import { calculate } from './progress'
import { issuesEnabled } from './features'
import Overview from './overview/Overview'
import Activities from './activities/Activities'
import UpdateProgress from './update/UpdateProgress'
import { appliedEntries, weekLabel, weekStart } from './submissions'
import type { NbcActivity, NbcSubmission, NbcWeekSummary } from './types'
import { aliases } from './views'
import { usePhone } from '@/shell/usePhone'
import { PhoneProject } from './mobile/PhoneProject'
import { projectPackage } from '@/mat/types'

const EMPTY_ACTIVITIES: NbcActivity[] = [], EMPTY_SUBMISSIONS: NbcSubmission[] = [], EMPTY_SUMMARIES: NbcWeekSummary[] = []
const views = [['overview', 'Overview'], ['activities', 'Project Progress'], ['update', 'Update Progress']] as const
const ExportWorkbook = lazy(() => import('./export/ExportWorkbook'))
const PhoneProgress = lazy(() => import('./mobile/PhoneProgress'))
const PhoneUpdate = lazy(() => import('./mobile/PhoneUpdate'))
const MaterialTracker = lazy(() => import('@/mat/MaterialTracker'))

export default function NbcProject({ project, view }: { project: ProjectSummary; view: string }) {
  const scope = useWorkspace((s) => s.scope), sync = useWorkspace((s) => s.sync)
  const [now, setNow] = useState(Date.now), [dismissed, setDismissed] = useState(false), [reloading, setReloading] = useState(false)
  const [exportOpen, setExportOpen] = useState(false), phone = usePhone()
  const healedProject = useRef<string>('')
  // Page-wide NBC styling keys off html[data-nbc]. A document-level :has(.nbc-project) selector made the
  // browser re-check the whole page on DOM changes; layout effects keep it in place before the first paint.
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.nbc = ''
    return () => { delete root.dataset.nbc }
  }, [])
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 60000); return () => clearInterval(timer) }, [])
  const allActivities = useWorkspace((s) => s.nbc_activities ?? EMPTY_ACTIVITIES), allSubmissions = useWorkspace((s) => s.nbc_submissions ?? EMPTY_SUBMISSIONS), allSummaries = useWorkspace((s) => s.nbc_summaries ?? EMPTY_SUMMARIES)
  const activities = useMemo(() => allActivities.filter((a) => a.projectId === project.id), [allActivities, project.id])
  const submissions = useMemo(() => allSubmissions.filter((s) => s.projectId === project.id), [allSubmissions, project.id])
  const summaries = useMemo(() => allSummaries.filter((s) => s.projectId === project.id), [allSummaries, project.id])
  const current = weekStart(new Date(now).toLocaleDateString('en-CA', { timeZone: 'Asia/Phnom_Penh' }))
  const calculation = useMemo(() => { try { return calculate(activities) } catch { return null } }, [activities])
  const baseline = useMemo(() => {
    const values = new Map(activities.map((a) => [a.id, a.progress]))
    for (const s of [...submissions].filter((s) => s.weekStart === current).sort((a, b) => (b.confirmedAt ?? '').localeCompare(a.confirmedAt ?? ''))) for (const e of appliedEntries(s)) values.set(e.activityId, e.previous)
    return values
  }, [activities, submissions, current])
  // Only Project Progress shows start-of-week values; other views skip this full roll-up (autosaves change `baseline`).
  const usesBefore = view === 'activities' || view === 'issues'
  const before = useMemo(() => { if (!usesBefore) return undefined; try { return calculate(activities, baseline) } catch { return undefined } }, [usesBefore, activities, baseline])
  // A private topic is authorised by the JWT Realtime holds, so wait until sync has handed it over.
  const realtimeScope = useAccount((s) => s.realtimeScope)
  useEffect(() => {
    if (!supabase || scope === 'guest' || realtimeScope !== scope) return
    // Private company topic: the server broadcasts {collection, rows:[{id, updated_at}]} per write
    // statement and the client fetches only rows it does not already hold (D-37).
    const client = supabase, channel = client.channel(`kw-nbc:${project.id}`, { config: { private: true } })
    const collectionOf = (notice: ChangeNotice | undefined) => {
      const collection = notice?.collection
      return collection === 'nbc_activities' || collection === 'nbc_submissions' || collection === 'nbc_summaries' || collection === 'projects' ? collection : undefined
    }
    channel.on('broadcast', { event: 'UPSERT' }, (message) => {
      const notice = (message as { payload?: ChangeNotice }).payload, collection = collectionOf(notice)
      if (collection) receiveChangeNotice(collection, notice!, project.id)
    })
    channel.on('broadcast', { event: 'DELETE' }, (message) => {
      const notice = (message as { payload?: ChangeNotice }).payload, collection = collectionOf(notice)
      if (collection) receiveDeleteNotice(collection, notice!)
    })
    let wasSubscribed = false, missed = false
    channel.subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        // Broadcasts sent while disconnected (or before a failed first join) are not replayed; a delta pull catches up.
        if (wasSubscribed || missed) void refreshCollections(['nbc_activities', 'nbc_submissions', 'nbc_summaries'], { projectId: project.id })
        wasSubscribed = true; missed = false
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') missed = true
    })
    return () => { void client.removeChannel(channel) }
  }, [scope, realtimeScope, project.id])

  // A partial or stale local snapshot can make calculate() throw even though cloud data is intact.
  // Run one manifest reconcile for this project automatically, and keep a manual reload action on the banner.
  useEffect(() => {
    const key = `${scope}:${project.id}`
    if (calculation) {
      if (healedProject.current === key) healedProject.current = ''
      return
    }
    if (scope === 'guest' || !activities.length || sync.kind !== 'saved' || healedProject.current === key) return
    healedProject.current = key
    void refreshCollections(['nbc_activities'], { full: true, projectId: project.id })
  }, [scope, project.id, activities.length, calculation, sync.kind])
  async function reloadActivities() {
    setReloading(true)
    try { await refreshCollections(['nbc_activities'], { full: true, projectId: project.id }) }
    finally { setReloading(false) }
  }

  if (aliases[view]) return <Navigate to={`/projects-progress/${project.id}/${aliases[view]}${location.search}`} replace/>
  if (!issuesEnabled && view === 'issues') return <Navigate to={`/projects-progress/${project.id}/activities${location.search}`} replace/>
  const pkg = projectPackage(project.id)
  const tabs = pkg ? [...views, ['materials', 'Material List'] as const] : views
  const materials = view === 'materials' ? pkg : null
  if (!tabs.some(([key]) => key === view) && view !== 'issues') return <Navigate to={`/projects-progress/${project.id}/overview`} replace/>
  const activityView = view === 'issues' ? view : 'activities'
  const canExport = !!activities.length && !!calculation
  const body = materials
    ? <Suspense fallback={<p className="quiet-empty" role="status">Opening the material list…</p>}><MaterialTracker pkg={materials}/></Suspense>
    : !activities.length
    ? <section><h2>BOQ data has not been initialized.</h2><p>Complete the private project setup.</p></section>
    : <>
      {!calculation && !dismissed && <div className="nbc-banner nbc-warning" role="status"><span>Calculation needs attention. Progress editing is paused.</span>{scope !== 'guest' && <button className="text-link" disabled={reloading} onClick={() => void reloadActivities()}>{reloading ? 'Reloading…' : 'Reload from cloud'}</button>}<button className="ibtn" aria-label="Dismiss calculation warning" onClick={() => setDismissed(true)}><X size={16}/></button></div>}
      {view === 'overview' && <Overview project={project} activities={activities} submissions={submissions} summaries={summaries} baseline={baseline} overall={calculation?.overall}/>}
      {view === 'update' && calculation && (
        phone
          ? <Suspense fallback={null}><PhoneUpdate projectId={project.id} activities={activities} submissions={submissions}/></Suspense>
          : <UpdateProgress projectId={project.id} activities={activities} submissions={submissions}/>
      )}
      {(view === 'activities' || view === 'issues') && (calculation || activityView !== 'activities') && (
        phone && activityView === 'activities' && calculation
          ? <Suspense fallback={null}><PhoneProgress projectId={project.id} activities={activities} rollups={{ live: calculation, before }}/></Suspense>
          : <Activities projectId={project.id} activities={activities} baseline={baseline} view={activityView} rollups={{ live: calculation ?? undefined, before }}/>
      )}
    </>
  const heading = <>
    <header className="nbc-project-header"><Tile name={BRAND_ICON}/><div><h1>{project.name}</h1><p className="small muted">{weekLabel(current)} · This week · Due Friday 11:59 PM</p></div>{!materials && <div className="nbc-project-actions"><button className="btn-secondary nbc-export-button" aria-label="Export XLSX" title="Export XLSX" disabled={!canExport} onClick={() => setExportOpen(true)}><Download size={15} aria-hidden="true"/><span>Export XLSX</span></button></div>}</header>
    <nav className="view-tabs nbc-tabs" aria-label="Project views">{tabs.map(([key, label]) => <Link className="view-tab" key={key} aria-current={key === view || key === 'activities' && view === 'issues' ? 'page' : undefined} to={`/projects-progress/${project.id}/${key}`}>{label}</Link>)}</nav>
  </>
  // The material list fills what is left of the window and keeps its own styles, so it sits beside the project frame.
  if (materials && !phone) return <div className="nbc-materials">
    <div className="workspace-surface project-page nbc-project" data-view={view}>{heading}</div>
    {body}
  </div>
  return <div className="workspace-surface project-page nbc-project" data-view={view}>
    {phone
      // Phones: the top bar names the project and holds Export; the tab bar switches views.
      ? <PhoneProject project={project} weekText={`${weekLabel(current)} · Due Fri 11:59 PM`} onExport={canExport ? () => setExportOpen(true) : undefined}>{body}</PhoneProject>
      : <>
        {heading}
        {body}
      </>}
    {exportOpen && <Suspense fallback={<span className="sr-only" role="status">Opening export…</span>}><ExportWorkbook projectId={project.id} activities={activities} submissions={submissions} onClose={() => setExportOpen(false)}/></Suspense>}
  </div>
}
