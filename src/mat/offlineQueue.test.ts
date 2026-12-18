import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createQueueOpId,
  hasLocalMatRef,
  isOfflineOrNetworkError,
  matQueueStore,
  resetMatQueueForTests,
  type QueuedMatOp,
} from './offlineQueue'

// jsdom has no IndexedDB, so these tests exercise the localStorage/memory fallback the queue
// relies on when IndexedDB is unavailable (private browsing, blocked storage).

const cellOp = (id: string, pkg: string, createdAt: string): QueuedMatOp => ({
  id, pkg, itemId: `item-${id}`, kind: 'cell', cell: 'po', value: 1, createdAt,
})

beforeEach(() => {
  resetMatQueueForTests()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('matQueueStore fallback queue', () => {
  it('lists only the requested package, oldest first, ties broken by id', async () => {
    await matQueueStore.put(cellOp('c', 'bp02', '2026-12-01T00:00:02Z'))
    await matQueueStore.put(cellOp('b', 'bp02', '2026-12-01T00:00:01Z'))
    await matQueueStore.put(cellOp('a', 'bp02', '2026-12-01T00:00:02Z'))
    await matQueueStore.put(cellOp('x', 'bp03', '2026-12-01T00:00:00Z'))

    expect((await matQueueStore.list('bp02')).map((op) => op.id)).toEqual(['b', 'a', 'c'])
    expect((await matQueueStore.list('bp03')).map((op) => op.id)).toEqual(['x'])
    expect(await matQueueStore.list('bp04')).toEqual([])
  })

  it('put replaces an op with the same id instead of duplicating it', async () => {
    await matQueueStore.put(cellOp('a', 'bp02', '2026-12-01T00:00:00Z'))
    await matQueueStore.put({ ...cellOp('a', 'bp02', '2026-12-01T00:00:00Z'), value: 9 } as QueuedMatOp)

    const ops = await matQueueStore.list('bp02')
    expect(ops).toHaveLength(1)
    expect(ops[0]).toMatchObject({ id: 'a', value: 9 })
  })

  it('remove and clearPkg leave other packages untouched and drop the storage key when empty', async () => {
    await matQueueStore.put(cellOp('a', 'bp02', '2026-12-01T00:00:00Z'))
    await matQueueStore.put(cellOp('b', 'bp02', '2026-12-01T00:00:01Z'))
    await matQueueStore.put(cellOp('x', 'bp03', '2026-12-01T00:00:00Z'))

    await matQueueStore.remove('a')
    expect((await matQueueStore.list('bp02')).map((op) => op.id)).toEqual(['b'])

    await matQueueStore.clearPkg('bp02')
    expect(await matQueueStore.list('bp02')).toEqual([])
    expect((await matQueueStore.list('bp03')).map((op) => op.id)).toEqual(['x'])

    await matQueueStore.remove('x')
    expect(localStorage.getItem('kw-mat-queue-ops:v1')).toBeNull()
  })

  it('survives a reload by reading the persisted localStorage copy', async () => {
    await matQueueStore.put(cellOp('a', 'bp02', '2026-12-01T00:00:00Z'))
    const persisted = localStorage.getItem('kw-mat-queue-ops:v1')
    expect(persisted).toContain('"id":"a"')

    // Simulate a fresh page: memory is gone, only localStorage remains.
    resetMatQueueForTests()
    localStorage.setItem('kw-mat-queue-ops:v1', persisted!)
    expect((await matQueueStore.list('bp02')).map((op) => op.id)).toEqual(['a'])
  })

  it('ignores corrupt or non-array stored data instead of throwing', async () => {
    localStorage.setItem('kw-mat-queue-ops:v1', '{not json')
    await expect(matQueueStore.list('bp02')).resolves.toEqual([])

    localStorage.setItem('kw-mat-queue-ops:v1', '{"id":"a"}')
    await expect(matQueueStore.list('bp02')).resolves.toEqual([])

    await matQueueStore.put(cellOp('a', 'bp02', '2026-12-01T00:00:00Z'))
    expect((await matQueueStore.list('bp02')).map((op) => op.id)).toEqual(['a'])
  })

  it('keeps every queued edit when localStorage rejects a write (quota / private mode)', async () => {
    await matQueueStore.put(cellOp('a', 'bp02', '2026-12-01T00:00:00Z'))

    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError')
    })
    await matQueueStore.put(cellOp('b', 'bp02', '2026-12-01T00:00:01Z'))
    await matQueueStore.put(cellOp('c', 'bp02', '2026-12-01T00:00:02Z'))

    // The edits that only reached memory must still be visible and must not be lost by a later write.
    expect((await matQueueStore.list('bp02')).map((op) => op.id)).toEqual(['a', 'b', 'c'])
    await matQueueStore.remove('a')
    expect((await matQueueStore.list('bp02')).map((op) => op.id)).toEqual(['b', 'c'])

    // Once storage accepts writes again, the full queue is persisted.
    setItem.mockRestore()
    await matQueueStore.put(cellOp('d', 'bp02', '2026-12-01T00:00:03Z'))
    const stored = JSON.parse(localStorage.getItem('kw-mat-queue-ops:v1')!) as QueuedMatOp[]
    expect(stored.map((op) => op.id).sort()).toEqual(['b', 'c', 'd'])
  })

  it('stores, reads and removes photo blobs', async () => {
    const entry = {
      id: 'blob-1', itemId: 'item-1', set: 'image' as const, blob: new Blob(['x']),
      contentType: 'image/jpeg', ext: 'jpg', createdAt: '2026-12-01T00:00:00Z',
    }
    expect(await matQueueStore.getBlob('blob-1')).toBeNull()
    await matQueueStore.putBlob(entry)
    expect(await matQueueStore.getBlob('blob-1')).toBe(entry)
    await matQueueStore.removeBlob('blob-1')
    expect(await matQueueStore.getBlob('blob-1')).toBeNull()
  })
})

