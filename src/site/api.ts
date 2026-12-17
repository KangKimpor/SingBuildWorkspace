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

export function guestSeedPayload(projectId: string): SitePayload {
  return {
    tracker: { ...CHAMKARMON_SEED_TRACKER, projectId },
    weeks: CHAMKARMON_SEED_WEEKS.map((w) => ({ ...w, projectId })),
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
    return {
      projectId,
      info: { ...CHAMKARMON_SEED_TRACKER.info, ...patch },
      updatedAt: new Date().toISOString(),
      updatedBy: null,
    }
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
    const base = CHAMKARMON_SEED_WEEKS.find((w) => w.weekStart === weekStart) ?? CHAMKARMON_SEED_WEEKS[0]!
    const nextProgress = { ...(patch.progress ?? base.progress) }
    if (patch.progressPatch) {
      for (const [k, v] of Object.entries(patch.progressPatch)) {
        if (v === null) delete nextProgress[k]
        else nextProgress[k] = v
      }
    }
    return {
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
      updatedAt: new Date().toISOString(),
      updatedBy: null,
    }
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
    return { deleted: weekStart, latestActual: 0 }
  }
  return rpc('kw_site_delete_week', { p_project_id: projectId, p_week_start: weekStart })
}
