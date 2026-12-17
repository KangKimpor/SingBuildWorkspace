import type { ProjectSummary } from '@/data/types'

type ProjectRef = Pick<ProjectSummary, 'id'> & Partial<Pick<ProjectSummary, 'progressTracking' | 'siteTracker'>>

/** Whether a company project tracks progress (NBC BOQ or Site Progress Tracker). A project added in the app starts with only its Material List (D-141). */
export const hasProgress = (project: ProjectRef) => project.progressTracking !== false

/** Whether a company project uses the direct-edit Site Progress Tracker (Chamkarmon, D-155). */
export const isSiteTracker = (project: ProjectRef) => project.siteTracker === true

/** The view a company project opens on: Overview, or the Material List while it has no Project Progress. */
export const projectHome = (project: ProjectRef) =>
  `/projects-progress/${encodeURIComponent(project.id)}/${hasProgress(project) ? 'overview' : 'materials'}`
