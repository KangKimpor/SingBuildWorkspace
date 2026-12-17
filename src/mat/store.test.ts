import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createMatItem, createMatSection, deleteMatItem, fetchPackage, resetItemWeekApi, resetSheetWeek, revertLogEntry, saveCell, saveFields, saveRemark } from './api'
import { cache, remarkKey, resetMatCacheForTests, useMat } from './store'
import type { MatState } from './store'
import type { MatItem } from './types'

vi.mock('./api', () => ({
  cachedAccess: vi.fn(() => null), fetchAccess: vi.fn(), fetchPackage: vi.fn(), saveCell: vi.fn(), saveFields: vi.fn(), saveRemark: vi.fn(),
  revertLogEntry: vi.fn(), resetSheetWeek: vi.fn(), resetItemWeekApi: vi.fn(), createMatItem: vi.fn(), createMatSection: vi.fn(), deleteMatItem: vi.fn(),
}))

// Sunday 15 November 2026, 10:00 in Phnom Penh: the reporting week starts 2026-11-15.
const WEEK = '2026-11-15'
const NOW = '2026-11-15T03:00:00.000Z'
const item = (id: string, pos: number, edits: MatItem['edits'] = {}): MatItem => ({
  id, package: 'bp03', sheet: 'id', pos, kind: 'item',
  data: { cols: { description: `Sample panel ${id}` }, cells: { total: { v: 10 } } },
  edits, updatedAt: '2026-11-14T00:00:00.000Z',
})
const response = (over: Partial<Awaited<ReturnType<typeof fetchPackage>>> = {}) => ({ week: WEEK, now: NOW, items: [], remarks: [], log: [], people: {}, ...over })
const deferred = <T,>() => {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

let stored: Map<string, MatState>
beforeEach(() => {
  resetMatCacheForTests()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(NOW))
  stored = new Map()
  vi.spyOn(cache, 'read').mockImplementation(async (pkg) => structuredClone(stored.get(pkg) ?? null))
  vi.spyOn(cache, 'write').mockImplementation(async (pkg, state) => { stored.set(pkg, structuredClone(state)) })
  vi.mocked(fetchPackage).mockResolvedValue(response({ items: [item('a', 1), item('b', 2)] }))
  vi.mocked(saveCell).mockResolvedValue({})
  vi.mocked(saveFields).mockResolvedValue({})
  vi.mocked(saveRemark).mockResolvedValue({ week: WEEK })
  vi.mocked(revertLogEntry).mockResolvedValue({ deletedLogId: 1, itemId: 'a', kind: 'fields', updatedAt: NOW, edits: {} })
  vi.mocked(resetSheetWeek).mockResolvedValue({ week: WEEK, resetItems: 1, resetRemarks: 1, deletedLogs: 1 })
  vi.mocked(resetItemWeekApi).mockResolvedValue({ itemId: 'a', week: WEEK, edits: {}, updatedAt: NOW, resetRemarks: 1, deletedLogs: 1 })
  vi.mocked(createMatItem).mockResolvedValue({ item: item('new-1', 3) })
  vi.mocked(createMatSection).mockResolvedValue({
    section: { id: 'bp03-id-sec-1', package: 'bp03', sheet: 'id', pos: 3, kind: 'section', data: { cols: { no: '1.1', description: 'Lobby' }, cells: {}, level: 1, end: 3 }, edits: {}, updatedAt: NOW },
  })
})
afterEach(() => { resetMatCacheForTests(); vi.useRealTimers(); vi.restoreAllMocks(); for (const fn of [fetchPackage, saveCell, saveFields, saveRemark, revertLogEntry, resetSheetWeek, resetItemWeekApi, createMatItem, createMatSection]) vi.mocked(fn).mockReset() })

async function mount() {
  const hook = renderHook(() => useMat('bp03'))
  await waitFor(() => expect(hook.result.current.loading).toBe(false))
  return hook
}
const edits = (state: MatState | null, id: string) => state?.items.find((i) => i.id === id)?.edits

test('the first load fetches everything and caches the result', async () => {
  const { result } = await mount()
  expect(fetchPackage).toHaveBeenCalledExactlyOnceWith('bp03', null, null)
  expect(result.current.state).toEqual({ week: WEEK, items: [item('a', 1), item('b', 2)], remarks: {}, remarkBy: {}, log: [], people: {}, syncedAt: NOW })
  expect(result.current.error).toBeNull()
  await waitFor(() => expect(stored.get('bp03')?.syncedAt).toBe(NOW))
})

test('a second mount sends the cached syncedAt less 10 seconds and merges the changed item', async () => {
  const first = await mount()
  await waitFor(() => expect(stored.has('bp03')).toBe(true))
  first.unmount()
  resetMatCacheForTests()
  vi.mocked(fetchPackage).mockClear()
  const later = '2026-11-15T04:00:00.000Z'
  vi.mocked(fetchPackage).mockResolvedValue(response({ now: later, items: [item('b', 2, { po: 4 })] }))

  const { result } = await mount()
  expect(fetchPackage).toHaveBeenCalledExactlyOnceWith('bp03', '2026-11-15T02:59:50.000Z', '2026-11-15T02:59:50.000Z')
  expect(result.current.state?.items.map((i) => [i.id, i.edits])).toEqual([['a', {}], ['b', { po: 4 }]])
  expect(result.current.state?.syncedAt).toBe(later)
})

