import { useAccount } from '@/data/sync'
import { initializeSupabase } from '@/lib/supabase'
import { devDataset } from './devData'
import type { FieldKey, FieldValue, MatEdits, MatItem, MatLog, Pkg, Sheet, Team } from './types'

export interface MatRemark { itemId: string; team: Team; weekStart: string; body: string; updatedBy?: string | null }
/** `log` and `people` (user id to display name) come from the activity migration (D-58); an older server sends neither. */
export interface MatPackage { week: string; now: string; items: MatItem[]; remarks: MatRemark[]; log: MatLog[]; logIds?: number[]; people: Record<string, string>; removed?: string[] }
/** Earlier activity rows a save cancelled out (D-103): deleted outright, or trimmed of the keys that went back to their old value. */
export interface MatLogNet { deleted: number[]; updated: { id: number; detail: Record<string, unknown>; before: Record<string, unknown> | null }[] }
/** What a save returns: the activity row it wrote and the writer's name, when the server keeps a log, and any rows it cancelled. */
export interface MatSaved { log?: MatLog; byName?: string | null; net?: MatLogNet }

export interface MatRevertResult {
  deletedLogId: number
  itemId: string
  kind: MatLog['kind']
  updatedAt: string
  edits?: MatEdits
  team?: Team
  week?: string
  body?: string
}

export interface MatResetWeekResult {
  week: string
  resetItems: number
  resetRemarks: number
  deletedLogs: number
}

export interface MatResetItemWeekResult {
  itemId: string
  week: string
  edits?: MatEdits
  updatedAt: string
  resetRemarks: number
  deletedLogs: number
}

export interface NewMatItemInput {
  package: Pkg
  sheet: Extract<Sheet, 'id' | 'mep'>
  sectionId: string | null
  cols: Partial<Record<'no' | 'code' | 'description' | 'pic' | 'bp02' | 'location' | 'spec' | 'brand' | 'source' | 'unit' | 'msPlan' | 'poPlan' | 'arrPlan' | 'msStatus', string>>
  total?: number | string | null
}

export interface NewMatSectionInput {
  package: Pkg
  sheet: Extract<Sheet, 'id' | 'mep'>
  parentId: string | null
  name: string
  no?: string
}

type ItemRow = Omit<MatItem, 'package' | 'updatedAt' | 'changedWeek' | 'weekEdits' | 'updatedBy'>
  & { updated_at: string; changed_week: string | null; week_edits?: MatItem['weekEdits']; updated_by?: string | null }
type RemarkRow = { item_id: string; team: Team; week_start: string; body: string; updated_by?: string | null }
type LogRow = { id: number; item_id: string; at: string; by: string | null; by_name?: string | null; kind: MatLog['kind']; detail: Record<string, unknown>; before?: Record<string, unknown> | null }
const toItem = (pkg: Pkg, { updated_at, changed_week, week_edits, updated_by, ...row }: ItemRow): MatItem => ({
  ...row, package: pkg, changedWeek: changed_week, weekEdits: week_edits ?? null, updatedAt: updated_at, updatedBy: updated_by ?? null,
})
const toLog = (r: LogRow): MatLog => ({ id: r.id, itemId: r.item_id, at: r.at, by: r.by, kind: r.kind, detail: r.detail ?? {}, before: r.before ?? null })
type SavedLogRow = Partial<LogRow> & { skipped?: boolean; net?: MatLogNet }
const toSaved = (data: { log?: SavedLogRow | null } | null | undefined): MatSaved => {
  const row = data?.log
  if (!row) return {}
  const net = row.net && (row.net.deleted.length || row.net.updated.length) ? row.net : undefined
  // A change that only put a value back writes no row of its own (D-103).
  if (row.skipped || row.id === undefined) return net ? { net } : {}
  return { log: toLog(row as LogRow), byName: row.by_name ?? null, net }
}

/** In the dev datasets nothing is saved; this stands in for the server's log row so the activity views show something. */
let devLogId = 0
let devItemSeq = 0
const devSaved = (itemId: string, kind: MatLog['kind'], detail: Record<string, unknown>, before: Record<string, unknown> | null = null): MatSaved =>
  ({ log: { id: 1e9 + ++devLogId, itemId, at: new Date().toISOString(), by: 'dev-you', kind, detail, before }, byName: 'You' })

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const client = await initializeSupabase()
  if (!client) throw new Error('Sign in to continue.')
  const { data, error } = await client.rpc(name, args)
  if (error) throw new Error(error.message)
  return data as T
}

// Cache the access check per signed-in user for 5 minutes so navigating back to /admin skips a redundant RPC.
const ACCESS_TTL_MS = 5 * 60_000
let accessCache: { userId: string; allowed: boolean; expiresAt: number } | null = null

