import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAccount } from '@/data/account'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', () => ({
  supabase: { rpc },
}))

import {
  captureClientError,
  clearClientErrors,
  formatErrorReport,
  getClientErrors,
  installGlobalErrorReporting,
  resetErrorReportingForTests,
} from './errorReporting'

beforeEach(() => {
  localStorage.clear()
  rpc.mockReset()
  rpc.mockResolvedValue({ error: null })
  useAccount.setState({ session: { user: { id: 'u1', email: 'staff@singbuild.com' } } as never, ready: true, error: '', recovering: false, realtimeScope: '' })
  resetErrorReportingForTests()
})

afterEach(() => {
  resetErrorReportingForTests()
  vi.restoreAllMocks()
})

describe('errorReporting', () => {
  it('captures errors locally, strips query strings from route, and formats readable reports', () => {
    history.pushState(null, '', '/projects-progress/nbc-bp03/materials?token=secret')
    const rec = captureClientError({
      kind: 'react',
      error: new Error('Render boom'),
      componentStack: 'at MaterialRow',
    })
    expect(rec).not.toBeNull()
    expect(rec!.route).toBe('/projects-progress/nbc-bp03/materials')
    expect(rec!.message).toBe('Render boom')
    expect(getClientErrors()).toHaveLength(1)
    expect(formatErrorReport(rec)).toContain('Render boom')
    expect(formatErrorReport(rec)).toContain('at MaterialRow')
    expect(rpc).toHaveBeenCalledWith('kw_report_client_error', expect.objectContaining({
      p_kind: 'react',
      p_message: 'Render boom',
      p_route: '/projects-progress/nbc-bp03/materials',
    }))
  })

  it('deduplicates rapid identical errors and ignores ResizeObserver and chunk load noise', () => {
    expect(captureClientError({ kind: 'error', error: new Error('ResizeObserver loop limit exceeded') })).toBeNull()
    expect(captureClientError({ kind: 'error', error: new Error('Failed to fetch dynamically imported module') })).toBeNull()

    const first = captureClientError({ kind: 'error', error: new Error('Duplicate failure') })
    const second = captureClientError({ kind: 'error', error: new Error('Duplicate failure') })
    expect(first).not.toBeNull()
    expect(second).toBeNull()
    expect(getClientErrors()).toHaveLength(1)
  })

  it('caps the local ring buffer at 30 errors and stops remote RPC after 5 reports per session', () => {
    for (let i = 0; i < 35; i++) {
      captureClientError({ kind: 'error', error: new Error(`Failure #${i}`) })
    }
    expect(getClientErrors()).toHaveLength(30)
    expect(getClientErrors()[0]?.message).toBe('Failure #34')
    expect(rpc).toHaveBeenCalledTimes(5)
    clearClientErrors()
    expect(getClientErrors()).toHaveLength(0)
  })

  it('disables remote reporting for the rest of the session if the RPC is not deployed yet (42883)', async () => {
    rpc.mockResolvedValueOnce({ error: { code: '42883', message: 'function does not exist' } })
    captureClientError({ kind: 'error', error: new Error('First error') })
    await Promise.resolve()
    await Promise.resolve()
    captureClientError({ kind: 'error', error: new Error('Second error') })
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('captures global error events via installGlobalErrorReporting', () => {
    const cleanup = installGlobalErrorReporting()
    try {
      window.dispatchEvent(new ErrorEvent('error', { error: new Error('Uncaught click error'), message: 'Uncaught click error' }))
      expect(getClientErrors()[0]?.message).toBe('Uncaught click error')
    } finally {
      cleanup()
    }
  })
})
