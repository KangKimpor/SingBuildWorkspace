import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useSearchParams } from 'react-router-dom'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { changedCells } from './changes'
import type { OnCell } from './MatCells'
import { MatTable } from './MatTable'
import { PHONE_QUERY } from '@/shell/usePhone'
import { fetchAccess, fetchPackage, saveCell, saveFields, saveRemark } from './api'
import type { MatPackage } from './api'
import { deleteMatImages, uploadMatImage } from './images'
import { cache, resetMatCacheForTests } from './store'
import type { MatItem, Pkg } from './types'
import MaterialTracker from './MaterialTracker'

vi.mock('./api', () => ({
  cachedAccess: vi.fn(() => null), fetchAccess: vi.fn(), fetchPackage: vi.fn(), saveCell: vi.fn(), saveFields: vi.fn(), saveRemark: vi.fn(),
  revertLogEntry: vi.fn(), resetSheetWeek: vi.fn(), resetItemWeekApi: vi.fn(), createMatItem: vi.fn(), createMatSection: vi.fn(),
}))
vi.mock('./images', () => ({
  MAX_IMAGES_PER_SET: 10,
  isStorageRef: (ref: string) => ref.startsWith('storage:'),
  isLocalMatRef: (ref: string) => ref.startsWith('local-mat:'),
  uploadMatImage: vi.fn(),
  deleteMatImages: vi.fn(),
  useMatImageSrc: (ref: string) => (ref.startsWith('storage:') ? `https://signed.test/${ref.slice(8)}` : `/mat/${ref}`),
}))

// The reporting week of Sunday 15 November 2026; "Last week" starts on the 8th, "2 weeks ago" the 1st.
const WEEK = '2026-11-15'
const LAST = '2026-11-08'
const BEFORE = '2026-11-01'
const NOW = '2026-11-15T03:00:00.000Z'

const section = (id: string, pos: number, label: string, nest: { end?: number; level?: number } = {}): MatItem => ({
  id, package: 'bp03', sheet: 'id', pos, kind: 'section', data: { cols: { description: label }, cells: {}, ...nest }, edits: {}, updatedAt: NOW,
})
const material = (id: string, pos: number, code: string, po: number, over: Partial<MatItem> = {}): MatItem => ({
  id, package: 'bp03', sheet: 'id', pos, kind: 'item',
  data: {
    cols: { no: pos, code, description: `Sample panel ${code}`, pic: 'Dara', msStatus: 'Approved', msPlan: '2025-10-07' },
    cells: {
      total: { v: 10 }, po: { v: po }, shd: { v: 0 }, onsite: { v: 0 }, remaining: { f: 'totalMinusOnsite' },
      notYetPo: { f: 'notYetPo' }, placed: { f: 'placedPoOverTotal' }, production: { v: 0 }, waiting: { f: 'waiting' },
      shipping: { v: 0 }, arrived: { f: 'arrived' },
    },
  },
  edits: {}, updatedAt: NOW, ...over,
})

function load(items: MatItem[] = [section('s1', 1, 'Wall Finishing'), material('x1', 2, 'XX-01', 4), material('x2', 3, 'XX-02', 8)]): MatPackage {
  return {
    week: WEEK, now: NOW, items, log: [], people: {},
    remarks: [
      { itemId: 'x1', team: 'pm', weekStart: LAST, body: 'Waiting for supplier quote' },
      { itemId: 'x1', team: 'pm', weekStart: WEEK, body: 'Quote received' },
      { itemId: 'x1', team: 'purchase', weekStart: BEFORE, body: 'Budget checked' },
      { itemId: 'x1', team: 'purchase', weekStart: LAST, body: 'Lead time 3 weeks' },
    ],
  }
}

beforeEach(() => {
  resetMatCacheForTests()
  // jsdom has no layout; give scroll containers a viewport size so @tanstack/react-virtual renders rows.
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 800 })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 1200 })
  vi.spyOn(cache, 'read').mockResolvedValue(null)
  vi.spyOn(cache, 'write').mockResolvedValue()
  vi.mocked(fetchAccess).mockResolvedValue(true)
  vi.mocked(fetchPackage).mockResolvedValue(load())
  vi.mocked(saveCell).mockResolvedValue({})
  vi.mocked(saveFields).mockResolvedValue({})
  vi.mocked(saveRemark).mockResolvedValue({ week: WEEK })
  vi.mocked(uploadMatImage).mockResolvedValue('storage:x1/image/new.webp')
  vi.mocked(deleteMatImages).mockResolvedValue()
})
afterEach(() => {
  resetMatCacheForTests()
  vi.restoreAllMocks()
  for (const fn of [fetchAccess, fetchPackage, saveCell, saveFields, saveRemark, uploadMatImage, deleteMatImages]) vi.mocked(fn).mockReset()
})

/** The package comes from the project the tab belongs to; here from `?p=`. */
function Tab() {
  const [params] = useSearchParams()
  return <MaterialTracker pkg={(params.get('p') ?? 'bp03') as Pkg} />
}

/** The workbook table is the Sheet view; List and Board have their own tests (MatItems.test.tsx). */
function open(path = '/admin?v=sheet') {
  return render(<MemoryRouter initialEntries={[path]}><Tab /></MemoryRouter>)
}
async function openList(path?: string) {
  open(path)
  await screen.findByText('Sample panel XX-01')
}
const field = (name: string) => screen.getByRole('textbox', { name }) as HTMLInputElement
const cellButton = (name: string) => screen.getByRole('button', { name })
function activate(name: string) {
  fireEvent.click(cellButton(name))
  return field(name)
}
function activateSelect(name: string) {
  fireEvent.click(cellButton(name))
  return screen.getByRole('combobox', { name }) as HTMLSelectElement
}

test('a visitor without access sees Not found and nothing is loaded', async () => {
  vi.mocked(fetchAccess).mockResolvedValue(false)
  open()
  expect(await screen.findByRole('heading', { name: 'Not found' })).toBeInTheDocument()
  expect(fetchPackage).not.toHaveBeenCalled()
})

test('a signed-out visit, where the access check fails, sees Not found and nothing is loaded', async () => {
  vi.mocked(fetchAccess).mockRejectedValue(new Error('Sign in to continue.'))
  open()
  expect(await screen.findByRole('heading', { name: 'Not found' })).toBeInTheDocument()
  expect(fetchPackage).not.toHaveBeenCalled()
})