test('merged items keep sheet and position order and a repeated row is harmless', async () => {
  const first = await mount()
  await waitFor(() => expect(stored.has('bp03')).toBe(true))
  first.unmount()
  resetMatCacheForTests()
  vi.mocked(fetchPackage).mockResolvedValue(response({ items: [item('c', 0), item('a', 1)] }))
  const { result } = await mount()
  expect(result.current.state?.items.map((i) => i.id)).toEqual(['c', 'a', 'b'])
})

test('the hook still loads when reading the cache throws', async () => {
  vi.mocked(cache.read).mockImplementation(() => { throw new Error('IndexedDB is unavailable') })
  const { result } = await mount()
  expect(fetchPackage).toHaveBeenCalledExactlyOnceWith('bp03', null, null)
  expect(result.current.state?.items).toHaveLength(2)
})

test('a failed load reports the error', async () => {
  vi.mocked(fetchPackage).mockRejectedValue(new Error('Not found'))
  const { result } = await mount()
  expect(result.current.error).toBe('Not found')
  expect(result.current.state).toBeNull()
})

test('setCell shows the value and this week\'s change mark before the save resolves', async () => {
  const { result } = await mount()
  const save = deferred<void>()
  vi.mocked(saveCell).mockReturnValue(save.promise.then(() => ({})))
  let done!: Promise<void>
  act(() => { done = result.current.setCell('a', 'po', 7) })
  expect(edits(result.current.state, 'a')).toEqual({ po: 7 })
  expect(result.current.state?.items.find((i) => i.id === 'a')?.changedWeek).toBe(WEEK)
  expect(result.current.saveStatus).toBe('saving')
  expect(saveCell).toHaveBeenCalledWith('a', 'po', 7)
  await act(async () => { save.resolve(); await done })
  expect(result.current.saveStatus).toBe('saved')
  expect(edits(result.current.state, 'a')).toEqual({ po: 7 })
})

test('setCell with null removes the override', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(response({ items: [item('a', 1, { po: 3, shd: 1 })] }))
  const { result } = await mount()
  await act(() => result.current.setCell('a', 'po', null))
  expect(edits(result.current.state, 'a')).toEqual({ shd: 1 })
  expect(saveCell).toHaveBeenCalledWith('a', 'po', null)
})

test('a rejected saveCell restores the old value and rejects', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(response({ items: [item('a', 1, { po: 3, shd: 1 })] }))
  const { result } = await mount()
  vi.mocked(saveCell).mockRejectedValue(new Error('Invalid value'))
  await act(async () => { await expect(result.current.setCell('a', 'po', 9)).rejects.toThrow('Invalid value') })
  expect(edits(result.current.state, 'a')).toEqual({ po: 3, shd: 1 })
  expect(result.current.saveStatus).toBe('error')
})

test('an older failed save does not clobber a newer edit to the same cell', async () => {
  const { result } = await mount()
  const older = deferred<void>()
  vi.mocked(saveCell).mockReturnValueOnce(older.promise.then(() => ({}))).mockResolvedValueOnce({})
  let first!: Promise<void>, second!: Promise<void>
  act(() => { first = result.current.setCell('a', 'po', 1) })
  act(() => { second = result.current.setCell('a', 'po', 2) })
  expect(edits(result.current.state, 'a')).toEqual({ po: 2 })
  // Writes to one row reach the server in order: the newer one waits for the older one to settle.
  expect(saveCell).toHaveBeenCalledTimes(1)
  await act(async () => { older.reject(new Error('Network down')); await expect(first).rejects.toThrow('Network down'); await second })
  expect(saveCell).toHaveBeenLastCalledWith('a', 'po', 2)
  expect(edits(result.current.state, 'a')).toEqual({ po: 2 })
})

test('an edit made while a refresh is in flight survives the refresh', async () => {
  const { result } = await mount()
  const load = deferred<Awaited<ReturnType<typeof fetchPackage>>>()
  vi.mocked(fetchPackage).mockReturnValue(load.promise)
  let refreshing!: Promise<void>
  act(() => { refreshing = result.current.refresh() })
  await act(() => result.current.setCell('a', 'po', 5))
  await act(async () => { load.resolve(response({ items: [item('a', 1)] })); await refreshing })
  expect(edits(result.current.state, 'a')).toEqual({ po: 5 })
})

test('setRemark stores this week\'s remark at once', async () => {
  const { result } = await mount()
  await act(() => result.current.setRemark('a', 'pm', 'Supplier confirmed sample'))
  expect(result.current.state?.remarks).toEqual({ [remarkKey('a', 'pm', WEEK)]: 'Supplier confirmed sample' })
  expect(saveRemark).toHaveBeenCalledWith('a', 'pm', 'Supplier confirmed sample')
  expect(fetchPackage).toHaveBeenCalledTimes(1)
})

test('a failed saveRemark restores the previous remark and rejects', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(response({ items: [item('a', 1)], remarks: [{ itemId: 'a', team: 'purchase', weekStart: WEEK, body: 'Waiting for quote' }] }))
  const { result } = await mount()
  vi.mocked(saveRemark).mockRejectedValue(new Error('Remark is too long'))
  await act(async () => { await expect(result.current.setRemark('a', 'purchase', 'x'.repeat(10))).rejects.toThrow('Remark is too long') })
  expect(result.current.state?.remarks).toEqual({ [remarkKey('a', 'purchase', WEEK)]: 'Waiting for quote' })
  expect(result.current.saveStatus).toBe('error')
})

