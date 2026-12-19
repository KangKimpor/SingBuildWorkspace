import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ProjectSummary } from '@/data'
import { useWorkspace } from '@/data'
import * as api from './api'
import { CHAMKARMON_SEED_WEEKS } from './chamkarmonSeed'
import { resetSiteCacheForTests, useSiteTracker } from './store'

const PROJECT_ID = 'chamkarmon'
const PROJECT = { id: PROJECT_ID, name: 'Chamkarmon', progress: 0 } as ProjectSummary
const WK1 = CHAMKARMON_SEED_WEEKS[0]!.weekStart
const WK2 = CHAMKARMON_SEED_WEEKS[1]!.weekStart

async function loadTracker() {
  const hook = renderHook(() => useSiteTracker(PROJECT_ID))
  await waitFor(() => expect(hook.result.current.loading).toBe(false))
  expect(hook.result.current.tracker).not.toBeNull()
  return hook
}

const week = (hook: Awaited<ReturnType<typeof loadTracker>>, start: string) =>
  hook.result.current.weeks.find((w) => w.weekStart === start)

beforeEach(() => {
  localStorage.clear()
  resetSiteCacheForTests()
  useWorkspace.setState({ scope: 'guest', projects: [PROJECT] })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useSiteTracker', () => {
  test('loads the guest seed sorted by week and caches it for the next mount', async () => {
    const hook = await loadTracker()
    const starts = hook.result.current.weeks.map((w) => w.weekStart)
    expect(starts).toEqual([...starts].sort())
    expect(localStorage.getItem(`kw-site-tracker:v1:guest:${PROJECT_ID}`)).toContain(WK1)
    hook.unmount()

    // A remount inside the freshness window reads the cache without refetching.
    const fetch = vi.spyOn(api, 'fetchSiteTracker')
    const again = renderHook(() => useSiteTracker(PROJECT_ID))
    expect(again.result.current.loading).toBe(false)
    expect(again.result.current.weeks.length).toBe(starts.length)
    expect(fetch).not.toHaveBeenCalled()
  })

  test('a progress edit recomputes actualPct and syncs the latest week into the workspace project', async () => {
    const hook = await loadTracker()
    const latest = hook.result.current.weeks.at(-1)!
    const before = latest.actualPct ?? 0

    await act(() => hook.result.current.saveWeek(latest.weekStart, { progressPatch: { 'f1-a02': 1 } }))

    const after = week(hook, latest.weekStart)!
    expect(after.progress['f1-a02']).toBe(1)
    expect(after.actualPct).toBeGreaterThan(before)
    expect(hook.result.current.saveState.kind).toBe('saved')
    expect(useWorkspace.getState().projects[0]!.progress).toBeCloseTo(after.actualPct!, 9)
  })

  test('progressPatch null clears a cell (blank in Excel)', async () => {
    const hook = await loadTracker()
    await act(() => hook.result.current.saveWeek(WK1, { progressPatch: { 'ground-a01': null } }))
    expect(week(hook, WK1)!.progress).not.toHaveProperty('ground-a01')
  })

  test('consecutive edits to one week keep each other', async () => {
    const hook = await loadTracker()
    await act(() => hook.result.current.saveWeek(WK2, { progressPatch: { 'f1-a02': 0.5 } }))
    await act(() => hook.result.current.saveWeek(WK2, { progressPatch: { 'f1-a03': 0.25 } }))

    const progress = week(hook, WK2)!.progress
    expect(progress['f1-a02']).toBe(0.5)
    expect(progress['f1-a03']).toBe(0.25)
  })

  test('a failed save rolls the week back, reports the error and rethrows', async () => {
    const hook = await loadTracker()
    const original = week(hook, WK1)!.progress['f1-a01']
    vi.spyOn(api, 'saveSiteWeek').mockRejectedValueOnce(new Error('permission denied for kw_site_save_week'))

    await act(async () => {
      await expect(hook.result.current.saveWeek(WK1, { progressPatch: { 'f1-a01': 0.05 } })).rejects.toThrow('permission denied')
    })

    expect(week(hook, WK1)!.progress['f1-a01']).toBe(original)
    expect(hook.result.current.saveState).toEqual({ kind: 'error', message: 'permission denied for kw_site_save_week' })
  })

  test('startWeek creates a carried-forward week once and keeps its own week number on later edits', async () => {
    const hook = await loadTracker()
    const count = hook.result.current.weeks.length
    const lastNo = Math.max(...hook.result.current.weeks.map((w) => w.weekNo))
    const nextStart = '2026-12-20'

    let created: Awaited<ReturnType<typeof hook.result.current.startWeek>> | undefined
    await act(async () => { created = await hook.result.current.startWeek(nextStart, true) })
    expect(created!.weekNo).toBe(lastNo + 1)
    expect(hook.result.current.weeks).toHaveLength(count + 1)

    // Starting the same week again returns the existing one instead of duplicating it.
    await act(async () => { await hook.result.current.startWeek(nextStart) })
    expect(hook.result.current.weeks).toHaveLength(count + 1)

    await act(() => hook.result.current.saveWeek(nextStart, { progressPatch: { 'f1-a02': 0.1 } }))
    const edited = week(hook, nextStart)!
    expect(edited.weekNo).toBe(lastNo + 1)
    expect(edited.reportNo).toBe(`WK-${String(lastNo + 1).padStart(2, '0')}`)
    expect(edited.progress['f1-a02']).toBe(0.1)
  })

  test('removeWeek restores the week when the delete fails', async () => {
    const hook = await loadTracker()
    vi.spyOn(api, 'deleteSiteWeek').mockRejectedValueOnce(new Error('offline'))

    await act(async () => {
      await expect(hook.result.current.removeWeek(WK2)).rejects.toThrow('offline')
    })
    expect(week(hook, WK2)).toBeDefined()
    expect(hook.result.current.saveState.kind).toBe('error')

    await act(() => hook.result.current.removeWeek(WK2))
    expect(week(hook, WK2)).toBeUndefined()
  })

  test('a failed save undoes only its own cells, keeping edits made while it was in flight', async () => {
    const hook = await loadTracker()
    const original = week(hook, WK2)!.progress['f1-a02']
    const realSave = api.saveSiteWeek
    let rejectFirst!: (err: Error) => void
    vi.spyOn(api, 'saveSiteWeek')
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject }))
      .mockImplementationOnce((...args) => realSave(...args))

    let first!: Promise<void>
    act(() => { first = hook.result.current.saveWeek(WK2, { progressPatch: { 'f1-a02': 0.5 } }) })
    await act(() => hook.result.current.saveWeek(WK2, { progressPatch: { 'f1-a03': 0.25 } }))
    await act(() => hook.result.current.saveWeek(WK1, { keyWorks: ['Ceiling boards'] }))

    await act(async () => {
      rejectFirst(new Error('row-level security'))
      await expect(first).rejects.toThrow('row-level security')
    })

    const progress = week(hook, WK2)!.progress
    expect(progress['f1-a02']).toBe(original)
    expect(progress['f1-a03']).toBe(0.25)
    expect(week(hook, WK1)!.keyWorks).toEqual(['Ceiling boards'])
  })

  test('the guest backend refuses to delete the only reporting week, like the server', async () => {
    const hook = await loadTracker()
    const starts = hook.result.current.weeks.map((w) => w.weekStart)
    for (const start of starts.slice(1)) await act(() => hook.result.current.removeWeek(start))
    await act(async () => {
      await expect(hook.result.current.removeWeek(starts[0]!)).rejects.toThrow('only reporting week')
    })
    expect(hook.result.current.weeks.map((w) => w.weekStart)).toEqual([starts[0]])
  })

  test('updateInfo rolls back project info when the save fails', async () => {
    const hook = await loadTracker()
    const title = hook.result.current.tracker!.info.projectTitle
    vi.spyOn(api, 'saveSiteInfo').mockRejectedValueOnce(new Error('Sign in to continue.'))

    await act(async () => {
      await expect(hook.result.current.updateInfo({ projectTitle: 'Renamed' })).rejects.toThrow('Sign in')
    })
    expect(hook.result.current.tracker!.info.projectTitle).toBe(title)

    await act(() => hook.result.current.updateInfo({ projectTitle: 'Renamed' }))
    expect(hook.result.current.tracker!.info.projectTitle).toBe('Renamed')
  })

  test('a load failure surfaces the error message and keeps loading false', async () => {
    vi.spyOn(api, 'fetchSiteTracker').mockRejectedValueOnce(new Error('JWT expired'))
    const hook = renderHook(() => useSiteTracker(PROJECT_ID))
    await waitFor(() => expect(hook.result.current.error).toBe('JWT expired'))
    expect(hook.result.current.loading).toBe(false)
    expect(hook.result.current.tracker).toBeNull()
  })

  test('ignores a corrupt local cache and loads fresh data', async () => {
    localStorage.setItem(`kw-site-tracker:v1:guest:${PROJECT_ID}`, '{oops')
    const hook = await loadTracker()
    expect(hook.result.current.weeks.length).toBe(CHAMKARMON_SEED_WEEKS.length)
  })

  test('saveWeek persists confirmedAt and confirmNote in guest mode and clears on confirmedAt: null', async () => {
    const hook = await loadTracker()
    const confirmedAt = '2026-12-19T02:00:00.000Z'

    await act(() => hook.result.current.saveWeek(WK2, {
      confirmedAt,
      confirmNote: 'All floors checked',
    }))
    expect(week(hook, WK2)!.confirmedAt).toBe(confirmedAt)
    expect(week(hook, WK2)!.confirmNote).toBe('All floors checked')

    await act(() => hook.result.current.saveWeek(WK2, { confirmedAt: null }))
    expect(week(hook, WK2)!.confirmedAt).toBeNull()
    expect(week(hook, WK2)!.confirmNote).toBe('All floors checked')

    await act(() => hook.result.current.saveWeek(WK2, { confirmedAt: null, confirmNote: '' }))
    expect(week(hook, WK2)!.confirmedAt).toBeNull()
    expect(week(hook, WK2)!.confirmNote).toBe('')
  })

  test('a failed saveWeek rolls back confirmedAt and confirmNote without wiping unrelated edits', async () => {
    const hook = await loadTracker()
    const originalConfirmedAt = week(hook, WK2)!.confirmedAt ?? null
    const originalNote = week(hook, WK2)!.confirmNote ?? ''
    const realSave = api.saveSiteWeek
    let rejectFirst!: (err: Error) => void
    vi.spyOn(api, 'saveSiteWeek')
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject }))
      .mockImplementationOnce((...args) => realSave(...args))

    let first!: Promise<void>
    act(() => {
      first = hook.result.current.saveWeek(WK2, {
        confirmedAt: '2026-12-19T02:30:00.000Z',
        confirmNote: 'Pending note',
      })
    })
    await act(() => hook.result.current.saveWeek(WK2, { keyWorks: ['LOBBY tile work'] }))

    await act(async () => {
      rejectFirst(new Error('network down'))
      await expect(first).rejects.toThrow('network down')
    })

    const after = week(hook, WK2)!
    expect(after.confirmedAt ?? null).toBe(originalConfirmedAt)
    expect(after.confirmNote ?? '').toBe(originalNote)
    expect(after.keyWorks).toEqual(['LOBBY tile work'])
  })

  test('uses local confirm fallback when server omits confirmedAt and trusts explicit server values', async () => {
    const hook = await loadTracker()
    const confirmedAt = '2026-12-19T03:00:00.000Z'
    const baseWeek = week(hook, WK2)!
    const realFetch = api.fetchSiteTracker

    // Server omits confirmedAt and confirmNote (pre-migration RPC response).
    vi.spyOn(api, 'saveSiteWeek').mockResolvedValueOnce({
      ...baseWeek,
      confirmedAt: undefined,
      confirmNote: undefined,
      updatedAt: '2026-12-19T03:00:01.000Z',
    })
    await act(() => hook.result.current.saveWeek(WK2, {
      confirmedAt,
      confirmNote: 'Pre-migration note',
    }))
    expect(week(hook, WK2)!.confirmedAt).toBe(confirmedAt)
    expect(week(hook, WK2)!.confirmNote).toBe('Pre-migration note')

    // Reload where server still omits confirmedAt keeps the local fallback.
    vi.spyOn(api, 'fetchSiteTracker').mockResolvedValueOnce({
      ...(await realFetch(PROJECT_ID, 'guest')),
      weeks: hook.result.current.weeks.map((w) =>
        w.weekStart === WK2
          ? { ...w, confirmedAt: undefined, confirmNote: undefined, updatedAt: '2026-12-19T03:00:02.000Z' }
          : w,
      ),
    })
    await act(() => hook.result.current.reload())
    expect(week(hook, WK2)!.confirmedAt).toBe(confirmedAt)
    expect(week(hook, WK2)!.confirmNote).toBe('Pre-migration note')

    // Reload where server explicitly returns confirmedAt: null overrides and clears fallback.
    vi.spyOn(api, 'fetchSiteTracker').mockResolvedValueOnce({
      ...(await realFetch(PROJECT_ID, 'guest')),
      weeks: hook.result.current.weeks.map((w) =>
        w.weekStart === WK2
          ? { ...w, confirmedAt: null, confirmNote: '', updatedAt: '2026-12-19T03:00:03.000Z' }
          : w,
      ),
    })
    await act(() => hook.result.current.reload())
    expect(week(hook, WK2)!.confirmedAt).toBeNull()
    expect(week(hook, WK2)!.confirmNote).toBe('')

    // Subsequent response omitting confirmedAt does not resurrect the cleared fallback.
    vi.spyOn(api, 'fetchSiteTracker').mockResolvedValueOnce({
      ...(await realFetch(PROJECT_ID, 'guest')),
      weeks: hook.result.current.weeks.map((w) =>
        w.weekStart === WK2
          ? { ...w, confirmedAt: undefined, confirmNote: undefined, updatedAt: '2026-12-19T03:00:04.000Z' }
          : w,
      ),
    })
    await act(() => hook.result.current.reload())
    expect(week(hook, WK2)!.confirmedAt).toBeUndefined()
  })
})
