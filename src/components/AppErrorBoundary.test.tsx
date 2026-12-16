import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AppErrorBoundary } from './AppErrorBoundary'
import { getClientErrors, resetErrorReportingForTests } from '@/lib/errorReporting'

const downloadWorkspaceBackup = vi.hoisted(() => vi.fn(() => true))
vi.mock('@/data/backup', () => ({
  downloadWorkspaceBackup,
}))

function Boom(): never {
  throw new Error('Unexpected widget crash')
}

beforeEach(() => {
  resetErrorReportingForTests()
  downloadWorkspaceBackup.mockClear()
})

afterEach(() => {
  resetErrorReportingForTests()
  vi.restoreAllMocks()
})

test('AppErrorBoundary catches render errors, records diagnostics, and offers backup & copy recovery', async () => {
  const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

  render(
    <AppErrorBoundary>
      <Boom />
    </AppErrorBoundary>,
  )

  expect(screen.getByRole('alert')).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument()
  expect(screen.getByText('Unexpected widget crash')).toBeInTheDocument()
  expect(getClientErrors()[0]?.message).toBe('Unexpected widget crash')

  fireEvent.click(screen.getByRole('button', { name: 'Download backup' }))
  expect(downloadWorkspaceBackup).toHaveBeenCalledTimes(1)
  expect(screen.getByText('Workspace backup downloaded.')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Copy error details' }))
  expect(await screen.findByRole('button', { name: 'Details copied' })).toBeInTheDocument()
  expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Unexpected widget crash'))

  consoleSpy.mockRestore()
})