test('saveRemark returning another week refreshes with remarksSince null', async () => {
  vi.mocked(fetchPackage).mockResolvedValueOnce(response({ week: '2026-11-08', items: [item('a', 1)] }))
  const { result } = await mount()
  const next = '2026-11-15T03:00:05.000Z'
  vi.mocked(fetchPackage).mockResolvedValueOnce(response({ now: next, remarks: [{ itemId: 'a', team: 'pm', weekStart: WEEK, body: 'Delivered' }] }))
  await act(() => result.current.setRemark('a', 'pm', 'Delivered'))
  await waitFor(() => expect(result.current.state?.week).toBe(WEEK))
  expect(fetchPackage).toHaveBeenCalledTimes(2)
  expect(fetchPackage).toHaveBeenLastCalledWith('bp03', '2026-11-15T02:59:50.000Z', null)
  expect(result.current.state?.remarks).toEqual({ [remarkKey('a', 'pm', WEEK)]: 'Delivered' })
})

test('notes stay until newer ones replace them: each material and team keeps its three latest notes (D-80)', async () => {
  stored.set('bp03', {
    week: '2026-11-08', syncedAt: '2026-11-13T00:00:00.000Z', items: [item('a', 1)], remarkBy: {}, log: [], people: {},
    remarks: {
      [remarkKey('a', 'pm', '2026-10-18')]: 'Oldest',
      [remarkKey('a', 'pm', '2026-10-25')]: 'Older',
      [remarkKey('a', 'pm', '2026-11-01')]: 'Two weeks ago',
      [remarkKey('a', 'pm', '2026-11-08')]: 'Last week',
      [remarkKey('a', 'purchase', '2026-11-08')]: '',
    },
  })
  const { result } = await mount()
  expect(fetchPackage).toHaveBeenCalledExactlyOnceWith('bp03', '2026-11-12T23:59:50.000Z', null)
  expect(result.current.state?.week).toBe(WEEK)
  // The fourth-latest PM note goes; an empty note from an earlier week is not kept.
  expect(result.current.state?.remarks).toEqual({
    [remarkKey('a', 'pm', '2026-10-25')]: 'Older',
    [remarkKey('a', 'pm', '2026-11-01')]: 'Two weeks ago',
    [remarkKey('a', 'pm', '2026-11-08')]: 'Last week',
  })
})

test('the page refreshes when it becomes visible after more than five minutes hidden', async () => {
  let visibility: DocumentVisibilityState = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  const flip = (to: DocumentVisibilityState) => { visibility = to; document.dispatchEvent(new Event('visibilitychange')) }
  await mount()
  flip('hidden'); vi.setSystemTime(Date.parse(NOW) + 4 * 60000); flip('visible')
  expect(fetchPackage).toHaveBeenCalledTimes(1)
  flip('hidden'); vi.setSystemTime(Date.parse(NOW) + 10 * 60000); act(() => flip('visible'))
  await waitFor(() => expect(fetchPackage).toHaveBeenCalledTimes(2))
})

test('setCell accepts editable column keys including empty string overrides', async () => {
  const { result } = await mount()
  await act(() => result.current.setCell('a', 'msStatus', 'Approved'))
  expect(edits(result.current.state, 'a')).toEqual({ msStatus: 'Approved' })
  await act(() => result.current.setCell('a', 'msPlan', ''))
  expect(edits(result.current.state, 'a')).toEqual({ msStatus: 'Approved', msPlan: '' })
  expect(saveCell).toHaveBeenLastCalledWith('a', 'msPlan', '')
})

test('setFields applies optimistic updates, clears null keys, and rolls back on error', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(response({ items: [item('a', 1, { brand: 'Old', po: 4 })] }))
  const { result } = await mount()
  await act(() => result.current.setFields('a', { code: 'XX-99', brand: null, image: ['storage:a/image/1.webp'] }))
  expect(edits(result.current.state, 'a')).toEqual({ po: 4, code: 'XX-99', image: ['storage:a/image/1.webp'] })
  expect(saveFields).toHaveBeenCalledWith('a', { code: 'XX-99', brand: null, image: ['storage:a/image/1.webp'] })

  // The server now holds the first save; a failed save reloads the package so the screen matches it.
  vi.mocked(fetchPackage).mockResolvedValue(response({ items: [item('a', 1, { po: 4, code: 'XX-99', image: ['storage:a/image/1.webp'] })] }))
  const loads = vi.mocked(fetchPackage).mock.calls.length
  vi.mocked(saveFields).mockRejectedValueOnce(new Error('Save failed'))
  await act(async () => {
    await expect(result.current.setFields('a', { code: 'BAD', pic: 'Dara' })).rejects.toThrow('Save failed')
  })
  expect(edits(result.current.state, 'a')).toEqual({ po: 4, code: 'XX-99', image: ['storage:a/image/1.webp'] })
  expect(result.current.saveStatus).toBe('error')
  await waitFor(() => expect(vi.mocked(fetchPackage).mock.calls.length).toBe(loads + 1))
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(edits(result.current.state, 'a')).toEqual({ po: 4, code: 'XX-99', image: ['storage:a/image/1.webp'] })
})