describe('createQueueOpId', () => {
  it('produces unique ids that sort in creation order', () => {
    const ids = Array.from({ length: 50 }, () => createQueueOpId())
    expect(new Set(ids).size).toBe(ids.length)
    expect([...ids].sort()).toEqual(ids)
  })
})

describe('isOfflineOrNetworkError', () => {
  it('treats any error as offline when the browser reports no connection', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    expect(isOfflineOrNetworkError(new Error('permission denied'))).toBe(true)
    expect(isOfflineOrNetworkError(null)).toBe(true)
  })

  it('recognises browser fetch failures while online', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    expect(isOfflineOrNetworkError(new TypeError('Failed to fetch'))).toBe(true)
    expect(isOfflineOrNetworkError(new TypeError('Load failed'))).toBe(true)
    expect(isOfflineOrNetworkError(new Error('NetworkError when attempting to fetch resource.'))).toBe(true)
    expect(isOfflineOrNetworkError(new Error('net::ERR_INTERNET_DISCONNECTED'))).toBe(true)
  })

  it('does not treat server or validation errors as network errors, so they roll back', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    expect(isOfflineOrNetworkError(new Error('new row violates row-level security policy'))).toBe(false)
    expect(isOfflineOrNetworkError(new TypeError('Cannot read properties of undefined'))).toBe(false)
    expect(isOfflineOrNetworkError({ message: 'Failed to fetch' })).toBe(false)
    expect(isOfflineOrNetworkError('Failed to fetch')).toBe(false)
  })
})

describe('hasLocalMatRef', () => {
  it('detects offline photo refs in image or sample lists only', () => {
    expect(hasLocalMatRef({ image: ['https://x/a.jpg', 'local-mat:abc'] })).toBe(true)
    expect(hasLocalMatRef({ sample: ['local-mat:abc'] })).toBe(true)
    expect(hasLocalMatRef({ image: ['mat/abc.jpg'], sample: [] })).toBe(false)
    expect(hasLocalMatRef({ remark: 'local-mat:abc' } as never)).toBe(false)
    expect(hasLocalMatRef({})).toBe(false)
  })
})
