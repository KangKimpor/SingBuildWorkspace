import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { exportToWorkbook } from './workbookExport'
import type { MatState } from './store'
import { WorkbookExportDialog } from './WorkbookExportDialog'

vi.mock('./workbookExport', () => ({ exportToWorkbook: vi.fn(), updatedName: (name: string) => name.replace('.xlsx', '_10_12_26.xlsx') }))

const WEEK = '2026-12-06'
const state: MatState = {
  week: WEEK, syncedAt: `${WEEK}T03:00:00.000Z`, remarks: {}, remarkBy: {}, log: [], people: {},
  items: [{ id: 'x1', package: 'bp04', sheet: 'id', pos: 1, kind: 'item', data: { cols: { code: 'XX-01' }, cells: {} }, edits: {}, updatedAt: `${WEEK}T03:00:00.000Z` }],
}

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:test')
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

const choose = () => fireEvent.change(screen.getByLabelText('BP04 workbook to update'), { target: { files: [new File(['xlsx'], 'BP04 Material.xlsx')] } })

test('the export sheet names the package and week, and exports only once a workbook is chosen', async () => {
  vi.mocked(exportToWorkbook).mockReturnValue({ bytes: new Uint8Array([1]), cells: 3, materials: 2, notFound: ['XX-09'], photos: 0 } as unknown as ReturnType<typeof exportToWorkbook>)
  const onDone = vi.fn(), onClose = vi.fn()
  render(<WorkbookExportDialog pkg="bp04" state={state} onDone={onDone} onClose={onClose}/>)
  expect(screen.getByRole('dialog', { name: 'Export to workbook' })).toBeVisible()
  expect(screen.getByText('Writes this week’s changes into your workbook.')).toBeVisible()
  expect(screen.getByText('BP04 · ID and MEP Material')).toBeVisible()
  expect(screen.getByText(/^6 – 12 Dec/)).toBeVisible()
  expect(screen.getByText(/No materials changed this week/)).toBeVisible()
  expect(screen.queryByText(/Photos stay in the app/)).toBeNull()
  const exportButton = screen.getByRole('button', { name: 'Export XLSX' })
  expect(exportButton).toBeDisabled()
  choose()
  expect(screen.getByText('BP04 Material.xlsx')).toBeVisible()
  fireEvent.click(exportButton)
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(exportToWorkbook).toHaveBeenCalledWith(expect.any(Uint8Array), 'bp04', state.items, state.remarks, WEEK, '2026-11-29')
  expect(onDone).toHaveBeenCalledWith({ text: 'Saved BP04 Material_10_12_26.xlsx: 3 cells updated on 2 materials. 1 material is not in this workbook.', tone: 'success', detail: ['XX-09'] })
})

test('a workbook that cannot be read keeps the sheet open with the reason', async () => {
  vi.mocked(exportToWorkbook).mockImplementation(() => { throw new Error('This file is not an Excel workbook (.xlsx).') })
  const onDone = vi.fn(), onClose = vi.fn()
  render(<WorkbookExportDialog pkg="bp04" state={state} onDone={onDone} onClose={onClose}/>)
  choose()
  fireEvent.click(screen.getByRole('button', { name: 'Export XLSX' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('This file is not an Excel workbook (.xlsx).')
  expect(onClose).not.toHaveBeenCalled()
  expect(onDone).not.toHaveBeenCalled()
})