test('a phone opens the mobile Material List with status updates, photo capture, and notes', async () => {
  const matchMedia = window.matchMedia
  window.matchMedia = ((query: string) => ({ ...matchMedia(query), matches: query === PHONE_QUERY })) as typeof window.matchMedia
  try {
    open('/admin')
    const row = await screen.findByRole('button', { name: /XX-01/ })
    expect(row).toBeInTheDocument()
    expect(fetchPackage).toHaveBeenCalledWith('bp03', null, null)

    fireEvent.click(row)
    const sheet = await screen.findByRole('dialog')
    const subSelect = within(sheet).getByRole('combobox', { name: 'Submission status' })
    fireEvent.click(subSelect)
    fireEvent.click(await screen.findByRole('option', { name: 'Under review' }))
    await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', expect.objectContaining({ msStatus: 'Under Review' })))

    const photoInput = within(sheet).getByLabelText('Take submission photos')
    const file = new File([new Uint8Array([1, 2, 3])], 'site.webp', { type: 'image/webp' })
    fireEvent.change(photoInput, { target: { files: [file] } })
    await waitFor(() => expect(uploadMatImage).toHaveBeenCalledWith('x1', 'image', file))
    await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', expect.objectContaining({ image: ['storage:x1/image/new.webp'] })))

    const noteBox = within(sheet).getByRole('textbox')
    fireEvent.change(noteBox, { target: { value: 'Delivered sample on site' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Save note' }))
    await waitFor(() => expect(saveRemark).toHaveBeenCalledWith('x1', 'pm', 'Delivered sample on site'))
  } finally {
    window.matchMedia = matchMedia
  }
})

test('an item shows last week as text and this week in a click-to-edit cell, and no controls mount at rest', async () => {
  await openList()
  expect(screen.getByRole('heading', { name: 'Material list' })).toBeInTheDocument()
  expect(fetchPackage).toHaveBeenCalledWith('bp03', null, null)
  const last = screen.getByText('Waiting for supplier quote')
  expect(last.closest('textarea, input')).toBeNull()
  expect(cellButton('XX-01 PM Notes This week')).toHaveTextContent('Quote received')
  expect(cellButton('XX-01 Procurement This week remark')).toHaveTextContent('')
  expect(screen.getByText('Budget checked')).toBeInTheDocument()
  expect(screen.getByText('Lead time 3 weeks')).toBeInTheDocument()
  // ISO dates read as day, month and year inside the idle cell button.
  expect(cellButton('XX-01 Material Submission Plan Submit')).toHaveTextContent('7 Oct 2025')
  expect(document.querySelectorAll('.mat-table input, .mat-table select, .mat-table textarea')).toHaveLength(0)
})

test('the package comes from the project and the sheet from the query string', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(load([{ ...material('m1', 1, 'MP-01', 4), package: 'bp04', sheet: 'mep' }]))
  open('/admin?v=sheet&p=bp04&s=mep')
  expect(await screen.findByText('Sample panel MP-01')).toBeInTheDocument()
  expect(fetchPackage).toHaveBeenCalledWith('bp04', null, null)
  // Each project has its own list, so there is no package picker.
  expect(screen.queryByRole('button', { name: 'BP03' })).toBeNull()
  expect(screen.getByRole('button', { name: 'MEP Material' })).toHaveAttribute('aria-current', 'page')
  // The workbook's note sheets are not offered as tabs.
  expect(screen.queryByRole('button', { name: 'Review' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Change Log' })).toBeNull()
})

test('BP02 has no MEP sheet, so its picker holds ID Material alone, as on the other projects (D-132)', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(load([{ ...material('m2', 1, 'ST-01', 4), package: 'bp02' }]))
  open('/admin?v=sheet&p=bp02&s=mep')
  expect(await screen.findByText('Sample panel ST-01')).toBeInTheDocument()
  expect(fetchPackage).toHaveBeenCalledWith('bp02', null, null)
  expect(screen.getByRole('button', { name: 'ID Material' })).toHaveAttribute('aria-current', 'page')
  expect(screen.queryByRole('button', { name: 'MEP Material' })).toBeNull()
})

test('typing a remark and leaving the field saves it for that team', async () => {
  await openList()
  const remark = activate('XX-01 PM Notes This week')
  fireEvent.change(remark, { target: { value: 'Quote approved' } })
  fireEvent.blur(remark)
  await waitFor(() => expect(saveRemark).toHaveBeenCalled())
  expect(saveRemark).toHaveBeenCalledExactlyOnceWith('x1', 'pm', 'Quote approved')
  expect(cellButton('XX-01 PM Notes This week')).toHaveTextContent('Quote approved')
})

const pctCell = (name: string) => cellButton(name)

test('typing in PO by Purchase saves the quantity and derived percentages follow', async () => {
  await openList()
  expect(screen.queryByRole('columnheader', { name: 'Not Yet PO' })).toBeNull()
  expect(screen.queryByLabelText(/Not Yet PO/)).toBeNull()
  expect(pctCell('XX-01 Placed Order')).toHaveTextContent('40%')
  const po = activate('XX-01 PO by Purchase')
  fireEvent.change(po, { target: { value: '10' } })
  fireEvent.keyDown(po, { key: 'Enter' })
  await waitFor(() => expect(saveCell).toHaveBeenCalled())
  expect(saveCell).toHaveBeenCalledExactlyOnceWith('x1', 'po', 10)
  expect(cellButton('XX-01 PO by Purchase')).toHaveTextContent('10')
  expect(screen.queryByLabelText(/Not Yet PO/)).toBeNull()
  expect(pctCell('XX-01 Placed Order')).toHaveTextContent('100%')
})

test('Escape puts back the stored value without saving', async () => {
  await openList()
  const po = activate('XX-01 PO by Purchase')
  fireEvent.change(po, { target: { value: '9' } })
  fireEvent.keyDown(po, { key: 'Escape' })
  expect(cellButton('XX-01 PO by Purchase')).toHaveTextContent('4')
  expect(saveCell).not.toHaveBeenCalled()
  expect(pctCell('XX-01 Placed Order')).toHaveTextContent('40%')
})

test('Undo change clears the override and Redo change restores it through saveCell, until another edit is made', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(load([material('x1', 1, 'XX-01', 4, { edits: { remaining: 3 } })]))
  await openList()
  expect(cellButton('XX-01 Remaining')).toHaveTextContent('3')
  const input = activate('XX-01 Remaining')
  expect(input).toHaveValue('3')

  // Undo clears the override and offers Redo in the same spot.
  fireEvent.click(screen.getByRole('button', { name: 'Undo change' }))
  await waitFor(() => expect(saveCell).toHaveBeenLastCalledWith('x1', 'remaining', null))
  expect(input).toHaveValue('10')
  expect(screen.queryByRole('button', { name: 'Undo change' })).toBeNull()
  const redoBtn = screen.getByRole('button', { name: 'Redo change' })

  // Redo restores the undone override through the normal save path.
  fireEvent.click(redoBtn)
  await waitFor(() => expect(saveCell).toHaveBeenLastCalledWith('x1', 'remaining', 3))
  expect(input).toHaveValue('3')
  expect(screen.getByRole('button', { name: 'Undo change' })).toBeInTheDocument()

  // Keyboard shortcuts Ctrl+Z and Ctrl+Shift+Z undo and redo while the editor is focused.
  fireEvent.keyDown(input, { key: 'z', ctrlKey: true })
  await waitFor(() => expect(saveCell).toHaveBeenLastCalledWith('x1', 'remaining', null))
  expect(input).toHaveValue('10')
  fireEvent.keyDown(input, { key: 'z', ctrlKey: true, shiftKey: true })
  await waitFor(() => expect(saveCell).toHaveBeenLastCalledWith('x1', 'remaining', 3))
  expect(input).toHaveValue('3')

  // Closing and reopening after Undo still offers Redo, until another edit is committed.
  fireEvent.click(screen.getByRole('button', { name: 'Undo change' }))
  await waitFor(() => expect(saveCell).toHaveBeenLastCalledWith('x1', 'remaining', null))
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(cellButton('XX-01 Remaining')).toHaveTextContent('10')

  const reopened = activate('XX-01 Remaining')
  expect(screen.getByRole('button', { name: 'Redo change' })).toBeInTheDocument()
  fireEvent.change(reopened, { target: { value: '7' } })
  fireEvent.keyDown(reopened, { key: 'Enter' })
  await waitFor(() => expect(saveCell).toHaveBeenLastCalledWith('x1', 'remaining', 7))
  activate('XX-01 Remaining')
  expect(screen.queryByRole('button', { name: 'Redo change' })).toBeNull()
})

test('a failed save keeps the typed text, marks the cell invalid and offers Retry', async () => {
  vi.mocked(saveCell).mockRejectedValueOnce(new Error('Network down'))
  await openList()
  const po = activate('XX-01 PO by Purchase')
  fireEvent.change(po, { target: { value: '10' } })
  fireEvent.blur(po)
  const retry = await screen.findByRole('button', { name: 'Retry XX-01 PO by Purchase' })
  expect(cellButton('XX-01 PO by Purchase')).toHaveTextContent('10')
  expect(cellButton('XX-01 PO by Purchase')).toHaveAttribute('data-invalid', 'true')
  expect(screen.getByText('Could not save')).toBeInTheDocument()
  fireEvent.click(retry)
  await waitFor(() => expect(cellButton('XX-01 PO by Purchase')).toHaveTextContent('10'))
  expect(saveCell).toHaveBeenLastCalledWith('x1', 'po', 10)
  expect(cellButton('XX-01 PO by Purchase')).not.toHaveAttribute('data-invalid')
  expect(pctCell('XX-01 Placed Order')).toHaveTextContent('100%')
  expect(screen.queryByLabelText(/Not Yet PO/)).toBeNull()
  // Only a failed save is shown; it clears once the retry saves, and "Saved" is never shown (D-71).
  await waitFor(() => expect(screen.queryByText('Could not save')).toBeNull())
  expect(screen.queryByText('Saved')).toBeNull()
})

test('a section row shows the average Placed Order of its items, and there is no sheet-average row', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(load([
    section('s1', 1, 'Wall Finishing'), material('x1', 2, 'XX-01', 4), material('x2', 3, 'XX-02', 8),
    section('s2', 4, 'Floor Finishing'), material('x3', 5, 'XX-03', 10),
  ]))
  await openList()
  // Placed Order is the first percentage column (Not Yet PO is not shown).
  const placedOf = (name: RegExp) => within(screen.getByRole('row', { name })).getAllByText(/%$/)[0]
  expect(placedOf(/Wall Finishing/)).toHaveTextContent('60%')
  expect(placedOf(/Floor Finishing/)).toHaveTextContent('100%')
  expect(screen.queryByRole('row', { name: /Sheet average/ })).toBeNull()
})

test('a parent section averages the items of its nested sections, and collapsing it hides them all', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(load([
    section('p', 1, 'Finishes', { end: 5, level: 0 }), material('x1', 2, 'XX-01', 4),
    section('c', 3, 'Wall Finishing', { end: 5, level: 1 }), material('x2', 4, 'XX-02', 8), material('x3', 5, 'XX-03', 10),
    section('n', 6, 'Doors', { end: 7, level: 0 }), material('x4', 7, 'XX-04', 2),
  ]))
  await openList()
  const placedOf = (name: RegExp) => within(screen.getByRole('row', { name })).getAllByText(/%$/)[0]
  expect(placedOf(/Finishes/)).toHaveTextContent('73.3%')
  expect(placedOf(/Wall Finishing/)).toHaveTextContent('90%')
  fireEvent.click(screen.getByRole('button', { name: 'Collapse Finishes' }))
  expect(screen.queryByRole('button', { name: 'Collapse Wall Finishing' })).toBeNull()
  for (const code of ['XX-01', 'XX-02', 'XX-03']) expect(screen.queryByText(`Sample panel ${code}`)).toBeNull()
  expect(screen.getByText('Sample panel XX-04')).toBeInTheDocument()
})

test('collapsing a section hides its items', async () => {
  await openList()
  fireEvent.click(screen.getByRole('button', { name: 'Collapse Wall Finishing' }))
  expect(screen.queryByText('Sample panel XX-01')).toBeNull()
  expect(screen.getByRole('button', { name: 'Expand Wall Finishing' })).toHaveAttribute('aria-expanded', 'false')
  fireEvent.click(screen.getByRole('button', { name: 'Expand Wall Finishing' }))
  expect(screen.getByText('Sample panel XX-01')).toBeInTheDocument()
})

test('search keeps the matching materials and their section', async () => {
  await openList()
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search material' }), { target: { value: 'xx-02' } })
  await waitFor(() => expect(screen.queryByText('Sample panel XX-01')).toBeNull())
  expect(screen.getByText('Sample panel XX-02')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Collapse Wall Finishing' })).toBeInTheDocument()
})

test('the key bar counts the materials and follows the search', async () => {
  await openList()
  expect(screen.getByText('2 materials')).toBeInTheDocument()
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search material' }), { target: { value: 'xx-02' } })
  await waitFor(() => expect(screen.getByText('1 material of 2')).toBeInTheDocument())
})

test('no match keeps the table frame, the zero count and the legend', async () => {
  await openList()
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search material' }), { target: { value: 'zzz' } })
  expect(await screen.findByText(/No materials match these filters/)).toBeInTheDocument()
  expect(screen.getByText('0 materials of 2')).toBeInTheDocument()
  expect(document.querySelector('.mat-empty-scroll')).not.toBeNull()
  expect(screen.getByRole('list', { name: 'Legend' })).toBeInTheDocument()
  // The toolbar hides its own "Clear filters"; the one inside the frame does the work.
  expect(screen.getAllByRole('button', { name: 'Clear filters' })).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
  expect(await screen.findByText('Sample panel XX-01')).toBeInTheDocument()
})

test('the "/" key focuses the search box without typing into it', async () => {
  await openList()
  const search = screen.getByRole('searchbox', { name: 'Search material' })
  fireEvent.keyDown(document.body, { key: '/' })
  expect(search).toHaveFocus()
  expect(search).toHaveValue('')
})

test('Expand sets full-screen mode, saves quietly, and Collapse restores layout', async () => {
  await openList()
  fireEvent.click(screen.getByRole('button', { name: 'Expand' }))
  expect(document.querySelector('.mat-page')).toHaveAttribute('data-expanded')
  expect(document.documentElement).toHaveAttribute('data-mat-expanded')
  const unit = activate('XX-01 Quantity Unit')
  fireEvent.change(unit, { target: { value: 'set' } })
  fireEvent.keyDown(unit, { key: 'Enter' })
  await waitFor(() => expect(saveCell).toHaveBeenCalledWith('x1', 'unit', 'set'))
  expect(screen.queryByText('Saved')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Collapse' }))
  expect(document.querySelector('.mat-page')).not.toHaveAttribute('data-expanded')
  expect(document.documentElement).not.toHaveAttribute('data-mat-expanded')
})

test('the section controls collapse every section and expand them again', async () => {
  await openList()
  fireEvent.click(screen.getByRole('button', { name: 'Collapse all sections' }))
  expect(screen.queryByText('Sample panel XX-01')).toBeNull()
  expect(screen.getByRole('button', { name: 'Expand all sections' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Expand all sections' }))
  expect(screen.getByText('Sample panel XX-01')).toBeInTheDocument()
})

test('a picture opens larger in a dialog, and the Image cell has no pencil of its own', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(load([material('x1', 1, 'XX-01', 4, {
    data: { ...material('x1', 1, 'XX-01', 4).data, images: { image: ['a1b2c3.webp'] } },
  })]))
  await openList()
  const thumb = screen.getByRole('img', { name: 'XX-01 Image 1' })
  expect(thumb).toHaveAttribute('src', '/mat/a1b2c3.webp')
  expect(thumb).toHaveAttribute('loading', 'lazy')
  expect(screen.queryByRole('button', { name: 'Edit XX-01 Image' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Edit XX-01 Approved Sample' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'XX-01 Image 1' }))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByRole('img')).toHaveAttribute('src', '/mat/a1b2c3.webp')
})

const changedCell = (name: string) => cellButton(name).closest('td')

test('Changed this week outlines only the cells changed this week and filters to their rows', async () => {
  vi.mocked(fetchPackage).mockResolvedValue({ ...load([
    section('s1', 1, 'Wall Finishing'),
    material('x1', 2, 'XX-01', 4, { changedWeek: WEEK, weekEdits: { unit: 'm2' }, edits: { unit: 'm2', po: 6 } }),
    material('x2', 3, 'XX-02', 8, { changedWeek: LAST, edits: { po: 9 } }),
  ]), remarks: [] })
  await openList()
  // Only PO by Purchase moved this week; the unit was typed last week and the row itself is not outlined.
  expect(changedCell('XX-01 PO by Purchase')).toHaveAttribute('data-changed', 'true')
  expect(changedCell('XX-01 Quantity Unit')).not.toHaveAttribute('data-changed')
  expect(changedCell('XX-01 Total by BOQ')).not.toHaveAttribute('data-changed')
  expect(pctCell('XX-01 Placed Order').closest('td')).not.toHaveAttribute('data-changed')
  expect(screen.getByText('Sample panel XX-01').closest('tr')).not.toHaveAttribute('data-changed')
  expect(changedCell('XX-02 PO by Purchase')).not.toHaveAttribute('data-changed')
  expect(screen.getByRole('button', { name: 'Changed this week' })).toHaveTextContent('1')
  fireEvent.click(screen.getByRole('button', { name: 'Changed this week' }))
  expect(screen.getByText('Sample panel XX-01')).toBeInTheDocument()
  expect(screen.queryByText('Sample panel XX-02')).toBeNull()
  expect(screen.getByText('1 material of 2')).toBeInTheDocument()
})

test('typing a cell back to its value from the start of the week takes the outline off', async () => {
  vi.mocked(fetchPackage).mockResolvedValue({ ...load(), remarks: [] })
  await openList()
  const po = activate('XX-01 PO by Purchase')
  fireEvent.change(po, { target: { value: '7' } })
  fireEvent.keyDown(po, { key: 'Enter' })
  await waitFor(() => expect(changedCell('XX-01 PO by Purchase')).toHaveAttribute('data-changed', 'true'))
  expect(changedCell('XX-01 Total by BOQ')).not.toHaveAttribute('data-changed')
  // Back to the imported 4: the value matches the start of the week again.
  const again = activate('XX-01 PO by Purchase')
  fireEvent.change(again, { target: { value: '4' } })
  fireEvent.keyDown(again, { key: 'Enter' })
  await waitFor(() => expect(saveCell).toHaveBeenLastCalledWith('x1', 'po', 4))
  expect(changedCell('XX-01 PO by Purchase')).not.toHaveAttribute('data-changed')
  expect(screen.getByRole('button', { name: 'Changed this week' })).toHaveTextContent('0')
})

test('Enter saves and moves to the same column one row down; Escape keeps focus on the cell', async () => {
  await openList()
  const po = activate('XX-01 PO by Purchase')
  fireEvent.change(po, { target: { value: '5' } })
  fireEvent.keyDown(po, { key: 'Enter' })
  await waitFor(() => expect(cellButton('XX-02 PO by Purchase')).toHaveFocus())
  const next = activate('XX-02 PO by Purchase')
  fireEvent.keyDown(next, { key: 'Escape' })
  await waitFor(() => expect(cellButton('XX-02 PO by Purchase')).toHaveFocus())
})

test('on a focused cell the arrows move between cells and typing starts editing from that key', async () => {
  await openList()
  const total = cellButton('XX-01 Total by BOQ')
  total.focus()
  fireEvent.keyDown(total, { key: 'ArrowRight' })
  await waitFor(() => expect(cellButton('XX-01 PO by Purchase')).toHaveFocus())
  fireEvent.keyDown(cellButton('XX-01 PO by Purchase'), { key: 'ArrowDown' })
  await waitFor(() => expect(cellButton('XX-02 PO by Purchase')).toHaveFocus())
  fireEvent.keyDown(cellButton('XX-02 PO by Purchase'), { key: '9' })
  const input = screen.getByRole('textbox', { name: 'XX-02 PO by Purchase' })
  expect(input).toHaveValue('9')
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(saveCell).toHaveBeenCalledExactlyOnceWith('x2', 'po', 9))
})

test('the Sheet view has the same handler filter and marks who changed this week (D-131)', async () => {
  const pic = (id: string, pos: number, code: string, name: string) => {
    const m = material(id, pos, code, 4)
    return { ...m, data: { ...m.data, cols: { ...m.data.cols, pic: name } } }
  }
  vi.mocked(fetchPackage).mockResolvedValue(load([section('s1', 1, 'Wall Finishing'), pic('x1', 2, 'XX-01', 'Sitha'), pic('x2', 3, 'XX-02', 'Tola')]))
  await openList()
  const control = screen.getByRole('combobox', { name: 'Assigned handler' })
  expect(control).toHaveTextContent('All handlers')
  fireEvent.click(screen.getByRole('button', { name: /^Changed this week/ }))
  fireEvent.click(control)
  expect(screen.getByRole('option', { name: 'All handlers' }).querySelector('.nbc-av[data-all]')).not.toBeNull()
  expect(screen.getByRole('option', { name: 'Sitha, changed this week' }).querySelector('.nbc-av')).toHaveAttribute('data-initials', 'S')
  expect(screen.getByRole('button', { name: 'Changed this week' })).toHaveClass('chg-chip')
  fireEvent.click(screen.getByRole('option', { name: 'Tola' }))
  expect(screen.getByText('No materials match these filters.', { exact: false })).toBeInTheDocument()
})

test('MEP keeps no Person In Charge column, filter or source field', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(load([{
    ...material('m1', 1, 'MP-01', 4), sheet: 'mep',
  }]))
  open('/admin?v=sheet&p=bp03&s=mep')
  expect(await screen.findByText('Sample panel MP-01')).toBeInTheDocument()
  expect(screen.queryByRole('columnheader', { name: 'Person In Charge' })).toBeNull()
  expect(screen.queryByRole('combobox', { name: 'Assigned handler' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'MP-01 — Edit material source' }))
  const dialog = await screen.findByRole('dialog', { name: 'Material Source' })
  expect(within(dialog).queryByLabelText('Person In Charge')).toBeNull()
})

test('the Summary tab is removed and ?s=summary falls back to ID Material', async () => {
  open('/admin?v=sheet&p=bp03&s=summary')
  expect(await screen.findByText('Sample panel XX-01')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Summary' })).toBeNull()
  expect(screen.getByRole('button', { name: 'ID Material' })).toHaveAttribute('aria-current', 'page')
})

test('the Procurement group carries three remark weeks, ending in the editable This week remark column', async () => {
  await openList()
  expect(screen.getByRole('columnheader', { name: 'Earlier remark' })).toBeInTheDocument()
  expect(screen.getByRole('columnheader', { name: 'Last week remark' })).toBeInTheDocument()
  const headers = screen.getAllByRole('columnheader').map((el) => el.textContent)
  expect(headers.indexOf('Procurement')).toBeLessThan(headers.indexOf('PM Notes'))
  expect(headers.indexOf('Earlier remark')).toBeLessThan(headers.indexOf('Last week remark'))
  expect(headers.indexOf('Last week remark')).toBeLessThan(headers.indexOf('This week remark'))
})

test('the Sheet carries a PM note from three weeks ago into Previous with its week tag', async () => {
  vi.mocked(fetchPackage).mockResolvedValue({
    ...load(),
    remarks: [{ itemId: 'x1', team: 'pm', weekStart: '2026-10-25', body: 'Older PM guidance' }],
  })
  await openList()
  expect(screen.getByRole('columnheader', { name: 'PM Notes' })).toBeInTheDocument()
  expect(screen.getByRole('columnheader', { name: 'Previous' })).toBeInTheDocument()
  const clamp = screen.getByText(/Older PM guidance/).closest('.mat-clamp')!
  expect(clamp.closest('td')).toHaveClass('mat-last')
  // The carried note shows its start date beside the text and the full window in its tooltip.
  expect(clamp.querySelector('.mat-wk-tag')).toHaveTextContent('25 Oct ·')
  expect(clamp).toHaveAttribute('title', '25 – 31 Oct\nOlder PM guidance')
  // The editable This week cell is separate and stays empty here.
  expect(cellButton('XX-01 PM Notes This week')).toHaveTextContent('')
})

test('Material Submission, Sample Submission, Procurement, and Quantity Unit are editable, with a Status selector', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(load([
    material('x1', 2, 'XX-01', 4, {
      data: {
        ...material('x1', 2, 'XX-01', 4).data,
        cols: { no: 2, code: 'XX-01', description: 'Sample panel XX-01', pic: 'Dara', msStatus: 'Waiting Client', msPlan: '2025-10-07' },
      },
    }),
  ]))
  await openList()

  const msPlan = activate('XX-01 Material Submission Plan Submit')
  fireEvent.change(msPlan, { target: { value: '2026-01-15' } })
  fireEvent.keyDown(msPlan, { key: 'Enter' })
  await waitFor(() => expect(saveCell).toHaveBeenCalledWith('x1', 'msPlan', '2026-01-15'))
  expect(cellButton('XX-01 Material Submission Plan Submit')).toHaveTextContent('15 Jan 2026')

  const status = activateSelect('XX-01 Material Submission Status')
  expect(status).toHaveValue('Waiting Client')
  expect(within(status).getByRole('option', { name: 'Waiting Client' })).toBeInTheDocument()
  expect(within(status).getByRole('option', { name: 'Revise & Resubmit' })).toBeInTheDocument()
  fireEvent.change(status, { target: { value: 'Revise & Resubmit' } })
  await waitFor(() => expect(saveCell).toHaveBeenCalledWith('x1', 'msStatus', 'Revise & Resubmit'))
  expect(cellButton('XX-01 Material Submission Status')).toHaveTextContent('Revise & Resubmit')

  const ssPlan = activate('XX-01 Sample Submission Plan Submit')
  fireEvent.change(ssPlan, { target: { value: 'TBC' } })
  fireEvent.blur(ssPlan)
  await waitFor(() => expect(saveCell).toHaveBeenCalledWith('x1', 'ssPlan', 'TBC'))

  const poPlan = activate('XX-01 Procurement Plan Place Order')
  fireEvent.change(poPlan, { target: { value: '2026-02-01' } })
  fireEvent.keyDown(poPlan, { key: 'Enter' })
  await waitFor(() => expect(saveCell).toHaveBeenCalledWith('x1', 'poPlan', '2026-02-01'))

  const unit = activate('XX-01 Quantity Unit')
  fireEvent.change(unit, { target: { value: 'm2' } })
  fireEvent.keyDown(unit, { key: 'Enter' })
  await waitFor(() => expect(saveCell).toHaveBeenCalledWith('x1', 'unit', 'm2'))
})

test('Tab advances focus to the next editable cell in the same row', async () => {
  await openList()
  const msPlan = activate('XX-01 Material Submission Plan Submit')
  fireEvent.keyDown(msPlan, { key: 'Tab' })
  expect(screen.getByRole('textbox', { name: 'XX-01 Material Submission Actual Submit' })).toHaveFocus()
})

test('column view pills filter column groups while keeping No, Code, Description frozen', async () => {
  await openList()
  const colsGroup = screen.getByRole('group', { name: 'Columns' })
  fireEvent.click(within(colsGroup).getByRole('button', { name: 'Submission' }))
  expect(screen.getByRole('columnheader', { name: 'Material Submission' })).toBeInTheDocument()
  expect(screen.queryByRole('columnheader', { name: 'Procurement' })).toBeNull()
  expect(screen.queryByRole('columnheader', { name: 'PM Notes' })).toBeNull()
  expect(screen.getByText('Sample panel XX-01')).toBeInTheDocument()

  fireEvent.click(within(colsGroup).getByRole('button', { name: 'Procurement' }))
  expect(screen.getByRole('columnheader', { name: 'Procurement' })).toBeInTheDocument()
  expect(screen.queryByRole('columnheader', { name: 'Material Submission' })).toBeNull()

  fireEvent.click(within(colsGroup).getByRole('button', { name: 'Remarks & %' }))
  expect(screen.getByRole('columnheader', { name: 'PM Notes' })).toBeInTheDocument()
  expect(screen.getByRole('columnheader', { name: 'Percentage' })).toBeInTheDocument()
  expect(screen.queryByRole('columnheader', { name: 'Procurement' })).toBeNull()

  fireEvent.click(within(colsGroup).getByRole('button', { name: 'All' }))
  expect(screen.getByRole('columnheader', { name: 'Material Submission' })).toBeInTheDocument()
  expect(screen.getByRole('columnheader', { name: 'Procurement' })).toBeInTheDocument()
})

test('spacer-row virtualization mounts only a window of rows for large sheets', async () => {
  const many: MatItem[] = [section('s1', 1, 'Wall Finishing')]
  for (let i = 1; i <= 100; i++) {
    many.push(material(`m${i}`, i + 1, `XX-${String(i).padStart(3, '0')}`, 4))
  }
  vi.mocked(fetchPackage).mockResolvedValue(load(many))
  open()
  await screen.findByText('Sample panel XX-001')
  const rendered = document.querySelectorAll('.mat-table tbody tr[data-index]').length
  expect(rendered).toBeGreaterThan(0)
  expect(rendered).toBeLessThan(60)
  expect(document.querySelectorAll('.mat-table tbody tr.mat-spacer').length).toBeGreaterThanOrEqual(1)
})

test('Material Source panel edits all source fields and photos via saveFields, and Cancel cleans up uploaded photos', async () => {
  const base = material('x1', 1, 'XX-01', 4)
  vi.mocked(fetchPackage).mockResolvedValue(load([{
    ...base,
    data: {
      ...base.data,
      cols: {
        no: 2, code: 'XX-01', description: 'Sample panel XX-01', pic: 'Dara',
        bp02: 'Yes', location: 'Lobby', spec: 'Spec A', brand: 'Brand A', source: 'Local',
        msStatus: 'Approved', msPlan: '2025-10-07',
      },
      images: { image: ['a1b2c3.webp'] },
    },
  }]))
  await openList()

  fireEvent.click(screen.getByRole('button', { name: 'XX-01 — Edit material source' }))
  const dialog = await screen.findByRole('dialog', { name: 'Material Source' })
  for (const label of ['No', 'Code', 'Description', 'Person In Charge', 'BP02 Mat Approval', 'Location', 'Specification', 'Brand', 'Source Location']) {
    expect(within(dialog).getByLabelText(label)).toBeInTheDocument()
  }
  expect(within(dialog).getByText('Submission image')).toBeInTheDocument()
  expect(within(dialog).getByText('Approved sample')).toBeInTheDocument()

  fireEvent.change(within(dialog).getByLabelText('Brand'), { target: { value: 'Brand B' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Remove Submission image 1' }))
  const file = new File(['img'], 'photo.png', { type: 'image/png' })
  fireEvent.change(within(dialog).getByLabelText('Add Submission image photo'), { target: { files: [file] } })
  await waitFor(() => expect(uploadMatImage).toHaveBeenCalledWith('x1', 'image', file))

  fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }))
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', {
    brand: 'Brand B',
    image: ['storage:x1/image/new.webp'],
  }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Material Source' })).toBeNull())
  expect(screen.getByText('Brand B')).toBeInTheDocument()

  // Person In Charge is a dropdown of the sheet's people (D-105); "Someone else…" switches to a text box.
  vi.mocked(saveFields).mockClear()
  fireEvent.click(screen.getByRole('button', { name: 'XX-01 — Edit material source' }))
  const picDialog = await screen.findByRole('dialog', { name: 'Material Source' })
  const pic = within(picDialog).getByRole('combobox', { name: 'Person In Charge' })
  expect(pic).toHaveTextContent('Dara')
  fireEvent.click(pic)
  fireEvent.click(await screen.findByRole('option', { name: 'Someone else…' }))
  fireEvent.change(within(picDialog).getByRole('textbox', { name: 'Person In Charge' }), { target: { value: 'Sokha' } })
  fireEvent.click(within(picDialog).getByRole('button', { name: 'Save changes' }))
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', { pic: 'Sokha' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Material Source' })).toBeNull())
  vi.mocked(saveFields).mockClear()

  vi.mocked(uploadMatImage).mockResolvedValueOnce('storage:x1/sample/temp.webp')
  fireEvent.click(screen.getByRole('button', { name: 'XX-01 — Edit material source' }))
  const reopened = await screen.findByRole('dialog', { name: 'Material Source' })
  fireEvent.change(within(reopened).getByLabelText('Add Approved sample photo'), { target: { files: [file] } })
  await waitFor(() => expect(uploadMatImage).toHaveBeenCalledWith('x1', 'sample', file))
  fireEvent.click(within(reopened).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(deleteMatImages).toHaveBeenCalledWith(['storage:x1/sample/temp.webp']))
  expect(saveFields).not.toHaveBeenCalled()
})

test('a Sheet view section shows a plain number and its name in a level pill, and materials stay plain', async () => {
  const heading: MatItem = { ...section('s1', 1, 'Wall Finishing', { level: 1 }), data: { cols: { no: 'A', description: 'Wall Finishing' }, cells: {}, level: 1 } }
  vi.mocked(fetchPackage).mockResolvedValue(load([heading, material('x1', 2, 'XX-01', 4)]))
  await openList()
  const row = screen.getByRole('button', { name: 'Collapse A Wall Finishing' }).closest('tr')!
  expect(row.getAttribute('data-depth')).toBe('1')
  expect(row.querySelector('.mat-lv-no')!.textContent).toBe('A')
  expect(row.querySelector('.mat-lv-pill')!.textContent).toBe('Wall Finishing')
  expect(screen.getByText('Sample panel XX-01').closest('tr')!.hasAttribute('data-depth')).toBe(false)
})

test('status changes reach their target stage while preserving non-deciding Sheet edits', async () => {
  await openList()
  const onsite = activate('XX-01 On site')
  fireEvent.change(onsite, { target: { value: '4' } })
  fireEvent.keyDown(onsite, { key: 'Enter' })
  await waitFor(() => expect(saveCell).toHaveBeenCalledWith('x1', 'onsite', 4))

  const po = activate('XX-01 PO by Purchase')
  fireEvent.change(po, { target: { value: '6' } })
  fireEvent.keyDown(po, { key: 'Enter' })
  await waitFor(() => expect(saveCell).toHaveBeenCalledWith('x1', 'po', 6))

  const arrActual = activate('XX-01 Procurement Actual Arrived')
  fireEvent.change(arrActual, { target: { value: '2026-11-10' } })
  fireEvent.keyDown(arrActual, { key: 'Enter' })
  await waitFor(() => expect(saveCell).toHaveBeenCalledWith('x1', 'arrActual', '2026-11-10'))

  // Switch to List and change Procurement status to Shipping: onsite clears to 0 so Shipping holds, while po and arrActual stay intact.
  fireEvent.click(screen.getByRole('button', { name: 'List' }))
  const row1 = (await screen.findByText('Sample panel XX-01')).closest('[role="row"]') as HTMLElement
  fireEvent.click(within(row1).getByRole('button', { name: /^Procurement:/ }))
  const procPop = await screen.findByRole('dialog', { name: 'Change procurement stage' })
  fireEvent.click(within(procPop).getByRole('button', { name: /^Shipping/ }))
  fireEvent.click(within(procPop).getByRole('button', { name: 'Move back' }))
  await waitFor(() => expect(saveFields).toHaveBeenCalled())
  const patch = vi.mocked(saveFields).mock.calls.at(-1)![1]
  expect(patch.onsite).toBeNull()
  expect(patch).not.toHaveProperty('po')
  expect(patch).not.toHaveProperty('arrActual')
  expect(within(row1).getByRole('button', { name: /^Procurement: Shipping/ })).toBeInTheDocument()

  // Back in Sheet, po and arrActual are still shown while On site was cleared for Shipping.
  fireEvent.click(screen.getByRole('button', { name: 'Sheet' }))
  expect(await screen.findByRole('button', { name: 'XX-01 On site' })).toHaveTextContent('0')
  expect(cellButton('XX-01 PO by Purchase')).toHaveTextContent('6')
  expect(cellButton('XX-01 Procurement Actual Arrived')).toHaveTextContent('10 Nov 2026')
})

test('Sheet changed indicator shows the previous value and who/when on hover, focus, and dismisses on blur or Escape', async () => {
  vi.mocked(fetchPackage).mockResolvedValue({
    ...load([
      section('s1', 1, 'Wall Finishing'),
      material('x1', 2, 'XX-01', 4, { changedWeek: WEEK, weekEdits: {}, edits: { po: 562.79 }, updatedBy: 'u1', updatedAt: NOW }),
    ]),
    remarks: [],
    people: { u1: 'Dara' },
    log: [{ id: 1, itemId: 'x1', at: NOW, by: 'u1', kind: 'fields', detail: { po: 562.79 }, before: { po: null } }],
  })
  await openList()
  const td = changedCell('XX-01 PO by Purchase')!
  expect(td).toHaveAttribute('data-changed', 'true')
  const dots = within(td).getAllByRole('button', { name: /changed this week/ })
  expect(dots).toHaveLength(1)
  const dot = within(td).getByRole('button', { name: 'Previous value: 4, changed this week' })
  expect(dot).toBeInTheDocument()

  fireEvent.mouseEnter(dot)
  const hoverTip = screen.getByRole('tooltip')
  expect(hoverTip).toHaveTextContent('Previous4')
  expect(hoverTip).toHaveTextContent('Dara')
  fireEvent.mouseLeave(dot)
  expect(screen.queryByRole('tooltip')).toBeNull()

  fireEvent.focus(dot)
  const tip = screen.getByRole('tooltip')
  expect(tip).toHaveTextContent('Previous4')
  expect(dot).toHaveAttribute('aria-describedby', tip.id)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('tooltip')).toBeNull()
})