test('a failed edit to one field rolls back only that field, and a newer edit to another field of the row survives the reload', async () => {
  const { result } = await mount()
  const older = deferred<void>()
  vi.mocked(saveFields).mockReturnValueOnce(older.promise.then(() => ({}))).mockResolvedValueOnce({})
  let first!: Promise<unknown>, second!: Promise<unknown>
  act(() => { first = result.current.setFields('a', { code: 'X' }) })
  act(() => { second = result.current.setFields('a', { brand: 'Y' }) })
  expect(edits(result.current.state, 'a')).toEqual({ code: 'X', brand: 'Y' })
  await act(async () => { older.reject(new Error('Network down')); await expect(first).rejects.toThrow('Network down'); await second })
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(edits(result.current.state, 'a')).toEqual({ brand: 'Y' })
})

test('switching packages keeps visited packages in memory and skips redundant fetches while fresh (D-94)', async () => {
  const bp04Item: MatItem = { ...item('p4', 1), package: 'bp04' }
  vi.mocked(fetchPackage).mockImplementation(async (pkg) =>
    response({ items: pkg === 'bp03' ? [item('a', 1)] : [bp04Item] }),
  )
  const { result, rerender } = renderHook(({ pkg }: { pkg: 'bp03' | 'bp04' }) => useMat(pkg), {
    initialProps: { pkg: 'bp03' as 'bp03' | 'bp04' },
  })
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(result.current.state?.items.map((i) => i.id)).toEqual(['a'])
  expect(fetchPackage).toHaveBeenCalledTimes(1)

  // First switch to bp04 starts null (never renders bp03 rows under bp04) then loads bp04.
  rerender({ pkg: 'bp04' })
  expect(result.current.state).toBeNull()
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(result.current.state?.items.map((i) => i.id)).toEqual(['p4'])
  expect(fetchPackage).toHaveBeenCalledTimes(2)

  // Switching back to bp03 within 60s shows bp03 immediately without another Supabase RPC.
  vi.setSystemTime(Date.parse(NOW) + 20_000)
  rerender({ pkg: 'bp03' })
  expect(result.current.state?.items.map((i) => i.id)).toEqual(['a'])
  expect(fetchPackage).toHaveBeenCalledTimes(2)

  // After 60s, switching back to bp04 still shows cached state immediately while running a delta sync.
  vi.setSystemTime(Date.parse(NOW) + 90_000)
  vi.mocked(fetchPackage).mockResolvedValueOnce(response({ now: '2026-11-15T03:01:30.000Z', items: [] }))
  rerender({ pkg: 'bp04' })
  const prevItems = result.current.state?.items
  expect(prevItems?.map((i) => i.id)).toEqual(['p4'])
  await waitFor(() => expect(fetchPackage).toHaveBeenCalledTimes(3))
  await waitFor(() => expect(result.current.loading).toBe(false))
  // An empty delta preserves the existing items array reference so memoized views skip recomputing.
  expect(result.current.state?.items).toBe(prevItems)
})

test('revertLog restores before state and removes the log row without creating a new entry (D-100)', async () => {
  const entry = { id: 42, itemId: 'a', at: NOW, by: 'u1', kind: 'fields' as const, detail: { po: 9 }, before: { po: null } }
  vi.mocked(fetchPackage).mockResolvedValue(response({ items: [item('a', 1, { po: 9 })], log: [entry] }))
  vi.mocked(revertLogEntry).mockResolvedValue({ deletedLogId: 42, itemId: 'a', kind: 'fields', updatedAt: NOW, edits: {} })
  const { result } = await mount()
  expect(result.current.state?.log).toHaveLength(1)
  await act(() => result.current.revertLog(entry))
  expect(revertLogEntry).toHaveBeenCalledExactlyOnceWith(42)
  expect(edits(result.current.state, 'a')).toEqual({})
  expect(result.current.state?.log).toHaveLength(0)
})

test('a change that puts values back drops the entries it cancels and trims the rest (D-103)', async () => {
  const omit = { id: 50, itemId: 'a', at: NOW, by: 'u1', kind: 'fields' as const, detail: { mark: 'omit' }, before: { mark: null } }
  const stage = { id: 51, itemId: 'a', at: NOW, by: 'u1', kind: 'fields' as const, detail: { msStatus: 'Approved', msApproved: '2026-11-14' }, before: { msStatus: null, msApproved: null } }
  vi.mocked(fetchPackage).mockResolvedValue(response({ items: [item('a', 1, { mark: 'omit', msStatus: 'Approved', msApproved: '2026-11-14' })], log: [stage, omit] }))
  // Restoring writes no row of its own: the server deletes the Omit entry it cancels.
  vi.mocked(saveFields).mockResolvedValueOnce({ net: { deleted: [50], updated: [] } })
  const { result } = await mount()
  await act(async () => { await result.current.setFields('a', { mark: null }) })
  expect(result.current.state?.log.map((l) => l.id)).toEqual([51])
  // Putting only the status back trims it out of the entry that still records the approval date.
  vi.mocked(saveFields).mockResolvedValueOnce({ net: { deleted: [], updated: [{ id: 51, detail: { msApproved: '2026-11-14' }, before: { msApproved: null } }] } })
  await act(async () => { await result.current.setFields('a', { msStatus: null }) })
  expect(result.current.state?.log).toEqual([{ ...stage, detail: { msApproved: '2026-11-14' }, before: { msApproved: null } }])
})