useAccount.subscribe((account) => {
  const nextUserId = account.session?.user?.id ?? null
  if (accessCache && accessCache.userId !== nextUserId) accessCache = null
})

/** Synchronous check of warm access cache so MaterialTracker mounts without skeleton flash or redundant RPCs. */
export function cachedAccess(): boolean | null {
  if (devDataset()) return true
  if (!accessCache || accessCache.expiresAt <= Date.now()) return null
  const session = useAccount.getState().session
  if (session && session.user?.id !== accessCache.userId) return null
  return accessCache.allowed
}

/** Clears the in-memory access cache (for unit tests). */
export function resetAccessCacheForTests() {
  accessCache = null
}

// False rather than an error for a signed-out visitor, so the page can simply not show itself.
export async function fetchAccess(): Promise<boolean> {
  if (devDataset()) return true
  const client = await initializeSupabase()
  if (!client) return false
  const { data, error } = await client.auth.getSession()
  if (error) throw new Error(error.message)
  const userId = data.session?.user?.id
  if (!userId) {
    accessCache = null
    return false
  }
  if (accessCache && accessCache.userId === userId && accessCache.expiresAt > Date.now()) {
    return accessCache.allowed
  }
  const allowed = (await rpc<boolean>('kw_mat_access', {})) === true
  accessCache = { userId, allowed, expiresAt: Date.now() + ACCESS_TTL_MS }
  return allowed
}

export async function fetchPackage(pkg: Pkg, itemsSince: string | null, remarksSince: string | null): Promise<MatPackage> {
  // The literal DEV check lets the production build drop the fixtures chunk entirely.
  const dataset = import.meta.env.DEV ? devDataset() : null
  if (import.meta.env.DEV && dataset) return (await import('./fixtures')).fixturePackage(dataset, pkg)
  const data = await rpc<{ week: string; now: string; items: ItemRow[]; remarks: RemarkRow[]; log?: LogRow[]; log_ids?: number[]; people?: Record<string, string>; removed?: string[] }>('kw_mat_load', {
    p_package: pkg, p_items_since: itemsSince, p_remarks_since: remarksSince,
  })
  return {
    week: data.week,
    now: data.now,
    items: data.items.map((row) => toItem(pkg, row)),
    remarks: data.remarks.map((r) => ({ itemId: r.item_id, team: r.team, weekStart: r.week_start, body: r.body, updatedBy: r.updated_by ?? null })),
    log: (data.log ?? []).map(toLog),
    logIds: data.log_ids,
    removed: data.removed,
    people: data.people ?? {},
  }
}

// A null value removes the override, so the field falls back to its imported source.
export async function saveCell(id: string, cell: FieldKey, value: FieldValue): Promise<MatSaved> {
  if (devDataset()) return devSaved(id, 'fields', { [cell]: value }, { [cell]: null })
  return toSaved(await rpc<{ log?: SavedLogRow }>('kw_mat_set_cell', { p_id: id, p_cell: cell, p_value: value }))
}

// Updates multiple fields in `edits` atomically in one RPC; null removes that key's override.
export async function saveFields(id: string, patch: Partial<Record<FieldKey, FieldValue>>): Promise<MatSaved> {
  if (devDataset()) return devSaved(id, 'fields', patch, Object.fromEntries(Object.keys(patch).map((k) => [k, null])))
  return toSaved(await rpc<{ log?: SavedLogRow }>('kw_mat_set_fields', { p_id: id, p_patch: patch }))
}

// The server files the remark under its own current week, which is returned.
export async function saveRemark(id: string, team: Team, body: string): Promise<{ week: string } & MatSaved> {
  if (import.meta.env.DEV && devDataset()) {
    const week = (await import('./fixtures')).fixturePackage('empty', 'bp03').week
    return { week, ...devSaved(id, 'remark', { team, body: body.slice(0, 160) }, { team, week, body: '' }) }
  }
  const data = await rpc<{ week: string; updated_at: string; log?: SavedLogRow }>('kw_mat_set_remark', { p_id: id, p_team: team, p_body: body })
  return { week: data.week, ...toSaved(data) }
}

// Reverts one activity entry cleanly and deletes that log row without writing a new activity entry (D-100).
export async function revertLogEntry(logId: number): Promise<MatRevertResult> {
  if (devDataset()) return { deletedLogId: logId, itemId: '', kind: 'fields', updatedAt: new Date().toISOString() }
  const data = await rpc<{
    deleted_log_id: number; item_id: string; kind: MatLog['kind']; updated_at: string
    edits?: MatEdits; team?: Team; week?: string; body?: string
  }>('kw_mat_revert_log', { p_log_id: logId })
  return {
    deletedLogId: data.deleted_log_id,
    itemId: data.item_id,
    kind: data.kind,
    updatedAt: data.updated_at,
    edits: data.edits,
    team: data.team,
    week: data.week,
    body: data.body,
  }
}

