import { initializeSupabase } from '@/lib/supabase'
import { CHAMKARMON_SEED_TRACKER, CHAMKARMON_SEED_WEEKS } from './chamkarmonSeed'
import type { SiteInfo, SitePayload, SiteWeek, SiteWeekPatch } from './types'

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const client = await initializeSupabase()
  if (!client) throw new Error('Sign in to continue.')
  const { data, error } = await client.rpc(name, args)
  if (error) throw new Error(error.message)
  return data as T
}

/**
 * Signed-out (guest) projects have no server, so this in-memory copy stands in for it: it starts
 * from the Chamkarmon seed and every save merges onto the latest saved state, as the
 * kw_site_* RPCs do. Without it each save rebuilt the week from the seed, so a second edit
 * dropped the first and a newly started week took WK-01's number. Lasts for the page session.
 */
const guestProjects = new Map<string, { info: SiteInfo; updatedAt: string; weeks: Map<string, SiteWeek> }>()

function guestProject(projectId: string) {
  let project = guestProjects.get(projectId)
  if (!project) {
    project = {
      info: { ...CHAMKARMON_SEED_TRACKER.info },
      updatedAt: CHAMKARMON_SEED_TRACKER.updatedAt,
      weeks: new Map(CHAMKARMON_SEED_WEEKS.map((w) => [w.weekStart, { ...w, projectId }])),
    }
    guestProjects.set(projectId, project)
  }
  return project
}

/** Resets the guest stand-in back to the seed (for unit test isolation). */
export function resetSiteGuestForTests() {
  guestProjects.clear()
}

export function guestSeedPayload(projectId: string): SitePayload {
  const project = guestProject(projectId)
  return {
    tracker: { ...CHAMKARMON_SEED_TRACKER, projectId, info: { ...project.info }, updatedAt: project.updatedAt },
    weeks: [...project.weeks.values()].map((w) => ({ ...w })),
    people: {},
    now: new Date().toISOString(),
  }
}
export async function fetchSiteTracker(projectId: string, scope: string): Promise<SitePayload> {
  if (scope === 'guest') return guestSeedPayload(projectId)
  return rpc<SitePayload>('kw_site_load', { p_project_id: projectId })
}

export async function saveSiteInfo(
  projectId: string,
  patch: Partial<SiteInfo>,
  scope: string,
): Promise<{ projectId: string; info: SiteInfo; updatedAt: string; updatedBy: string | null }> {
  if (scope === 'guest') {
    const project = guestProject(projectId)
    project.info = { ...project.info, ...patch }
    project.updatedAt = new Date().toISOString()
    return { projectId, info: { ...project.info }, updatedAt: project.updatedAt, updatedBy: null }
  }
  return rpc('kw_site_update_info', { p_project_id: projectId, p_info: patch })
}

export async function saveSiteWeek(
  projectId: string,
  weekStart: string,
  patch: SiteWeekPatch,
  scope: string,
): Promise<SiteWeek> {
  if (scope === 'guest') {
    const project = guestProject(projectId)
    const base = project.weeks.get(weekStart) ?? CHAMKARMON_SEED_WEEKS[0]!
    const nextProgress = { ...(patch.progress ?? base.progress) }
    if (patch.progressPatch) {
      for (const [k, v] of Object.entries(patch.progressPatch)) {
        if (v === null) delete nextProgress[k]
        else nextProgress[k] = v
      }
    }
    const saved: SiteWeek = {
      ...base,
      projectId,
      weekStart,
      weekNo: patch.weekNo ?? base.weekNo,
      reportNo: patch.reportNo ?? base.reportNo,
      progress: nextProgress,
      manpower: patch.manpower ?? base.manpower,
      keyWorks: patch.keyWorks ?? base.keyWorks,
      nextWeekPlan: patch.nextWeekPlan ?? base.nextWeekPlan,
      plannedPct: patch.plannedPct !== undefined ? patch.plannedPct : base.plannedPct,
      actualPct: patch.actualPct !== undefined ? patch.actualPct : base.actualPct,
      designPct: patch.designPct !== undefined ? patch.designPct : base.designPct,
      handoverPct: patch.handoverPct !== undefined ? patch.handoverPct : base.handoverPct,
      confirmedAt: patch.confirmedAt !== undefined ? patch.confirmedAt : (base.confirmedAt ?? null),
      confirmedBy: patch.confirmedAt !== undefined ? null : (base.confirmedBy ?? null),
      confirmNote: patch.confirmNote !== undefined ? patch.confirmNote : (base.confirmNote ?? ''),
      updatedAt: new Date().toISOString(),
      updatedBy: null,
    }
    project.weeks.set(weekStart, saved)
    return { ...saved }
  }
  return rpc<SiteWeek>('kw_site_save_week', {
    p_project_id: projectId,
    p_week_start: weekStart,
    p_patch: patch,
  })
}

export async function deleteSiteWeek(
  projectId: string,
  weekStart: string,
  scope: string,
): Promise<{ deleted: string; latestActual: number }> {
  if (scope === 'guest') {
    const project = guestProject(projectId)
    // Same rule as kw_private.site_delete_week.
    if (project.weeks.has(weekStart) && project.weeks.size <= 1) throw new Error('Cannot delete the only reporting week')
    project.weeks.delete(weekStart)
    const latest = [...project.weeks.values()].sort((a, b) => a.weekStart.localeCompare(b.weekStart)).at(-1)
    return { deleted: weekStart, latestActual: latest?.actualPct ?? 0 }
  }
  return rpc('kw_site_delete_week', { p_project_id: projectId, p_week_start: weekStart })
}