test('resetWeek reverts this week edits, remarks, and activity for the chosen sheet (D-100)', async () => {
  const logRow = { id: 50, itemId: 'a', at: NOW, by: 'u1', kind: 'fields' as const, detail: { po: 9 }, before: { po: 2 } }
  vi.mocked(fetchPackage).mockResolvedValue(response({
    items: [{ ...item('a', 1, { po: 9 }), changedWeek: WEEK, weekEdits: { po: 2 } }],
    remarks: [{ itemId: 'a', team: 'pm', weekStart: WEEK, body: 'This week note' }],
    log: [logRow],
  }))
  const { result } = await mount()
  await act(async () => { await result.current.resetWeek('id') })
  expect(resetSheetWeek).toHaveBeenCalledExactlyOnceWith('bp03', 'id')
  expect(edits(result.current.state, 'a')).toEqual({ po: 2 })
  expect(result.current.state?.items[0]?.changedWeek).toBeNull()
  expect(result.current.state?.remarks[remarkKey('a', 'pm', WEEK)]).toBe('')
  expect(result.current.state?.log).toHaveLength(0)
})

test('addItem inserts the new material inside its section and shifts section bounds (D-100)', async () => {
  const sec: MatItem = { id: 's1', package: 'bp03', sheet: 'id', pos: 1, kind: 'section', data: { cols: { no: '1', description: 'Wall' }, cells: {}, end: 2, level: 0 }, edits: {}, updatedAt: NOW }
  const existing = item('a', 2)
  const after = item('b', 3)
  vi.mocked(fetchPackage).mockResolvedValue(response({ items: [sec, existing, after] }))
  vi.mocked(createMatItem).mockResolvedValue({ item: item('new-1', 3) })
  const { result } = await mount()
  await act(async () => { await result.current.addItem({ sheet: 'id', sectionId: 's1', cols: { description: 'New tile' }, total: 10 }) })
  expect(createMatItem).toHaveBeenCalledWith({ package: 'bp03', sheet: 'id', sectionId: 's1', cols: { description: 'New tile' }, total: 10 })
  expect(result.current.state?.items.find((i) => i.id === 's1')?.data.end).toBe(3)
  expect(result.current.state?.items.find((i) => i.id === 'new-1')?.pos).toBe(3)
  expect(result.current.state?.items.find((i) => i.id === 'b')?.pos).toBe(4)
})

test('resetItemWeek reverts edits, notes, and activity from this week for only the chosen item (D-101)', async () => {
  const logA = { id: 60, itemId: 'a', at: NOW, by: 'u1', kind: 'fields' as const, detail: { po: 9 }, before: { po: 2 } }
  const logB = { id: 61, itemId: 'b', at: NOW, by: 'u1', kind: 'fields' as const, detail: { po: 7 }, before: { po: 1 } }
  vi.mocked(fetchPackage).mockResolvedValue(response({
    items: [
      { ...item('a', 1, { po: 9 }), changedWeek: WEEK, weekEdits: { po: 2 } },
      { ...item('b', 2, { po: 7 }), changedWeek: WEEK, weekEdits: { po: 1 } },
    ],
    remarks: [
      { itemId: 'a', team: 'pm', weekStart: WEEK, body: 'Note A' },
      { itemId: 'b', team: 'pm', weekStart: WEEK, body: 'Note B' },
    ],
    log: [logA, logB],
  }))
  vi.mocked(resetItemWeekApi).mockResolvedValue({ itemId: 'a', week: WEEK, edits: { po: 2 }, updatedAt: NOW, resetRemarks: 1, deletedLogs: 1 })
  const { result } = await mount()
  await act(async () => { await result.current.resetItemWeek('a') })
  expect(resetItemWeekApi).toHaveBeenCalledExactlyOnceWith('a')
  expect(edits(result.current.state, 'a')).toEqual({ po: 2 })
  expect(result.current.state?.items.find((i) => i.id === 'a')?.changedWeek).toBeNull()
  expect(result.current.state?.remarks[remarkKey('a', 'pm', WEEK)]).toBe('')
  // Item b stays untouched.
  expect(edits(result.current.state, 'b')).toEqual({ po: 7 })
  expect(result.current.state?.items.find((i) => i.id === 'b')?.changedWeek).toBe(WEEK)
  expect(result.current.state?.remarks[remarkKey('b', 'pm', WEEK)]).toBe('Note B')
  expect(result.current.state?.log.map((l) => l.id)).toEqual([61])
})