test('Sheet changed indicator ignores log entries from prior weeks and falls back to item updatedBy/updatedAt', async () => {
  vi.mocked(fetchPackage).mockResolvedValue({
    ...load([
      section('s1', 1, 'Wall Finishing'),
      material('x1', 2, 'XX-01', 4, { changedWeek: WEEK, weekEdits: {}, edits: { po: 562.79 }, updatedBy: 'u1', updatedAt: NOW }),
    ]),
    remarks: [],
    people: { u1: 'Dara', u2: 'Sitha' },
    log: [
      { id: 1, itemId: 'x1', at: '2026-11-10T03:00:00.000Z', by: 'u2', kind: 'fields', detail: { po: 4 }, before: { po: 2 } },
    ],
  })
  await openList()
  const td = changedCell('XX-01 PO by Purchase')!
  const dot = within(td).getByRole('button', { name: 'Previous value: 4, changed this week' })
  fireEvent.mouseEnter(dot)
  const tip = screen.getByRole('tooltip')
  expect(tip).toHaveTextContent('Dara')
  expect(tip).not.toHaveTextContent('Sitha')
  expect(tip).toHaveTextContent('15 Nov')
  expect(tip).not.toHaveTextContent('10 Nov')
})

test('MatTable drops stale Redo when external changes alter the cell, reset the item, or change the reporting week', async () => {
  const rowsBase = [section('s1', 1, 'Wall Finishing'), material('x1', 2, 'XX-01', 4, { edits: { remaining: 3 }, changedWeek: WEEK, weekEdits: {} })]
  let currentItems = rowsBase
  const onCell = vi.fn<OnCell>(async (id, cellKey, value) => {
    currentItems = currentItems.map((item) => {
      if (item.id !== id) return item
      const nextEdits = { ...item.edits }
      if (value === null) delete nextEdits[cellKey as keyof typeof nextEdits]
      else (nextEdits as Record<string, unknown>)[cellKey] = value
      return { ...item, edits: nextEdits }
    })
  })
  const renderTable = (items: MatItem[], week = WEEK) => (
    <MatTable
      items={items}
      week={week}
      remarks={{}}
      changed={changedCells(items, {}, week)}
      onCell={onCell}
      onRemark={vi.fn()}
      caption="Materials"
    />
  )

  const { rerender } = render(renderTable(currentItems))
  fireEvent.click(cellButton('XX-01 Remaining'))
  fireEvent.click(screen.getByRole('button', { name: 'Undo change' }))
  await waitFor(() => expect(onCell).toHaveBeenCalledWith('x1', 'remaining', null))
  rerender(renderTable(currentItems))
  expect(screen.getByRole('button', { name: 'Redo change' })).toBeInTheDocument()
  fireEvent.keyDown(screen.getByLabelText('XX-01 Remaining'), { key: 'Escape' })

  // External change (e.g. remote sync sets onsite = 2, changing remaining from 10 to 8) drops Redo.
  const syncedItems = currentItems.map((item) => (item.id === 'x1' ? { ...item, edits: { ...item.edits, onsite: 2 } } : item))
  rerender(renderTable(syncedItems))
  fireEvent.click(cellButton('XX-01 Remaining'))
  expect(screen.queryByRole('button', { name: 'Redo change' })).toBeNull()
  fireEvent.keyDown(screen.getByLabelText('XX-01 Remaining'), { key: 'Escape' })

  // Undo again, then Reset week (changedWeek cleared to null) drops Redo even if the formula value is unchanged.
  const withOverride = rowsBase
  currentItems = withOverride
  rerender(renderTable(withOverride))
  fireEvent.click(cellButton('XX-01 Remaining'))
  fireEvent.click(screen.getByRole('button', { name: 'Undo change' }))
  await waitFor(() => expect(onCell).toHaveBeenLastCalledWith('x1', 'remaining', null))
  rerender(renderTable(currentItems))
  fireEvent.keyDown(screen.getByLabelText('XX-01 Remaining'), { key: 'Escape' })

  const resetItems = currentItems.map((item) => (item.id === 'x1' ? { ...item, changedWeek: null, weekEdits: null } : item))
  rerender(renderTable(resetItems))
  fireEvent.click(cellButton('XX-01 Remaining'))
  expect(screen.queryByRole('button', { name: 'Redo change' })).toBeNull()
  fireEvent.keyDown(screen.getByLabelText('XX-01 Remaining'), { key: 'Escape' })

  // Undo again, then reporting week change drops Redo.
  currentItems = withOverride
  rerender(renderTable(withOverride))
  fireEvent.click(cellButton('XX-01 Remaining'))
  fireEvent.click(screen.getByRole('button', { name: 'Undo change' }))
  await waitFor(() => expect(onCell).toHaveBeenLastCalledWith('x1', 'remaining', null))
  rerender(renderTable(currentItems))
  fireEvent.keyDown(screen.getByLabelText('XX-01 Remaining'), { key: 'Escape' })

  rerender(renderTable(currentItems, '2026-11-22'))
  fireEvent.click(cellButton('XX-01 Remaining'))
  expect(screen.queryByRole('button', { name: 'Redo change' })).toBeNull()
})

