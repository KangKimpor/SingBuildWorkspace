import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAccount } from '@/data/sync'
import { initializeSupabase } from '@/lib/supabase'
import { deleteMatImages, resetImageCacheForTests, uploadMatImage, useMatImageSrc } from './images'

vi.mock('@/lib/supabase', () => ({
  supabase: null,
  initializeSupabase: vi.fn(),
  hasStoredSession: vi.fn(() => false),
}))

const createSignedUrls = vi.fn()
const upload = vi.fn()
const remove = vi.fn()

beforeEach(() => {
  sessionStorage.clear()
  useAccount.setState({ session: { user: { id: 'user-1' } } as never, ready: true, error: '', recovering: false, realtimeScope: '' })
  resetImageCacheForTests(true)
  createSignedUrls.mockReset()
  upload.mockReset()
  remove.mockReset()
  vi.mocked(initializeSupabase).mockResolvedValue({
    storage: {
      from: () => ({ createSignedUrls, upload, remove }),
    },
  } as never)
})

afterEach(() => {
  resetImageCacheForTests(true)
  sessionStorage.clear()
  vi.restoreAllMocks()
})

describe('mat signed URL cache and object URL cleanup', () => {
  it('persists signed Storage URLs across reloads in sessionStorage with 6h signing TTL', async () => {
    const ref = 'storage:item-1/image/a.webp'
    createSignedUrls.mockResolvedValue({
      data: [{ path: 'item-1/image/a.webp', signedUrl: 'https://storage.test/signed-a', error: null }],
      error: null,
    })

    const first = renderHook(() => useMatImageSrc(ref))
    await waitFor(() => expect(first.result.current).toBe('https://storage.test/signed-a'))
    expect(createSignedUrls).toHaveBeenCalledExactlyOnceWith(['item-1/image/a.webp'], 21600)
    first.unmount()

    // Simulate a page reload: drop in-memory Map while keeping sessionStorage intact.
    resetImageCacheForTests(false)
    createSignedUrls.mockClear()

    const second = renderHook(() => useMatImageSrc(ref))
    // Returned synchronously from sessionStorage with zero Storage RPC.
    expect(second.result.current).toBe('https://storage.test/signed-a')
    expect(createSignedUrls).not.toHaveBeenCalled()
    second.unmount()
  })

  it('prunes expired sessionStorage entries and clears persisted URLs on sign-out', async () => {
    const expiredRef = 'storage:item-1/image/expired.webp'
    const liveRef = 'storage:item-1/image/live.webp'
    sessionStorage.setItem('kw-mat-signed-urls:v1', JSON.stringify({
      [expiredRef]: { url: 'https://storage.test/old', expiresAt: Date.now() - 1000 },
      [liveRef]: { url: 'https://storage.test/live', expiresAt: Date.now() + 60_000 },
    }))
    resetImageCacheForTests(false)

    const liveHook = renderHook(() => useMatImageSrc(liveRef))
    expect(liveHook.result.current).toBe('https://storage.test/live')
    const persisted = JSON.parse(sessionStorage.getItem('kw-mat-signed-urls:v1') ?? '{}')
    expect(persisted[expiredRef]).toBeUndefined()
    expect(persisted[liveRef]?.url).toBe('https://storage.test/live')
    liveHook.unmount()

    // Sign out clears both memory and sessionStorage.
    useAccount.setState({ session: null })
    expect(sessionStorage.getItem('kw-mat-signed-urls:v1')).toBeNull()
  })

  it('uploads with immutable cacheControl, keeps blob URLs out of sessionStorage, and revokes them on delete', async () => {
    upload.mockResolvedValue({ error: null })
    remove.mockResolvedValue({ error: null })
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-upload-1')
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    const file = new File([new Uint8Array([1, 2, 3])], 'photo.webp', { type: 'image/webp' })
    const ref = await uploadMatImage('item-1', 'image', file)
    expect(upload).toHaveBeenCalledWith(
      expect.stringMatching(/^item-1\/image\/.*\.webp$/),
      expect.any(Blob),
      expect.objectContaining({ contentType: 'image/webp', cacheControl: '31536000' }),
    )
    expect(createUrl).toHaveBeenCalledTimes(1)
    expect(sessionStorage.getItem('kw-mat-signed-urls:v1')).toBeNull()

    const hook = renderHook(() => useMatImageSrc(ref))
    expect(hook.result.current).toBe('blob:mock-upload-1')
    hook.unmount()

    await deleteMatImages([ref])
    expect(revokeUrl).toHaveBeenCalledExactlyOnceWith('blob:mock-upload-1')
  })

  it('defers Storage signing when enabled is false (offscreen Board cards)', async () => {
    const ref = 'storage:item-2/image/offscreen.webp'
    createSignedUrls.mockResolvedValue({
      data: [{ path: 'item-2/image/offscreen.webp', signedUrl: 'https://storage.test/signed-off', error: null }],
      error: null,
    })

    const { result, rerender } = renderHook(({ enabled }) => useMatImageSrc(ref, enabled), {
      initialProps: { enabled: false },
    })
    await new Promise((r) => setTimeout(r, 40))
    expect(result.current).toBeNull()
    expect(createSignedUrls).not.toHaveBeenCalled()

    rerender({ enabled: true })
    await waitFor(() => expect(result.current).toBe('https://storage.test/signed-off'))
    expect(createSignedUrls).toHaveBeenCalledTimes(1)
  })
})