test('addSection adds a location or category under a parent without corrupting sibling end bounds, and adds top-level sections (D-110)', async () => {
  const s1: MatItem = { id: 's1', package: 'bp03', sheet: 'id', pos: 1, kind: 'section', data: { cols: { no: '1', description: 'Wall' }, cells: {}, end: 3, level: 0 }, edits: {}, updatedAt: NOW }
  const s11: MatItem = { id: 's11', package: 'bp03', sheet: 'id', pos: 2, kind: 'section', data: { cols: { no: '1.1', description: 'Lobby' }, cells: {}, end: 3, level: 1 }, edits: {}, updatedAt: NOW }
  const existing = item('a', 3)
  const s2: MatItem = { id: 's2', package: 'bp03', sheet: 'id', pos: 4, kind: 'section', data: { cols: { no: '2', description: 'Floor' }, cells: {}, end: 5, level: 0 }, edits: {}, updatedAt: NOW }
  const after = item('b', 5)
  vi.mocked(fetchPackage).mockResolvedValue(response({ items: [s1, s11, existing, s2, after] }))
  vi.mocked(createMatSection).mockResolvedValueOnce({
    section: { id: 'bp03-id-sec-loc', package: 'bp03', sheet: 'id', pos: 4, kind: 'section', data: { cols: { no: '1.2', description: 'GF WC' }, cells: {}, end: 4, level: 1 }, edits: {}, updatedAt: NOW },
  })
  const { result } = await mount()
  await act(async () => { await result.current.addSection({ sheet: 'id', parentId: 's1', name: 'GF WC', no: '1.2' }) })
  expect(createMatSection).toHaveBeenCalledWith({ package: 'bp03', sheet: 'id', parentId: 's1', name: 'GF WC', no: '1.2' })
  // Parent s1 widens to 4; child s11 MUST stay at 3 (not widened to 4); following s2 shifts pos 4->5 and end 5->6.
  expect(result.current.state?.items.find((i) => i.id === 's1')?.data.end).toBe(4)
  expect(result.current.state?.items.find((i) => i.id === 's11')?.data.end).toBe(3)
  expect(result.current.state?.items.find((i) => i.id === 'bp03-id-sec-loc')?.pos).toBe(4)
  expect(result.current.state?.items.find((i) => i.id === 's2')?.pos).toBe(5)
  expect(result.current.state?.items.find((i) => i.id === 's2')?.data.end).toBe(6)
  expect(result.current.state?.items.find((i) => i.id === 'b')?.pos).toBe(6)

  // Adding a category inside empty GF WC (pos=4, end=4) widens s1 (end 4->5) and GF WC (end 4->5), while s2 shifts to 6..7.
  vi.mocked(createMatSection).mockResolvedValueOnce({
    section: { id: 'bp03-id-sec-cat', package: 'bp03', sheet: 'id', pos: 5, kind: 'section', data: { cols: { no: '1.2.1', description: 'Stone/Marble' }, cells: {}, end: 5, level: 2 }, edits: {}, updatedAt: NOW },
  })
  await act(async () => { await result.current.addSection({ sheet: 'id', parentId: 'bp03-id-sec-loc', name: 'Stone/Marble', no: '1.2.1' }) })
  expect(result.current.state?.items.find((i) => i.id === 's1')?.data.end).toBe(5)
  expect(result.current.state?.items.find((i) => i.id === 'bp03-id-sec-loc')?.data.end).toBe(5)
  expect(result.current.state?.items.find((i) => i.id === 'bp03-id-sec-cat')?.pos).toBe(5)
  expect(result.current.state?.items.find((i) => i.id === 's2')?.pos).toBe(6)

  // Adding a top-level section appends at the end without shifting earlier sections.
  vi.mocked(createMatSection).mockResolvedValueOnce({
    section: { id: 'bp03-id-sec-root', package: 'bp03', sheet: 'id', pos: 8, kind: 'section', data: { cols: { no: '3', description: 'Ceiling' }, cells: {}, end: 8, level: 0 }, edits: {}, updatedAt: NOW },
  })
  await act(async () => { await result.current.addSection({ sheet: 'id', parentId: null, name: 'Ceiling', no: '3' }) })
  expect(result.current.state?.items.find((i) => i.id === 'bp03-id-sec-root')?.pos).toBe(8)
})

test('a deletion drops the rows the server hid, here and on a list that only loads what changed (D-113)', async () => {
  vi.mocked(deleteMatItem).mockResolvedValue()
  const { result } = await mount()
  await act(() => result.current.remove('a'))
  expect(result.current.state?.items.map((i) => i.id)).toEqual(['b'])
  await waitFor(() => expect(stored.get('bp03')?.items.map((i) => i.id)).toEqual(['b']))

  // Someone else deleted b: the next load names it.
  vi.mocked(fetchPackage).mockResolvedValue(response({ removed: ['b'] }))
  await act(() => result.current.refresh())
  expect(result.current.state?.items).toEqual([])
})

test('module-level cache persists across unmount and remount within FRESH_SWITCH_MS without skeleton or RPC (D-94)', async () => {
  const first = await mount()
  const initialState = first.result.current.state
  expect(initialState?.items.map((i) => i.id)).toEqual(['a', 'b'])
  first.unmount()

  vi.mocked(fetchPackage).mockClear()
  vi.mocked(cache.read).mockClear()
  vi.setSystemTime(Date.parse(NOW) + 30_000)

  const second = renderHook(() => useMat('bp03'))
  // Warm module memory initializes synchronously on the first render with zero skeleton flash or IDB/RPC calls.
  expect(second.result.current.state).toBe(initialState)
  expect(second.result.current.loading).toBe(false)
  expect(fetchPackage).not.toHaveBeenCalled()
  expect(cache.read).not.toHaveBeenCalled()
  second.unmount()

  // Past FRESH_SWITCH_MS (60s), remounting still renders cached state synchronously while running a delta sync.
  vi.setSystemTime(Date.parse(NOW) + 90_000)
  vi.mocked(fetchPackage).mockResolvedValueOnce(response({ now: '2026-11-15T03:01:30.000Z', items: [] }))
  const third = renderHook(() => useMat('bp03'))
  expect(third.result.current.state).toBe(initialState)
  await waitFor(() => expect(fetchPackage).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(third.result.current.loading).toBe(false))
})

