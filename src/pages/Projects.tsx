import './workspace-views.css'
import { ArrowLeft, ChevronDown, Kanban, Pencil, Plus, Search, SlidersHorizontal, Star, Table2 } from '@/components/icons'
import { lazy, Suspense, useEffect, useState } from 'react'
import { Link, NavLink, Navigate, useParams, useSearchParams } from 'react-router-dom'
import { ProjectCards, projectTile, Tile } from '@/components/WorkspaceUI'
import { useProjects, useWorkspace } from '@/data'
import type { ProjectSummary, TaskStatus } from '@/data'
import { rememberWorkspace } from '@/shell/landing'
import { projectHome } from '@/nbc/companyProject'
import { useMediaQuery } from '@/lib/media'
import { usePhone } from '@/shell/usePhone'
import { useShallow } from 'zustand/react/shallow'
import { MatLoading } from '@/mat/MatLoading'
const NbcProject = lazy(() => import('@/nbc/NbcProject'))
const PhoneProjects = lazy(() => import('@/nbc/mobile/PhoneProjects'))
const TaskTable = lazy(() => import('@/components/TaskTable').then((m) => ({ default: m.TaskTable })))
const GlassSelect = lazy(() => import('@/components/glass/GlassSelect').then((m) => ({ default: m.GlassSelect })))
const GlassPopover = lazy(() => import('@/components/glass/GlassPopover').then((m) => ({ default: m.GlassPopover })))
const ProjectBoard = lazy(() => import('@/components/ProjectBoard').then((m) => ({ default: m.ProjectBoard })))
const ProjectEditor = lazy(() => import('@/components/ProjectEditor').then((m) => ({ default: m.ProjectEditor })))

/** BP number in a project name ("NBC BP02 – …" → 2), so projects list in workbook order. */
export const bpNumber = (name: string) => Number(/BP\s*0*(\d+)/i.exec(name)?.[1] ?? Number.MAX_SAFE_INTEGER)

function ProjectsIndex({ progressSection, workspace }: { progressSection: boolean; workspace: 'team' | 'personal' }) {
  const phone = usePhone()
  const projects = useProjects()
  const updateProject = useWorkspace((s) => s.updateProject)
  const [editing, setEditing] = useState(false)

  // On a phone the section is the projects list. On wider screens the sidebar lists them, so it opens the first one.
  if (progressSection) {
    if (phone) return <Suspense fallback={null}><PhoneProjects /></Suspense>
    const first = projects.filter((p) => p.nbcBp03 && p.status !== 'Archived').sort((a, b) => bpNumber(a.name) - bpNumber(b.name))[0]
    return first ? <Navigate to={projectHome(first)} replace /> : <div className="page workspace-page"><header className="page-heading"><div><h1 className="t-title">Projects</h1><p className="muted small">No projects yet.</p></div></header></div>
  }
  return (
    <div className="page workspace-page" data-wide="true">
      <header className="page-heading">
        <div>
          <h1 className="t-title">{workspace === 'team' ? 'Team Workspace' : 'Personal Workspace'}</h1>
        </div>
        <button className="btn-accent" onClick={() => setEditing(true)}><Plus size={16} />New project</button>
      </header>
      {editing && <Suspense fallback={null}><ProjectEditor workspace={workspace} onClose={() => setEditing(false)} /></Suspense>}
      <ProjectCards workspace={workspace} />
      {projects.some((p) => p.status === 'Archived') && (
        <details className="flat-card settings-section">
          <summary>Archived projects</summary>
          {projects
            .filter((p) => p.status === 'Archived' && !p.nbcBp03)
            .map((p) => (
              <div className="settings-row" key={p.id}>
                <Link to={`/projects/${p.id}/table`}>{p.name}</Link>
                <button
                  className="btn-secondary"
                  onClick={() => updateProject(p.id, { status: 'Active' })}
                >
                  Restore project
                </button>
              </div>
            ))}
        </details>
      )}
    </div>
  )
}

