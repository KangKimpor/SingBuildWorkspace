import { useMemo } from 'react'
import { useWorkspace } from '@/data'
import type { WorkspacePage } from '@/data'
import type { Crumb } from './TopBar'

export interface ScreenMeta {
  title: string
  /** Phase that delivers the real screen. Absent for screens that already exist. */
  phase?: number
  blurb?: string
}

const META_WORKSPACE: ScreenMeta = { title: 'Workspace' }
const META_DESIGN: ScreenMeta = { title: 'Design system' }
const META_TASKS: ScreenMeta = {
  title: 'My tasks',
  phase: 2,
  blurb: 'Today, upcoming and overdue tasks arrive in Phase 2.',
}
const META_PROJECTS: ScreenMeta = { title: 'Projects' }
const META_PROJECTS_PROGRESS: ScreenMeta = { title: 'Projects Progress' }
const META_SEARCH: ScreenMeta = {
  title: 'Search',
  phase: 4,
  blurb: 'Full search with filters arrives in Phase 4.',
}
const META_SETTINGS: ScreenMeta = {
  title: 'Settings',
  phase: 4,
  blurb: 'Appearance and data settings arrive in Phase 4.',
}
const META_TRASH: ScreenMeta = {
  title: 'Trash',
  phase: 1,
  blurb: 'Deleted pages are kept for 30 days. Trash arrives in Phase 1.',
}
const META_NOT_FOUND: ScreenMeta = {
  title: 'Not found',
  blurb: 'This page does not exist.',
}

const CRUMB_WORKSPACE: Crumb & { meta: ScreenMeta } = { label: 'Workspace', meta: META_WORKSPACE }
const CRUMB_DESIGN: Crumb & { meta: ScreenMeta } = {
  label: 'Design system',
  parent: 'Workspace',
  meta: META_DESIGN,
}
const CRUMB_TASKS: Crumb & { meta: ScreenMeta } = { label: 'My tasks', meta: META_TASKS }
const CRUMB_SEARCH: Crumb & { meta: ScreenMeta } = { label: 'Search', meta: META_SEARCH }
const CRUMB_SETTINGS: Crumb & { meta: ScreenMeta } = { label: 'Settings', meta: META_SETTINGS }
const CRUMB_TRASH: Crumb & { meta: ScreenMeta } = { label: 'Trash', meta: META_TRASH }
const CRUMB_NOT_FOUND: Crumb & { meta: ScreenMeta } = { label: 'Not found', meta: META_NOT_FOUND }

function isVisibleTreePage(pages: WorkspacePage[], target: WorkspacePage): boolean {
  let cur: WorkspacePage | undefined = target
  const visited = new Set<string>()
  while (cur) {
    if (cur.deletedAt || visited.has(cur.id)) return false
    visited.add(cur.id)
    if (cur.parentId === null) return true
    cur = pages.find((p) => p.id === cur!.parentId)
  }
  return false
}

export function useCrumb(pathname: string): Crumb & { meta: ScreenMeta } {
  const seg = pathname.split('/').filter(Boolean)
  const head = seg[0]
  const id = seg[1]
  const isProjectRoute = head === 'projects' || head === 'projects-progress'
  const isPageRoute = head === 'p'

  const projectName = useWorkspace((s) => {
    if (!isProjectRoute || !id) return undefined
    return s.projects.find((p) => p.id === id && p.status !== 'Archived')?.name
  })

  const pageTitle = useWorkspace((s) => {
    if (!isPageRoute || !id) return undefined
    const page = s.pages.find((p) => p.id === id)
    if (!page || !isVisibleTreePage(s.pages, page)) return undefined
    if (s.tasks.some((t) => t.pageId === page.id)) return undefined
    return page.title
  })

  return useMemo(() => {
    if (!head) return CRUMB_WORKSPACE
    if (head === 'design') return CRUMB_DESIGN
    if (head === 'tasks') return CRUMB_TASKS
    if (head === 'projects' || head === 'projects-progress') {
      const section = head === 'projects-progress' ? 'Projects Progress' : 'Projects'
      return {
        label: projectName ?? section,
        parent: id ? section : undefined,
        meta: head === 'projects-progress' ? META_PROJECTS_PROGRESS : META_PROJECTS,
      }
    }
    if (head === 'search') return CRUMB_SEARCH
    if (head === 'settings') return CRUMB_SETTINGS
    if (head === 'trash') return CRUMB_TRASH
    if (head === 'p') {
      const title = pageTitle ?? 'New page'
      return {
        label: title,
        parent: 'Pages',
        meta: { title, phase: 1, blurb: 'The block editor arrives in Phase 1.' },
      }
    }
    return CRUMB_NOT_FOUND
  }, [head, id, projectName, pageTitle])
}