test('empty delta loads preserve MatState reference and skip IndexedDB cache writes', async () => {
  const { result } = await mount()
  await waitFor(() => expect(stored.has('bp03')).toBe(true))
  const before = result.current.state
  vi.mocked(cache.write).mockClear()
  vi.mocked(fetchPackage).mockResolvedValueOnce(response({ now: '2026-11-15T03:05:00.000Z', items: [], remarks: [], log: [] }))

  await act(() => result.current.refresh())
  expect(result.current.state).toBe(before)
  // Flush any pending timer via visibilitychange -> hidden and verify no write was scheduled.
  const prevState = document.visibilityState
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  document.dispatchEvent(new Event('visibilitychange'))
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(prevState)
  expect(cache.write).not.toHaveBeenCalled()
})

test('debounced cache write persists server log and updatedBy committed by withSaved', async () => {
  const { result } = await mount()
  await waitFor(() => expect(stored.has('bp03')).toBe(true))
  vi.mocked(cache.write).mockClear()
  const logRow = { id: 99, itemId: 'a', at: '2026-11-15T03:01:00.000Z', by: 'u-dara', kind: 'fields' as const, detail: { po: 7 }, before: { po: null } }
  vi.mocked(saveCell).mockResolvedValueOnce({ log: logRow, byName: 'Dara' })

  await act(() => result.current.setCell('a', 'po', 7))
  await waitFor(() => expect(cache.write).toHaveBeenCalledTimes(1))
  const savedState = stored.get('bp03')
  expect(savedState?.log.map((l) => l.id)).toEqual([99])
  expect(savedState?.people['u-dara']).toBe('Dara')
  expect(savedState?.items.find((i) => i.id === 'a')?.updatedBy).toBe('u-dara')
})

test('offline edits queue durably, survive reload on cached state, and replay in FIFO order when back online', async () => {
  const { result, unmount } = await mount()
  await waitFor(() => expect(stored.has('bp03')).toBe(true))

  const onlineSpy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  act(() => { window.dispatchEvent(new Event('offline')) })
  expect(result.current.online).toBe(false)

  await act(() => result.current.setCell('a', 'po', 6))
  await act(() => result.current.setFields('a', { brand: 'Nippon' }))
  await act(() => result.current.setRemark('a', 'pm', 'Arrived at gate'))

  expect(saveCell).not.toHaveBeenCalled()
  expect(saveFields).not.toHaveBeenCalled()
  expect(saveRemark).not.toHaveBeenCalled()
  expect(result.current.saveStatus).toBe('offline')
  expect(result.current.pendingCount).toBe(3)
  expect(edits(result.current.state, 'a')).toEqual({ po: 6, brand: 'Nippon' })
  expect(result.current.state?.remarks[remarkKey('a', 'pm', WEEK)]).toBe('Arrived at gate')

  // Simulate reloading the app while still offline: queued edits overlay onto cached state.
  unmount()
  vi.setSystemTime(Date.parse(NOW) + 90_000)
  const reloaded = renderHook(() => useMat('bp03'))
  await waitFor(() => expect(reloaded.result.current.loading).toBe(false))
  await waitFor(() => expect(reloaded.result.current.pendingCount).toBe(3))
  expect(edits(reloaded.result.current.state, 'a')).toEqual({ po: 6, brand: 'Nippon' })
  expect(reloaded.result.current.state?.remarks[remarkKey('a', 'pm', WEEK)]).toBe('Arrived at gate')

  // Reconnect: queued ops flush in FIFO order and clear the queue.
  const order: string[] = []
  vi.mocked(saveCell).mockImplementation(async () => { order.push('cell'); return {} })
  vi.mocked(saveFields).mockImplementation(async () => { order.push('fields'); return {} })
  vi.mocked(saveRemark).mockImplementation(async () => { order.push('remark'); return { week: WEEK } })
  vi.mocked(fetchPackage).mockResolvedValue(response({ items: [item('a', 1, { po: 6, brand: 'Nippon' }), item('b', 2)] }))

  onlineSpy.mockReturnValue(true)
  act(() => { window.dispatchEvent(new Event('online')) })
  await waitFor(() => expect(reloaded.result.current.pendingCount).toBe(0))
  expect(order).toEqual(['cell', 'fields', 'remark'])
  expect(reloaded.result.current.saveStatus).toBe('saved')
})