function StandardProjectView({ project, view }: { project: ProjectSummary; view: string }) {
  const mobile = useMediaQuery('(max-width: 639px)')
  const { tasks, addTask } = useWorkspace(useShallow((s) => ({ tasks: s.tasks, addTask: s.addTask })))
  const [editing, setEditing] = useState(false)
  const [query, setQuery] = useState('')
  const [priority, setPriority] = useState('All priorities')
  const [contentReady, setContentReady] = useState(false)
  useEffect(() => {
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => setContentReady(true)) })
    return () => cancelAnimationFrame(frame)
  }, [])
  const id = project.id
  const allTasks = tasks.filter((t) => !t.deletedAt && t.projectId === id)
  const filtered = allTasks.filter(
    (t) =>
      t.title.toLowerCase().includes(query.toLowerCase()) &&
      (priority === 'All priorities' || t.priority === priority),
  )
  if (!['table', 'board'].includes(view))
    return <Navigate to={`/projects/${id}/table`} replace />
  const add = (status: TaskStatus = 'Not started') =>
    addTask({ title: 'New task', projectId: id, status })
  const toolbar = <>
    {!mobile && <nav className="view-tabs" aria-label="Project views">
      <NavLink to={`/projects/${id}/table`} className="view-tab"><Star size={16} />All Tasks</NavLink>
      <NavLink to={`/projects/${id}/board`} className="view-tab"><Kanban size={16} />By Status</NavLink>
    </nav>}
    {mobile && <GlassPopover label="Project views" align="start" trigger={<button className="project-view-picker"><Star size={18} />{view === 'board' ? 'Board' : 'All Tasks'}<ChevronDown size={16} /></button>}>
      <nav className="project-view-menu" aria-label="Project views">
        <NavLink to={`/projects/${id}/table`} className="view-tab"><Table2 size={16} />All Tasks</NavLink>
        <NavLink to={`/projects/${id}/board`} className="view-tab"><Kanban size={16} />Board</NavLink>
      </nav>
    </GlassPopover>}
    <div className="project-toolbar-spacer" />
    <GlassPopover label="Search tasks" trigger={<button className="ibtn" aria-label="Search project tasks" title="Search tasks" data-active={!!query}><Search size={19} /></button>}>
      <label className="search-field"><Search size={16} /><input aria-label="Search project tasks" placeholder="Search tasks…" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
    </GlassPopover>
    <GlassPopover label="Task filters" trigger={<button className="ibtn" aria-label="Filter tasks" title="Filter tasks" data-active={priority !== 'All priorities'}><SlidersHorizontal size={19} /></button>}>
      <GlassSelect aria-label="Filter priority" value={priority} onChange={(e) => setPriority(e.target.value)}>
        {['All priorities', 'Low', 'Medium', 'High', 'Urgent'].map((p) => <option key={p}>{p}</option>)}
      </GlassSelect>
    </GlassPopover>
  </>
  const actions = <button className="btn-accent project-add-task" aria-label="New task" title="New task" onClick={() => add()}><Plus size={mobile ? 21 : 15} />{!mobile && 'New'}</button>
  return (
    <div className="workspace-surface project-page" data-view={view}>
      {mobile && view === 'table' && <div className="project-topbar">
        <Link className="ibtn" to="/projects" aria-label="All projects"><ArrowLeft size={22} /></Link>
        <button className="ibtn" aria-label="Edit project" title="Edit project" onClick={() => setEditing(true)}><Pencil size={18} /></button>
      </div>}
      <header className="page-heading">
        <div className="project-heading">
          <Tile name={projectTile(project)} color={project.color} />
          <div>
            <h1 className="t-h1">{project.name}</h1>
          </div>
        </div>
        {(!mobile || view !== 'table') && <div className="heading-actions">
          <button className="btn-secondary" onClick={() => setEditing(true)}><Pencil size={14} />Edit project</button>
        </div>}
      </header>
      {editing && <Suspense fallback={null}><ProjectEditor key={project.id} project={project} onClose={() => setEditing(false)} /></Suspense>}
      {!contentReady ? <p role="status">Loading tasks…</p> : view === 'board' ? (
        <>
          <Suspense fallback={<p role="status">Loading board…</p>}>
            <div className="project-table-toolbar">{toolbar}{actions}</div>
            <ProjectBoard tasks={filtered} projectId={id} />
          </Suspense>
        </>
      ) : (
        <Suspense fallback={<p role="status">Loading tasks…</p>}><TaskTable tasks={filtered} mobile={mobile} toolbar={toolbar} actions={actions} /></Suspense>
      )}
      {filtered.length === 0 && (
        <p className="quiet-empty">No tasks match these filters.</p>
      )}
    </div>
  )
}

export default function Projects({ progressSection = false }: { progressSection?: boolean }) {
  const { id, view = 'table' } = useParams()
  const [params] = useSearchParams()
  const workspace = params.get('workspace') === 'team' ? 'team' : 'personal'
  const scope = useWorkspace((s) => s.scope)
  // Direct project lookup avoids subscribing NBC routes to `s.tasks` or re-scanning 17k `nbc_activities`.
  const project = useWorkspace((s) => (id ? s.projects.find((p) => p.id === id) : undefined))
  const projectId = project?.id, projectWorkspace = project?.workspace
  useEffect(() => {
    if (!id || projectId) rememberWorkspace(scope, { workspace: projectWorkspace ?? workspace, projectId })
  }, [id, projectId, projectWorkspace, scope, workspace])

  if (project?.nbcBp03 && !progressSection) return <Navigate to={`/projects-progress/${id}/${view}${params.size ? `?${params}` : ''}`} replace />
  if (!id) return <ProjectsIndex progressSection={progressSection} workspace={workspace} />
  if (!project)
    return (
      <div className="page">
        <h1 className="t-title">Project not found</h1>
        <Link to="/projects">All projects</Link>
      </div>
    )
  if (project.nbcBp03) return <Suspense fallback={view === 'materials' ? <div className="workspace-surface project-page"><MatLoading/></div> : <p className="quiet-empty">Loading project progress…</p>}><NbcProject key={`${scope}:${project.id}`} project={project} view={view} /></Suspense>
  return <StandardProjectView project={project} view={view} />
}