test('Sheet percentage cells are manually editable with override dot, section averages, ChangedDot, undo/redo, and clear on status change', async () => {
  await openList()
  const placedBtn = pctCell('XX-01 Placed Order')
  expect(placedBtn).toHaveTextContent('40%')
  expect(placedBtn).toHaveAttribute('data-source', 'formula')

  // Manual edit to 75%: saves 0.75, marks override, updates section average (75% + 80%)/2 = 77.5%, and shows ChangedDot.
  const placedInput = activate('XX-01 Placed Order')
  fireEvent.change(placedInput, { target: { value: '75%' } })
  fireEvent.keyDown(placedInput, { key: 'Enter' })
  await waitFor(() => expect(saveCell).toHaveBeenLastCalledWith('x1', 'placed', 0.75))
  expect(pctCell('XX-01 Placed Order')).toHaveTextContent('75%')
  expect(pctCell('XX-01 Placed Order')).toHaveAttribute('data-source', 'override')
  const td = changedCell('XX-01 Placed Order')!
  expect(td).toHaveAttribute('data-changed', 'true')
  expect(within(td).getByRole('button', { name: 'Previous value: 40%, changed this week' })).toBeInTheDocument()
  const placedAvg = within(screen.getByRole('row', { name: /Wall Finishing/ })).getAllByText(/%$/)[0]
  expect(placedAvg).toHaveTextContent('77.5%')

  // Undo clears the override back to 40%, and Redo restores 75%.
  activate('XX-01 Placed Order')
  fireEvent.click(screen.getByRole('button', { name: 'Undo change' }))
  await waitFor(() => expect(saveCell).toHaveBeenLastCalledWith('x1', 'placed', null))
  expect(screen.getByRole('textbox', { name: 'XX-01 Placed Order' })).toHaveValue('40%')
  fireEvent.click(screen.getByRole('button', { name: 'Redo change' }))
  await waitFor(() => expect(saveCell).toHaveBeenLastCalledWith('x1', 'placed', 0.75))
  const activePlaced = screen.getByRole('textbox', { name: 'XX-01 Placed Order' })
  expect(activePlaced).toHaveValue('75%')

  // Typing 40% back clears the override rather than storing a redundant edit.
  fireEvent.change(activePlaced, { target: { value: '40' } })
  fireEvent.keyDown(activePlaced, { key: 'Enter' })
  await waitFor(() => expect(saveCell).toHaveBeenLastCalledWith('x1', 'placed', null))
  expect(pctCell('XX-01 Placed Order')).toHaveAttribute('data-source', 'formula')

  // Re-apply manual overrides on placed and arrived, then move status via On site = 10 -> saveFields clears them.
  const placedAgain = activate('XX-01 Placed Order')
  fireEvent.change(placedAgain, { target: { value: '75%' } })
  fireEvent.keyDown(placedAgain, { key: 'Enter' })
  await waitFor(() => expect(saveCell).toHaveBeenLastCalledWith('x1', 'placed', 0.75))
  const arrivedInput = activate('XX-01 Arrived WH & Site')
  fireEvent.change(arrivedInput, { target: { value: '25%' } })
  fireEvent.keyDown(arrivedInput, { key: 'Enter' })
  await waitFor(() => expect(saveCell).toHaveBeenLastCalledWith('x1', 'arrived', 0.25))

  const onsiteInput = activate('XX-01 On site')
  fireEvent.change(onsiteInput, { target: { value: '10' } })
  fireEvent.keyDown(onsiteInput, { key: 'Enter' })
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', { onsite: 10, placed: null, arrived: null }))
  expect(pctCell('XX-01 Placed Order')).toHaveTextContent('100%')
  expect(pctCell('XX-01 Arrived WH & Site')).toHaveTextContent('100%')
})