test('a transient fetch network error queues the edit instead of rolling back, and discardPending clears stuck ops', async () => {
  const { result } = await mount()
  vi.mocked(saveFields).mockRejectedValueOnce(new TypeError('Failed to fetch'))

  await act(() => result.current.setFields('a', { location: '3F Lobby' }))
  expect(result.current.saveStatus).toBe('offline')
  expect(result.current.pendingCount).toBe(1)
  expect(edits(result.current.state, 'a')).toEqual({ location: '3F Lobby' })

  // If replay fails with a server validation error, queueError surfaces and discardPending recovers cleanly.
  vi.mocked(saveFields).mockRejectedValueOnce(new Error('Field rejected by server'))
  await act(() => result.current.retryPending())
  expect(result.current.saveStatus).toBe('error')
  expect(result.current.queueError).toBe('Field rejected by server')
  expect(result.current.pendingCount).toBe(1)

  vi.mocked(fetchPackage).mockResolvedValueOnce(response({ items: [item('a', 1), item('b', 2)] }))
  await act(() => result.current.discardPending())
  expect(result.current.pendingCount).toBe(0)
  expect(result.current.queueError).toBeNull()
  expect(edits(result.current.state, 'a')).toEqual({})
})

test('Under review -> Approved -> back to Under review and Not submitted works after a simulated reload', async () => {
  const { submissionOf, submissionPatch } = await import('./stage')
  vi.mocked(fetchPackage).mockResolvedValueOnce(response({
    items: [item('a', 1, { msStatus: 'Under Review', msActual: '2026-10-01' })],
  }))
  const { result, unmount } = await mount()
  const a1 = result.current.state!.items.find((i) => i.id === 'a')!
  await act(() => result.current.setFields('a', submissionPatch(a1, 'approved', '2026-11-15', true)))
  expect(submissionOf(result.current.state!.items.find((i) => i.id === 'a')!)).toBe('approved')

  // Simulate full browser reload with fresh server payload (no client-only state).
  unmount()
  resetMatCacheForTests()
  stored.clear()
  vi.mocked(fetchPackage).mockResolvedValueOnce(response({
    items: [item('a', 1, { msStatus: 'Approved', msActual: '2026-10-01', msApproved: '2026-11-15' })],
  }))
  const reloaded = await mount()
  const a2 = reloaded.result.current.state!.items.find((i) => i.id === 'a')!
  expect(submissionOf(a2)).toBe('approved')

  await act(() => reloaded.result.current.setFields('a', submissionPatch(a2, 'review', '2026-11-16')))
  const a3 = reloaded.result.current.state!.items.find((i) => i.id === 'a')!
  expect(submissionOf(a3)).toBe('review')
  expect(a3.edits.msActual).toBe('2026-10-01')

  await act(() => reloaded.result.current.setFields('a', submissionPatch(a3, 'notsub', '2026-11-16')))
  const a4 = reloaded.result.current.state!.items.find((i) => i.id === 'a')!
  expect(submissionOf(a4)).toBe('notsub')
})

test('offline-queued status patch replayed after reload reaches target status while preserving Sheet edits', async () => {
  const { procurementOf, procurementPatch } = await import('./stage')
  const baseItem: MatItem = {
    ...item('a', 1, { poActual: '2026-10-05', po: 6, arrActual: '2026-11-10', onsite: 4 }),
    data: { cols: { description: 'Sample panel a', msStatus: 'Approved' }, cells: { total: { v: 10 }, po: { v: 0 }, onsite: { v: 0 } } },
  }
  vi.mocked(fetchPackage).mockResolvedValue(response({ items: [baseItem] }))
  const { result, unmount } = await mount()
  await waitFor(() => expect(stored.has('bp03')).toBe(true))

  const onlineSpy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  act(() => { window.dispatchEvent(new Event('offline')) })

  const loadedA = result.current.state!.items.find((i) => i.id === 'a')!
  await act(() => result.current.setFields('a', procurementPatch(loadedA, 'onsite', '2026-11-15')))
  expect(result.current.pendingCount).toBe(1)
  const offlineA = result.current.state!.items.find((i) => i.id === 'a')!
  expect(procurementOf(offlineA)).toBe('onsite')
  expect(offlineA.edits).toMatchObject({ poActual: '2026-10-05', po: 6, arrActual: '2026-11-10', onsite: 10 })

  // Reload offline, then reconnect and replay the queued status patch.
  unmount()
  vi.setSystemTime(Date.parse(NOW) + 90_000)
  const reloaded = renderHook(() => useMat('bp03'))
  await waitFor(() => expect(reloaded.result.current.loading).toBe(false))
  await waitFor(() => expect(reloaded.result.current.pendingCount).toBe(1))

  vi.mocked(fetchPackage).mockResolvedValue(response({
    items: [{ ...baseItem, edits: { poActual: '2026-10-05', po: 6, arrActual: '2026-11-10', onsite: 10 } }],
  }))
  onlineSpy.mockReturnValue(true)
  act(() => { window.dispatchEvent(new Event('online')) })
  await waitFor(() => expect(reloaded.result.current.pendingCount).toBe(0))
  expect(saveFields).toHaveBeenCalledWith('a', expect.objectContaining({ onsite: 10 }))
  expect(vi.mocked(saveFields).mock.calls[0]![1]).not.toHaveProperty('arrActual')
  expect(vi.mocked(saveFields).mock.calls[0]![1]).not.toHaveProperty('poActual')
  expect(procurementOf(reloaded.result.current.state!.items.find((i) => i.id === 'a')!)).toBe('onsite')
})