// Reverts every edit and note made this week on one sheet back to start-of-week values (D-100).
export async function resetSheetWeek(pkg: Pkg, sheet: Extract<Sheet, 'id' | 'mep'>): Promise<MatResetWeekResult> {
  if (import.meta.env.DEV && devDataset()) {
    const week = (await import('./fixtures')).fixturePackage('empty', pkg).week
    return { week, resetItems: 0, resetRemarks: 0, deletedLogs: 0 }
  }
  const data = await rpc<{ week: string; reset_items: number; reset_remarks: number; deleted_logs: number }>('kw_mat_reset_week', {
    p_package: pkg, p_sheet: sheet,
  })
  return { week: data.week, resetItems: data.reset_items, resetRemarks: data.reset_remarks, deletedLogs: data.deleted_logs }
}

// Reverts one material's edits and notes from this week back to start-of-week values (D-101).
export async function resetItemWeekApi(id: string): Promise<MatResetItemWeekResult> {
  if (import.meta.env.DEV && devDataset()) {
    const week = (await import('./fixtures')).fixturePackage('empty', 'bp03').week
    return { itemId: id, week, updatedAt: new Date().toISOString(), resetRemarks: 0, deletedLogs: 0 }
  }
  const data = await rpc<{ item_id: string; week: string; edits?: MatEdits; updated_at: string; reset_remarks: number; deleted_logs: number }>('kw_mat_reset_item_week', {
    p_id: id,
  })
  return {
    itemId: data.item_id,
    week: data.week,
    edits: data.edits,
    updatedAt: data.updated_at,
    resetRemarks: data.reset_remarks,
    deletedLogs: data.deleted_logs,
  }
}

// Creates a new material item inside a chosen section (or at the end of the sheet) (D-100).
export async function createMatItem(input: NewMatItemInput): Promise<{ item: MatItem } & MatSaved> {
  if (devDataset()) {
    const id = `${input.package}-${input.sheet}-app-dev-${++devItemSeq}`
    const now = new Date().toISOString()
    const cols = { msStatus: 'Not Yet Submit', ...input.cols }
    const item: MatItem = {
      id, package: input.package, sheet: input.sheet, pos: 999999, kind: 'item',
      data: {
        cols,
        cells: {
          total: { v: input.total ?? null }, po: { v: 0 }, shd: { v: 0 }, onsite: { v: 0 },
          production: { v: 0 }, shipping: { v: 0 },
          remaining: { f: 'totalMinusOnsite' }, notYetPo: { f: 'notYetPo' }, placed: { f: 'placedPoOverTotal' },
          waiting: { f: 'waiting' }, arrived: { f: 'arrived' },
        },
      },
      edits: {}, updatedAt: now, changedWeek: null, weekEdits: null, updatedBy: 'dev-you',
    }
    return { item, ...devSaved(id, 'fields', { _created: true, description: cols.description ?? '', code: cols.code ?? '' }, null) }
  }
  const data = await rpc<{ item: ItemRow; log?: LogRow }>('kw_mat_add_item', {
    p_package: input.package,
    p_sheet: input.sheet,
    p_section_id: input.sectionId,
    p_cols: input.cols,
    p_total: input.total ?? null,
  })
  return { item: toItem(input.package, data.item), ...toSaved(data) }
}

// Deletes a material (D-113). The server hides the row; the dev datasets have no server.
export async function deleteMatItem(id: string): Promise<void> {
  if (devDataset()) return
  await rpc('kw_mat_delete_item', { p_id: id })
}

// Creates a new section, location, or material category inside a parent section (or at the end of the sheet) (D-110).
export async function createMatSection(input: NewMatSectionInput): Promise<{ section: MatItem }> {
  const name = input.name.trim()
  const no = input.no?.trim() || ''
  if (devDataset()) {
    const id = `${input.package}-${input.sheet}-sec-dev-${++devItemSeq}`
    const now = new Date().toISOString()
    const section: MatItem = {
      id, package: input.package, sheet: input.sheet, pos: 999999, kind: 'section',
      data: {
        cols: { ...(no ? { no } : {}), description: name },
        cells: {},
        level: input.parentId ? 1 : 0,
      },
      edits: {}, updatedAt: now, changedWeek: null, weekEdits: null, updatedBy: 'dev-you',
    }
    return { section }
  }
  const data = await rpc<{ section: ItemRow }>('kw_mat_add_section', {
    p_package: input.package,
    p_sheet: input.sheet,
    p_parent_id: input.parentId,
    p_name: name,
    p_no: no || null,
  })
  return { section: toItem(input.package, data.section) }
}
