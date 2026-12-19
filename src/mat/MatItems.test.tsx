import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useSearchParams } from 'react-router-dom'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createMatItem, createMatSection, deleteMatItem, fetchAccess, fetchPackage, resetItemWeekApi, resetSheetWeek, revertLogEntry, saveCell, saveFields, saveRemark } from './api'
import type { MatPackage } from './api'
import { deleteMatImages, uploadMatImage } from './images'
import { cache, resetMatCacheForTests } from './store'
import type { MatItem, Pkg } from './types'
import MaterialTracker from './MaterialTracker'

vi.mock('./api', () => ({
  cachedAccess: vi.fn(() => null), fetchAccess: vi.fn(), fetchPackage: vi.fn(), saveCell: vi.fn(), saveFields: vi.fn(), saveRemark: vi.fn(),
  revertLogEntry: vi.fn(), resetSheetWeek: vi.fn(), resetItemWeekApi: vi.fn(), createMatItem: vi.fn(), createMatSection: vi.fn(), deleteMatItem: vi.fn(),
}))
vi.mock('./images', () => ({
  MAX_IMAGES_PER_SET: 10,
  isStorageRef: (ref: string) => ref.startsWith('storage:'),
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
  vi.mocked(revertLogEntry).mockResolvedValue({ deletedLogId: 1, itemId: 'x1', kind: 'fields', updatedAt: NOW, edits: {} })
  vi.mocked(resetSheetWeek).mockResolvedValue({ week: WEEK, resetItems: 1, resetRemarks: 0, deletedLogs: 1 })
  vi.mocked(resetItemWeekApi).mockResolvedValue({ itemId: 'x1', week: WEEK, edits: {}, updatedAt: NOW, resetRemarks: 0, deletedLogs: 1 })
  vi.mocked(createMatItem).mockImplementation(async (input) => ({
    item: {
      id: 'app-new-1', package: input.package, sheet: input.sheet, pos: 999999, kind: 'item',
      data: {
        cols: { msStatus: 'Not Yet Submit', ...input.cols },
        cells: {
          total: { v: input.total ?? null }, po: { v: 0 }, shd: { v: 0 }, onsite: { v: 0 },
          production: { v: 0 }, shipping: { v: 0 },
          remaining: { f: 'totalMinusOnsite' }, notYetPo: { f: 'notYetPo' }, placed: { f: 'placedPoOverTotal' },
          waiting: { f: 'waiting' }, arrived: { f: 'arrived' },
        },
      },
      edits: {}, updatedAt: NOW,
    },
  }))
  vi.mocked(createMatSection).mockImplementation(async (input) => ({
    section: {
      id: `${input.package}-${input.sheet}-sec-new`, package: input.package, sheet: input.sheet, pos: 999999, kind: 'section',
      data: { cols: { ...(input.no ? { no: input.no } : {}), description: input.name }, cells: {}, level: input.parentId ? 1 : 0 },
      edits: {}, updatedAt: NOW,
    },
  }))
  vi.mocked(uploadMatImage).mockResolvedValue('storage:x1/image/new.webp')
  vi.mocked(deleteMatImages).mockResolvedValue()
  vi.mocked(deleteMatItem).mockResolvedValue()
})
afterEach(() => {
  resetMatCacheForTests()
  vi.restoreAllMocks()
  for (const fn of [fetchAccess, fetchPackage, saveCell, saveFields, saveRemark, revertLogEntry, resetSheetWeek, resetItemWeekApi, createMatItem, createMatSection, deleteMatItem, uploadMatImage, deleteMatImages]) vi.mocked(fn).mockReset()
})

/** The package comes from the project the tab belongs to; here from `?p=`. */
function Tab() {
  const [params] = useSearchParams()
  return <MaterialTracker pkg={(params.get('p') ?? 'bp03') as Pkg} />
}

/** The workbook table is the Sheet view; List and Board have their own tests (MatItems.test.tsx). */
function open(path = '/admin') {
  return render(<MemoryRouter initialEntries={[path]}><Tab /></MemoryRouter>)
}
const row = async (code: string) => (await screen.findByText(`Sample panel ${code}`)).closest('[role="row"]') as HTMLElement

test('List shows one row per material with its stage, next step and split notes, with no owner column or row checkboxes', async () => {
  open()
  const x1 = await row('XX-01')
  expect(within(x1).getByRole('button', { name: /^Submission: Approved/ })).toBeInTheDocument()
  expect(within(x1).getByRole('button', { name: /^Procurement: Ordered/ })).toBeInTheDocument()
  expect(within(x1).getByText('Start production')).toBeInTheDocument()
  expect(within(x1).getByText('Quote received')).toBeInTheDocument()
  expect(within(x1).getByText('Lead time 3 weeks')).toBeInTheDocument()
  expect(screen.getByRole('columnheader', { name: 'Purchase notes' })).toBeInTheDocument()
  expect(screen.getByRole('columnheader', { name: 'PM notes' })).toBeInTheDocument()
  expect(screen.queryByRole('columnheader', { name: 'Owner' })).toBeNull()
  expect(within(x1).queryByRole('checkbox')).toBeNull()
  expect(screen.getByRole('button', { name: /Wall Finishing/ })).toHaveAttribute('aria-expanded', 'true')
})

test('changing the procurement stage asks for a completion date, saves column edits at once, and Undo puts the old edits back', async () => {
  open()
  const x1 = await row('XX-01')
  fireEvent.click(within(x1).getByRole('button', { name: /^Procurement:/ }))
  const pop = await screen.findByRole('dialog', { name: 'Change procurement stage' })
  fireEvent.click(within(pop).getByRole('button', { name: /^On site/ }))
  // Selecting a dated stage asks when it was completed instead of assuming today (D-100).
  expect(saveFields).not.toHaveBeenCalled()
  fireEvent.change(within(pop).getByLabelText('Completion date'), { target: { value: '2026-11-12' } })
  fireEvent.click(within(pop).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', expect.objectContaining({ onsite: 10, arrActual: '2026-11-12' })))
  expect(within(x1).getByRole('button', { name: /^Procurement: On site/ })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  await waitFor(() => expect(saveFields).toHaveBeenLastCalledWith('x1', expect.objectContaining({ onsite: null })))
  expect(within(x1).getByRole('button', { name: /^Procurement: Ordered/ })).toBeInTheDocument()
})

test('the submission stage moves on its own, asks to confirm when moving backward, and leaves the order alone', async () => {
  open()
  const x1 = await row('XX-01')
  fireEvent.click(within(x1).getByRole('button', { name: /^Submission:/ }))
  const pop = await screen.findByRole('dialog', { name: 'Change submission stage' })
  fireEvent.click(within(pop).getByRole('button', { name: /^Under review/ }))
  // Moving backward from Approved -> Under review asks to confirm first (D-101).
  const confirm = within(pop).getByRole('group', { name: 'Move stage backward?' })
  expect(saveFields).not.toHaveBeenCalled()
  fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }))
  expect(within(pop).queryByRole('group', { name: 'Move stage backward?' })).toBeNull()
  expect(saveFields).not.toHaveBeenCalled()
  fireEvent.click(within(pop).getByRole('button', { name: /^Under review/ }))
  fireEvent.click(within(pop).getByRole('button', { name: 'Move back' }))
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', expect.objectContaining({ msStatus: 'Under Review' })))
  const patch = vi.mocked(saveFields).mock.calls.at(-1)![1]
  expect(patch).not.toHaveProperty('po')
  expect(patch).not.toHaveProperty('poActual')
  expect(within(x1).getByRole('button', { name: /^Procurement: Ordered/ })).toBeInTheDocument()
  // Moving forward from Under review -> Approved asks for the completion date.
  fireEvent.click(within(x1).getByRole('button', { name: /^Submission:/ }))
  const pop2 = await screen.findByRole('dialog', { name: 'Change submission stage' })
  fireEvent.click(within(pop2).getByRole('button', { name: /^Approved/ }))
  fireEvent.change(within(pop2).getByLabelText('Completion date'), { target: { value: '2026-11-10' } })
  fireEvent.click(within(pop2).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(saveFields).toHaveBeenLastCalledWith('x1', expect.objectContaining({ msStatus: null, msApproved: '2026-11-10' })))
})

test('Procurement stages include In production, Waiting for shipment and Shipping', async () => {
  open()
  const x1 = await row('XX-01')
  fireEvent.click(within(x1).getByRole('button', { name: /^Procurement:/ }))
  const prodPop = await screen.findByRole('dialog', { name: 'Change procurement stage' })
  expect(within(prodPop).queryByText(/Moves all 1 batches/)).toBeNull()
  fireEvent.click(within(prodPop).getByRole('button', { name: /^In production/ }))
  fireEvent.click(within(prodPop).getByRole('button', { name: /^Today/ }))
  // D-98: Production In Progress stays 0 until production finishes; the step is kept as a one-batch edit.
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', expect.objectContaining({ batches: [expect.objectContaining({ id: 'b1', start: expect.stringMatching(/^\d{4}-/) })] })))
  expect(vi.mocked(saveFields).mock.calls.at(-1)![1]).not.toHaveProperty('production')
  expect(within(x1).getByRole('button', { name: /^Procurement: In production/ })).toBeInTheDocument()

  fireEvent.click(within(x1).getByRole('button', { name: /^Procurement:/ }))
  const waitPop = await screen.findByRole('dialog', { name: 'Change procurement stage' })
  fireEvent.click(within(waitPop).getByRole('button', { name: /^Waiting for shipment/ }))
  fireEvent.click(within(waitPop).getByRole('button', { name: /^Today/ }))
  await waitFor(() => expect(saveFields).toHaveBeenLastCalledWith('x1', expect.objectContaining({ production: 1 })))
  expect(within(x1).getByRole('button', { name: /^Procurement: Waiting for shipment/ })).toBeInTheDocument()

  fireEvent.click(within(x1).getByRole('button', { name: /^Procurement:/ }))
  const shipPop = await screen.findByRole('dialog', { name: 'Change procurement stage' })
  fireEvent.click(within(shipPop).getByRole('button', { name: /^Shipping/ }))
  fireEvent.click(within(shipPop).getByRole('button', { name: /^Today/ }))
  await waitFor(() => expect(saveFields).toHaveBeenLastCalledWith('x1', expect.objectContaining({ waiting: 0 })))
  expect(vi.mocked(saveFields).mock.calls.at(-1)![1]).not.toHaveProperty('shipping')
  expect(within(x1).getByRole('button', { name: /^Procurement: Shipping/ })).toBeInTheDocument()
})

test('the row shows the timeline points and all four quantities with Total by BOQ', async () => {
  open()
  const x1 = await row('XX-01')
  // Approved by status (no dates), so submitted and approved; ordered; sample, production, shipping and arrival are not reached.
  expect(within(x1).getByRole('button', { name: /^Timeline: Material submitted, Material approved, Order placed\. Next: Start production, No plan date/ })).toBeInTheDocument()
  // One segment per step (D-90): Submission 2, Sample 2, Order 1, Delivery 4; phase labels shown above each group.
  expect(x1.querySelectorAll('.mi-tm-bar i')).toHaveLength(9)
  expect(x1.querySelectorAll('.mi-tm-g')).toHaveLength(4)
  for (const phase of ['Sub', 'Sample', 'Order', 'Delivery']) expect(within(x1).getByText(phase)).toBeInTheDocument()
  expect(x1.querySelector('.mi-tm-bar i[title^="Order placed"]')).toHaveAttribute('data-state', 'done')
  expect(x1.querySelector('.mi-tm-n')).toBeNull()
  for (const name of ['Total by BOQ: 10. Change', 'Ordered: 4. Change', 'Approved SHD: 0. Change', 'On site: 0. Change']) expect(within(x1).getByRole('button', { name })).toBeInTheDocument()
})

test('each quantity box edits its own value', async () => {
  open()
  const x1 = await row('XX-01')
  fireEvent.click(within(x1).getByRole('button', { name: 'Ordered: 4. Change' }))
  const pop = await screen.findByRole('dialog', { name: 'Change quantity' })
  fireEvent.change(within(pop).getByLabelText('Ordered'), { target: { value: '7' } })
  fireEvent.click(within(pop).getByRole('button', { name: 'Set' }))
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', { po: 7 }))
})

test('Total by BOQ asks before it changes, and Cancel keeps it', async () => {
  open()
  const x1 = await row('XX-01')
  fireEvent.click(within(x1).getByRole('button', { name: 'Total by BOQ: 10. Change' }))
  const pop = await screen.findByRole('dialog', { name: 'Change quantity' })
  expect(within(pop).getByText(/Contract quantity/)).toBeInTheDocument()
  fireEvent.change(within(pop).getByLabelText('Total by BOQ'), { target: { value: '12' } })
  fireEvent.click(within(pop).getByRole('button', { name: 'Set' }))
  const ask = within(pop).getByRole('group', { name: 'Change Total by BOQ?' })
  expect(saveFields).not.toHaveBeenCalled()
  fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }))
  expect(within(pop).queryByRole('group', { name: 'Change Total by BOQ?' })).toBeNull()
  fireEvent.click(within(pop).getByRole('button', { name: 'Set' }))
  fireEvent.click(within(pop).getByRole('button', { name: 'Change BOQ' }))
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', { total: 12 }))
})

test('Total by BOQ in the panel also asks before it changes (D-104)', async () => {
  open()
  fireEvent.click(await screen.findByRole('button', { name: /Sample panel XX-01$/ }))
  const panel = await screen.findByRole('complementary', { name: 'Sample panel XX-01 details' })
  const boq = within(panel).getByLabelText('Total by BOQ')
  // Locked: it cannot be typed into until the change is confirmed.
  expect(boq).toHaveAttribute('readonly')
  fireEvent.click(boq)
  const ask = await within(panel).findByRole('group', { name: 'Change Total by BOQ?' })
  fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }))
  expect(boq).toHaveAttribute('readonly')
  fireEvent.click(boq)
  fireEvent.click(within(await within(panel).findByRole('group', { name: 'Change Total by BOQ?' })).getByRole('button', { name: 'Edit BOQ' }))
  expect(boq).not.toHaveAttribute('readonly')
  expect(saveFields).not.toHaveBeenCalled()
  fireEvent.change(boq, { target: { value: '12' } })
  fireEvent.blur(boq)
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', { total: 12 }))
  // Saved, it locks again.
  expect(boq).toHaveAttribute('readonly')
})

test('one person typed two ways is one owner in the filter, groups and panel (D-104)', async () => {
  const pic = (id: string, pos: number, code: string, name: string) => {
    const m = material(id, pos, code, 4)
    return { ...m, data: { ...m.data, cols: { ...m.data.cols, pic: name } } }
  }
  vi.mocked(fetchPackage).mockResolvedValue(load([
    section('s1', 1, 'Wall Finishing'),
    pic('x1', 2, 'XX-01', 'Lychhinh'), pic('x2', 3, 'XX-02', 'LyChhinh'), pic('x3', 4, 'XX-03', 'Lychhinh'),
  ]))
  open()
  await row('XX-01')
  fireEvent.click(screen.getByRole('combobox', { name: 'Assigned handler' }))
  expect(screen.getAllByRole('option', { name: /chhinh/i })).toHaveLength(1)
  fireEvent.click(screen.getByRole('option', { name: 'Lychhinh' }))
  await waitFor(() => expect(document.querySelectorAll('[data-mi-row]')).toHaveLength(3))
  fireEvent.click(within(document.querySelector<HTMLElement>('[data-mi-row="x2"]')!).getByRole('button', { name: /Sample panel XX-02$/ }))
  const panel = await screen.findByRole('complementary', { name: 'Sample panel XX-02 details' })
  expect(within(panel).getByRole('button', { name: 'Owner: Lychhinh. Change' })).toBeInTheDocument()
})

/** x1 (Sitha) carries this week's PM note, so it changed this week; x2 (Tola) did not. */
function twoHandlers() {
  const pic = (id: string, pos: number, code: string, name: string) => {
    const m = material(id, pos, code, 4)
    return { ...m, data: { ...m.data, cols: { ...m.data.cols, pic: name } } }
  }
  return load([section('s1', 1, 'Wall Finishing'), pic('x1', 2, 'XX-01', 'Sitha'), pic('x2', 3, 'XX-02', 'Tola')])
}

test('the handler filter shows each handler with their avatar and filters the List (D-131)', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(twoHandlers())
  open()
  await row('XX-01')
  const control = screen.getByRole('combobox', { name: 'Assigned handler' })
  expect(control).toHaveTextContent('All handlers')
  fireEvent.click(control)
  expect(screen.getByRole('option', { name: 'All handlers' }).querySelector('.nbc-av[data-all]')).not.toBeNull()
  const tola = screen.getByRole('option', { name: 'Tola' })
  expect(tola.querySelector('.nbc-av')).toHaveAttribute('data-initials', 'T')
  fireEvent.click(tola)
  await waitFor(() => expect(document.querySelectorAll('[data-mi-row]')).toHaveLength(1))
  expect(control.querySelector('.nbc-av')).toHaveAttribute('data-initials', 'T')
})

test('Changed this week marks the handlers whose materials changed, and only while it is on (D-131)', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(twoHandlers())
  open()
  await row('XX-01')
  expect(screen.getByRole('button', { name: /^Changed this week/ })).toHaveClass('chg-chip')
  const control = screen.getByRole('combobox', { name: 'Assigned handler' })
  fireEvent.click(control)
  expect(screen.getByRole('option', { name: 'Sitha' }).querySelector('.nbc-handler-chg')).toBeNull()
  fireEvent.click(screen.getByRole('option', { name: 'Sitha' }))
  expect(control.querySelector('.nbc-handler-chg')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /^Changed this week/ }))
  expect(control.querySelector('.nbc-handler-chg')).not.toBeNull()
  fireEvent.click(control)
  expect(screen.getByRole('option', { name: 'Sitha, changed this week' }).querySelector('.nbc-handler-chg')).not.toBeNull()
  expect(screen.getByRole('option', { name: 'Tola' }).querySelector('.nbc-handler-chg')).toBeNull()
  expect(screen.getByRole('option', { name: 'All handlers' }).querySelector('.nbc-handler-chg')).toBeNull()
})

test('Purchase and PM notes live in separate columns and each opens its own team tab', async () => {
  open()
  const x1 = await row('XX-01')
  // Each cell shows its team's latest note (D-80): PM's this week, Purchase's from last week (quieter, kept until replaced).
  expect(within(x1).getByText('Quote received')).not.toHaveAttribute('data-old')
  expect(within(x1).getByText('Lead time 3 weeks')).toHaveAttribute('data-old', 'true')
  expect(within(x1).getByText('Lead time 3 weeks')).toHaveAttribute('title', expect.stringMatching(/^Last week/))
  for (const body of ['Waiting for supplier quote', 'Budget checked']) expect(within(x1).queryByText(body)).toBeNull()
  fireEvent.click(within(x1).getByRole('button', { name: /^PM notes:/ }))
  const pop = await screen.findByRole('dialog', { name: "This week's note" })
  expect(within(pop).getByRole('textbox', { name: 'PM note for this week' })).toHaveValue('Quote received')
})

test("search finds a material by the workbook's Procurement Remarks (D-97)", async () => {
  const withRemark = (item: MatItem): MatItem => ({ ...item, data: { ...item.data, cols: { ...item.data.cols, procRemarks: 'PO released on 28-10-26' } } })
  vi.mocked(fetchPackage).mockResolvedValue(load([section('s1', 1, 'Wall Finishing'), withRemark(material('x1', 2, 'XX-01', 4)), material('x2', 3, 'XX-02', 8)]))
  open()
  await row('XX-02')
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search material' }), { target: { value: '28-10-26' } })
  await waitFor(() => expect(screen.queryByText('Sample panel XX-02')).toBeNull())
  expect(screen.getByText('Sample panel XX-01')).toBeInTheDocument()
})

test("the note popover lists the team's past notes", async () => {
  open()
  const x1 = await row('XX-01')
  fireEvent.click(within(x1).getByRole('button', { name: /^Purchase notes:/ }))
  const pop = await screen.findByRole('dialog', { name: "This week's note" })
  // The history is open straight away (D-80): the two latest earlier notes, then this week's note to write.
  const past = within(pop).getByRole('list', { name: 'Earlier Purchase notes' })
  expect(within(past).getByText('Lead time 3 weeks')).toBeInTheDocument()
  expect(within(past).getByText('Last week')).toBeInTheDocument()
  expect(within(past).getByText('Budget checked')).toBeInTheDocument()
  // Weeks read as seven-day windows, not a "Week of" start date: relative names keep the window beside them.
  expect(past).toHaveTextContent('Last week · 8 – 14 Nov')
  expect(past).toHaveTextContent('1 – 7 Nov')
  expect(past).not.toHaveTextContent('Week of')
  expect(within(pop).getByText('15 – 21 Nov')).toBeInTheDocument()
  expect(within(pop).getByRole('button', { name: 'Copy Last week note' })).toBeInTheDocument()
  expect(within(pop).getByRole('button', { name: 'Copy 1 – 7 Nov note' })).toBeInTheDocument()
  // The team comes from the column (D-78): no team switch, and Save waits for a change.
  expect(within(pop).queryByRole('group', { name: 'Team' })).toBeNull()
  expect(within(pop).getByText('Purchase notes')).toBeInTheDocument()
  expect(within(pop).getByRole('button', { name: 'Save' })).toBeDisabled()
  // The PM column opens PM's earlier notes instead.
  fireEvent.keyDown(window, { key: 'Escape' })
  fireEvent.click(within(x1).getByRole('button', { name: /^PM notes:/ }))
  const pm = await screen.findByRole('dialog', { name: "This week's note" })
  expect(within(within(pm).getByRole('list', { name: 'Earlier PM notes' })).getByText('Waiting for supplier quote')).toBeInTheDocument()
})

test('the on-site popover sets the total on site', async () => {
  open()
  const x2 = await row('XX-02')
  fireEvent.click(within(x2).getByRole('button', { name: 'On site: 0. Change' }))
  const pop = await screen.findByRole('dialog', { name: 'Change quantity' })
  expect(within(pop).queryByText(/Received/)).toBeNull()
  fireEvent.change(within(pop).getByLabelText('On site'), { target: { value: '4' } })
  fireEvent.click(within(pop).getByRole('button', { name: 'Set' }))
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x2', expect.objectContaining({ onsite: 4 })))
  expect(screen.getByText('On site updated')).toBeInTheDocument()
})

test('the timeline cell says Place order before an order is placed; its popover is view only and Procurement sets the plan dates (D-111)', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(load([
    section('s1', 1, 'Wall Finishing'),
    material('x1', 2, 'XX-01', 0, { data: { ...material('x1', 2, 'XX-01', 0).data, cols: { ...material('x1', 2, 'XX-01', 0).data.cols, poPlan: '2025-10-07' } } }),
  ]))
  open()
  const x1 = await row('XX-01')
  expect(within(x1).getByText('Place order')).toBeInTheDocument()
  expect(within(x1).queryByText('Order placed')).toBeNull()
  // One small chip carries the lateness; the plan date sits beside it (D-74, D-90).
  expect(within(x1).getByText(/^\d+d late$/)).toHaveAttribute('data-tone', 'late')
  expect(within(x1).getByTitle('Planned 7 Oct')).toHaveTextContent(/^7 Oct$/)
  expect(x1.querySelector('.mi-tm-bar i[title^="Order placed"]')).toHaveAttribute('data-state', 'late')
  fireEvent.click(within(x1).getByText('Place order'))
  const pop = await screen.findByRole('dialog', { name: 'Timeline' })
  // Completed Submission phase collapses into a 1-line summary (D-101) and expands on click; unstarted phases hide duplicate "Not ordered" badges.
  expect(within(pop).queryByText('Not ordered')).toBeNull()
  const subSummary = within(pop).getByRole('button', { name: /^Submission.*Approved/ })
  expect(subSummary).toHaveAttribute('aria-expanded', 'false')
  fireEvent.click(subSummary)
  for (const title of ['Material submitted', 'Material approved', 'Sample submitted', 'Sample approved', 'Place order', 'Production started', 'Production finished', 'Shipped', 'Fully on site']) {
    expect(within(pop).getByText(title)).toBeInTheDocument()
  }
  // Looking only (D-111): no date fields, no Done, no split; the plan reads as text and the one action opens the panel.
  expect(pop.querySelectorAll('input')).toHaveLength(0)
  expect(within(pop).queryByRole('button', { name: /done|Split|Skip|Undo/i })).toBeNull()
  expect(within(pop).getByText('Plan 7 Oct 2025')).toBeInTheDocument()
  expect(within(pop).getByRole('button', { name: 'Open details' })).toBeInTheDocument()
  fireEvent.keyDown(window, { key: 'Escape' })

  // Procurement sets each stage's plan date in place. A complete 20xx date saves at once; an incomplete year is ignored.
  fireEvent.click(within(x1).getByRole('button', { name: /^Procurement:/ }))
  const proc = await screen.findByRole('dialog', { name: 'Change procurement stage' })
  fireEvent.change(within(proc).getByLabelText('Order placed plan date'), { target: { value: '0002-12-15' } })
  expect(saveFields).not.toHaveBeenCalled()
  fireEvent.change(within(proc).getByLabelText('Order placed plan date'), { target: { value: '2026-12-15' } })
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', { poPlan: '2026-12-15' }))
  fireEvent.change(within(proc).getByLabelText('Production started plan date'), { target: { value: '2026-12-20' } })
  await waitFor(() => expect(saveFields).toHaveBeenLastCalledWith('x1', { startPlan: '2026-12-20' }))
  expect(screen.getByRole('dialog', { name: 'Change procurement stage' })).toBeInTheDocument()
})

test('the timeline follows the status: moving Procurement to Shipping reaches the Shipped step', async () => {
  open()
  const x1 = await row('XX-01')
  expect(within(x1).getByRole('button', { name: /^Timeline: .*\. Next: Start production/ })).toBeInTheDocument()
  fireEvent.click(within(x1).getByRole('button', { name: /^Procurement:/ }))
  const pop = await screen.findByRole('dialog', { name: 'Change procurement stage' })
  fireEvent.click(within(pop).getByRole('button', { name: /^Shipping/ }))
  fireEvent.click(within(pop).getByRole('button', { name: /^Today/ }))
  await waitFor(() => expect(within(x1).getByRole('button', { name: /^Timeline: Material submitted, Material approved, Order placed, Production started, Production finished, Shipped\. Next: Deliver to site/ })).toBeInTheDocument())
})

test('List sections expand and collapse all at once', async () => {
  open()
  await row('XX-01')
  fireEvent.click(screen.getByRole('button', { name: 'Collapse all sections' }))
  expect(screen.queryByText('Sample panel XX-01')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Expand all sections' }))
  expect(await screen.findByText('Sample panel XX-01')).toBeInTheDocument()
})

test('a note is saved as the remark for this week and the chosen team', async () => {
  open()
  const x2 = await row('XX-02')
  fireEvent.click(within(x2).getByRole('button', { name: /^Purchase notes:/ }))
  const box = await screen.findByRole('textbox', { name: /Purchase note for this week/ })
  fireEvent.change(box, { target: { value: 'ETA 2 Dec' } })
  fireEvent.keyDown(box, { key: 'Enter' })
  await waitFor(() => expect(saveRemark).toHaveBeenCalledWith('x2', 'purchase', 'ETA 2 Dec'))
})

test('the detail panel opens from the name, shows one timeline following both statuses and Total by BOQ, and closes with Escape', async () => {
  open()
  fireEvent.click(await screen.findByRole('button', { name: /Sample panel XX-01$/ }))
  const panel = await screen.findByRole('complementary', { name: 'Sample panel XX-01 details' })
  expect(within(panel).getByText('3 of 9 stages')).toBeInTheDocument()
  // Finished phases fold to one line (D-103); unfolding them shows every step on the same rows.
  for (const fold of panel.querySelectorAll<HTMLElement>('.mi-tx-fold[aria-expanded="false"]')) fireEvent.click(fold)
  expect(within(panel).getByText('Material submitted')).toBeInTheDocument()
  expect(within(panel).getByText('Sample submitted')).toBeInTheDocument()
  expect(panel.querySelectorAll('.mi-tx-s')).toHaveLength(9)
  // View only (D-111): the only buttons in the timeline fold and unfold finished phases.
  const timeline = panel.querySelector<HTMLElement>('.mi-tl')!
  expect(timeline.querySelectorAll('button:not(.mi-tx-fold)')).toHaveLength(0)
  expect(timeline.querySelectorAll('input')).toHaveLength(0)
  expect(within(panel).getByLabelText('Total by BOQ')).toBeInTheDocument()
  expect(within(panel).getByText('Lead time 3 weeks')).toBeInTheDocument()
  fireEvent.keyDown(window, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('complementary', { name: /details/ })).toBeNull())
})

test('Board shows all 11 stages and changes stay connected across List, Board and Sheet', async () => {
  open('/admin?v=board')
  expect(await screen.findByRole('region', { name: 'Ordered, 2' })).toBeInTheDocument()
  expect(screen.getAllByRole('region', { name: /, \d+$/ })).toHaveLength(11)
  // Switch to List, move XX-01 to Shipping, verify Board and Sheet both reflect it.
  fireEvent.click(screen.getByRole('button', { name: 'List' }))
  const x1 = await row('XX-01')
  fireEvent.click(within(x1).getByRole('button', { name: /^Procurement:/ }))
  const procPop = await screen.findByRole('dialog', { name: 'Change procurement stage' })
  fireEvent.click(within(procPop).getByRole('button', { name: /^Shipping/ }))
  fireEvent.click(within(procPop).getByRole('button', { name: /^Today/ }))
  await waitFor(() => expect(within(x1).getByRole('button', { name: /^Procurement: Shipping/ })).toBeInTheDocument())
  fireEvent.click(screen.getByRole('button', { name: 'Board' }))
  expect(await screen.findByRole('region', { name: 'Shipping, 1' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Sheet' }))
  // D-98: on the way, production is finished (100%) and shipping stays 0% until arrived.
  expect(await screen.findByRole('button', { name: 'XX-01 Production In Progress' })).toHaveTextContent('100%')
  expect(screen.getByRole('button', { name: 'XX-01 Shipping On The Way' })).toHaveTextContent('0%')
  expect(screen.getByRole('button', { name: 'XX-01 Arrived WH & Site' })).toHaveTextContent('0%')
  // Edit status in Sheet to Not Required and verify List reflects it.
  fireEvent.click(screen.getByRole('button', { name: 'XX-01 Material Submission Status' }))
  fireEvent.change(screen.getByRole('combobox', { name: 'XX-01 Material Submission Status' }), { target: { value: 'Not Required' } })
  await waitFor(() => expect(saveCell).toHaveBeenCalledWith('x1', 'msStatus', 'Not Required'))
  fireEvent.click(screen.getByRole('button', { name: 'List' }))
  expect(within(await row('XX-01')).getByRole('button', { name: /^Submission: Not required/ })).toBeInTheDocument()
})

test('a material can skip submission and sample stages, and Expand toggles full screen in List and Board', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(load([
    section('s1', 1, 'Wall Finishing'),
    material('x1', 2, 'XX-01', 0, { data: { ...material('x1', 2, 'XX-01', 0).data, cols: { ...material('x1', 2, 'XX-01', 0).data.cols, msStatus: 'Not Yet Submit' } } }),
  ]))
  open()
  const x1 = await row('XX-01')
  fireEvent.click(within(x1).getByRole('button', { name: /^Submission:/ }))
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'Change submission stage' })).getByRole('button', { name: /^Not required/ }))
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', { msStatus: 'Not Required' }))
  expect(within(x1).getByText('Place order')).toBeInTheDocument()

  // Expand works in List and stays expanded when closing the detail panel with Escape.
  fireEvent.click(screen.getByRole('button', { name: 'Expand' }))
  expect(document.querySelector('.mat-page')).toHaveAttribute('data-expanded')
  fireEvent.click(within(x1).getByRole('button', { name: 'Sample panel XX-01' }))
  await screen.findByRole('complementary', { name: 'Sample panel XX-01 details' })
  fireEvent.keyDown(window, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('complementary', { name: /details/ })).toBeNull())
  expect(document.querySelector('.mat-page')).toHaveAttribute('data-expanded')
  fireEvent.click(screen.getByRole('button', { name: 'Collapse' }))
  expect(document.querySelector('.mat-page')).not.toHaveAttribute('data-expanded')
})

test('omitted materials never count as late or show under the Late filter', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(load([
    section('s1', 1, 'Wall Finishing'),
    material('x1', 2, 'XX-01', 0, { data: { ...material('x1', 2, 'XX-01', 0).data, mark: 'omit', cols: { ...material('x1', 2, 'XX-01', 0).data.cols, msStatus: 'Not Yet Submit' } } }),
    material('x2', 3, 'XX-02', 0, { data: { ...material('x2', 3, 'XX-02', 0).data, cols: { ...material('x2', 3, 'XX-02', 0).data.cols, msStatus: 'Not Yet Submit' } } }),
  ]))
  open()
  await row('XX-01')
  const late = screen.getByRole('button', { name: /^Late/ })
  expect(within(late).getByText('1')).toBeInTheDocument()
  fireEvent.click(late)
  expect(screen.queryByText('Sample panel XX-01')).toBeNull()
  expect(screen.getByText('Sample panel XX-02')).toBeInTheDocument()
})

test('a save shows who made it in the panel and in the Activity list', async () => {
  vi.mocked(saveFields).mockResolvedValue({ log: { id: 7, itemId: 'x1', at: new Date().toISOString(), by: 'u1', kind: 'fields', detail: { pic: 'Sokha' } }, byName: 'Kimpor Kang' })
  open()
  fireEvent.click(await screen.findByRole('button', { name: /Sample panel XX-01$/ }))
  const panel = await screen.findByRole('complementary', { name: 'Sample panel XX-01 details' })
  fireEvent.click(within(panel).getByRole('button', { name: /^Procurement:/ }))
  const pop = await screen.findByRole('dialog', { name: 'Change procurement stage' })
  fireEvent.click(within(pop).getByRole('button', { name: /^On site/ }))
  fireEvent.click(within(pop).getByRole('button', { name: /^Today/ }))
  await waitFor(() => expect(panel.querySelector('.mi-ph-meta')).toHaveTextContent('Edited by Kimpor Kang · just now'))
  expect(within(panel).getByText('assigned to Sokha')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
  const list = await screen.findByRole('dialog', { name: 'Recent activity' })
  expect(within(list).getByText('Kimpor Kang')).toBeInTheDocument()
})

test('List groups materials under the same nested sections as the Sheet, and collapsing a parent hides its children', async () => {
  const head = (id: string, pos: number, no: string, name: string, level: number, end: number): MatItem =>
    ({ ...section(id, pos, '', { level, end }), data: { cols: { no, code: name }, cells: {}, level, end } })
  vi.mocked(fetchPackage).mockResolvedValue(load([
    head('s1', 1, '1', 'Wall Finishing', 0, 6), head('s11', 2, '1.1', 'L23 Club Lounge', 1, 6),
    head('s111', 3, '1.1.1', 'Stone/Marble', 2, 4), material('x1', 4, 'XX-01', 4),
    head('s112', 5, '1.1.2', 'Wall Column Finishes', 2, 6), material('x2', 6, 'XX-02', 8),
  ]))
  open()
  await row('XX-01')
  const group = (name: string) => screen.getByRole('button', { name: new RegExp(name) })
  const wallRow = group('Wall Finishing').closest('[role="row"]') as HTMLElement
  // The name carries the level pill and the number is plain text beside it (D-116); no counter (D-113) and no late indicator.
  expect(within(wallRow).getByText('1')).toHaveClass('mi-lv-no')
  expect(within(wallRow).getByText('Wall Finishing')).toHaveClass('mi-lv-pill')
  expect(within(wallRow).queryByText('2')).toBeNull()
  expect(within(wallRow).queryByText(/late/i)).toBeNull()
  expect(group('L23 Club Lounge')).toHaveAttribute('title', '1 Wall Finishing › 1.1 L23 Club Lounge')
  expect(group('Stone/Marble').closest('[role="row"]')).toHaveAttribute('data-depth', '2')
  // Clicking the band background outside the chevron/title button does not collapse the section.
  fireEvent.click(wallRow.querySelector('.mi-grp') as HTMLElement)
  expect(screen.getByText('Sample panel XX-01')).toBeInTheDocument()
  fireEvent.click(group('Wall Finishing'))
  expect(screen.queryByText('Sample panel XX-01')).toBeNull()
  expect(screen.queryByRole('button', { name: /Stone\/Marble/ })).toBeNull()
})

test('the List photo column shows the approved sample, and flags a material without one (D-103)', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(load([
    section('s1', 1, 'Wall Finishing'),
    material('x1', 2, 'XX-01', 4, { data: { ...material('x1', 2, 'XX-01', 4).data, images: { image: ['sub.webp'], sample: ['abc.webp'] } } }),
    material('x2', 3, 'XX-02', 4, { data: { ...material('x2', 3, 'XX-02', 4).data, images: { image: ['sub.webp'] } } }),
    material('x3', 4, 'XX-03', 4),
  ]))
  open()
  const x1 = await row('XX-01')
  const thumb = within(x1).getByRole('button', { name: 'View approved sample of Sample panel XX-01' })
  expect(thumb.querySelector('img')).toHaveAttribute('src', '/mat/abc.webp')
  // The code leads the second line in bold; the location follows it instead of the brand.
  expect(within(x1).getByText('XX-01').tagName).toBe('B')
  // Without an approved sample the submitted photo shows with an Unapproved tag (D-104); with no photo at all, a tag box.
  const x2 = await row('XX-02')
  const submitted = within(x2).getByRole('button', { name: 'View submitted photo of Sample panel XX-02, sample approval missing' })
  expect(submitted.querySelector('img')).toHaveAttribute('src', '/mat/sub.webp')
  expect(within(submitted).getByText('Unapproved')).toBeInTheDocument()
  expect(within(await row('XX-03')).getByText('Missing sample approval')).toBeInTheDocument()
  fireEvent.click(thumb)
  expect(await screen.findByRole('dialog', { name: 'Sample panel XX-01 · approved sample' })).toBeInTheDocument()
})

test('a text total shows the workbook words, and an unnamed author gets no made-up initials', async () => {
  const x1 = material('x1', 2, 'XX-01', 0)
  vi.mocked(fetchPackage).mockResolvedValue({
    ...load([section('s1', 1, 'Wall Finishing'), { ...x1, data: { ...x1.data, cells: { ...x1.data.cells, total: { v: 'As per BOQ' } } } }]),
    log: [{ id: 1, itemId: 'x1', at: new Date().toISOString(), by: null, kind: 'fields', detail: { pic: 'Sokha' } }],
  })
  open()
  const row1 = await row('XX-01')
  expect(within(row1).getByText('As per BOQ')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
  const list = await screen.findByRole('dialog', { name: 'Recent activity' })
  expect(within(list).getByText('Someone')).toBeInTheDocument()
  expect(list.querySelector('.mi-av[data-unknown]')).not.toBeNull()
})

test('an empty sheet says so instead of "0 of 0 fully on site"', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(load([]))
  open()
  expect(await screen.findByText('No materials yet')).toBeInTheDocument()
})

test('an activity entry is reverted cleanly without creating another activity entry (D-100)', async () => {
  // The change being reverted is still in place: x1 holds the status and quantity it wrote.
  vi.mocked(fetchPackage).mockResolvedValue({
    ...load([section('s1', 1, 'Wall Finishing'), material('x1', 2, 'XX-01', 4, { edits: { msStatus: 'Rejected', po: 9 } }), material('x2', 3, 'XX-02', 8)]),
    log: [{ id: 5, itemId: 'x1', at: new Date().toISOString(), by: 'u1', kind: 'fields', detail: { msStatus: 'Rejected', po: 9 }, before: { msStatus: null, po: 4 } }],
    people: { u1: 'Dara' },
  })
  vi.mocked(revertLogEntry).mockResolvedValue({ deletedLogId: 5, itemId: 'x1', kind: 'fields', updatedAt: NOW, edits: { po: 4 } })
  open()
  await row('XX-01')
  fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
  const list = await screen.findByRole('dialog', { name: 'Recent activity' })
  fireEvent.click(within(list).getByRole('button', { name: /^Undo: Dara moved submission to Rejected/ }))
  const confirm = await screen.findByRole('dialog', { name: 'Undo this change?' })
  expect(revertLogEntry).not.toHaveBeenCalled()
  // Each field as it is now and as it will be after the undo (D-71): the status goes back to the workbook's own value.
  const status = within(confirm).getByRole('rowheader', { name: 'Submission status' }).closest('tr') as HTMLElement
  expect(within(status).getByText('Rejected')).toHaveClass('mi-confirm-now')
  expect(within(status).getByText('Approved')).toHaveClass('mi-confirm-after')
  const ordered = within(confirm).getByRole('rowheader', { name: 'Ordered quantity' }).closest('tr') as HTMLElement
  expect(within(ordered).getByText('9')).toHaveClass('mi-confirm-now')
  expect(within(ordered).getByText('4')).toHaveClass('mi-confirm-after')
  fireEvent.click(within(confirm).getByRole('button', { name: 'Undo change' }))
  await waitFor(() => expect(revertLogEntry).toHaveBeenCalledWith(5))
  expect(saveFields).not.toHaveBeenCalled()
  // Reopening Activity confirms the reverted entry was removed rather than creating a second entry.
  fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
  const after = await screen.findByRole('dialog', { name: 'Recent activity' })
  expect(within(after).getByText('No changes in the last two weeks.')).toBeInTheDocument()
})

test('an entry from before revert existed offers no revert', async () => {
  vi.mocked(fetchPackage).mockResolvedValue({ ...load(), log: [{ id: 6, itemId: 'x1', at: new Date().toISOString(), by: null, kind: 'fields', detail: { pic: 'Sokha' } }] })
  open()
  await row('XX-01')
  fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
  const list = await screen.findByRole('dialog', { name: 'Recent activity' })
  expect(within(list).queryByRole('button', { name: /^Undo/ })).toBeNull()
})

test('the panel shows the submission image and the approved sample as separate groups', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(load([
    section('s1', 1, 'Wall Finishing'),
    material('x1', 2, 'XX-01', 4, { data: { ...material('x1', 2, 'XX-01', 4).data, images: { image: ['a.webp'], sample: ['b.webp', 'c.webp'] } } }),
  ]))
  open()
  fireEvent.click(await screen.findByRole('button', { name: 'Sample panel XX-01' }))
  const panel = await screen.findByRole('complementary', { name: 'Sample panel XX-01 details' })
  const image = within(panel).getByRole('region', { name: 'Submission image' }), sample = within(panel).getByRole('region', { name: 'Approved sample' })
  expect(within(image).getAllByRole('button', { name: /^View/ })).toHaveLength(1)
  expect(within(sample).getAllByRole('button', { name: /^View/ })).toHaveLength(2)
  expect(within(panel).queryByLabelText(/Received/)).toBeNull()

  // A photo is removed from the panel itself (D-144), with no separate Material Source sheet.
  fireEvent.click(within(sample).getByRole('button', { name: 'Remove approved sample 1' }))
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', { sample: ['c.webp'] }))
})

test('the Details card edits each value in place, and Esc puts it back (D-144)', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(load([section('s1', 1, 'Wall Finishing'), material('x1', 2, 'XX-01', 4)]))
  open()
  fireEvent.click(await screen.findByRole('button', { name: 'Sample panel XX-01' }))
  const panel = await screen.findByRole('complementary', { name: 'Sample panel XX-01 details' })
  expect(within(panel).queryByRole('button', { name: /Edit details and photos/ })).toBeNull()

  const brand = within(panel).getByRole('textbox', { name: 'Brand' })
  fireEvent.focus(brand)
  fireEvent.change(brand, { target: { value: '  Nippon  ' } })
  fireEvent.keyDown(brand, { key: 'Enter' })
  fireEvent.blur(brand)
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', { brand: 'Nippon' }))

  vi.mocked(saveFields).mockClear()
  const source = within(panel).getByRole('textbox', { name: 'Source location' })
  fireEvent.change(source, { target: { value: 'Thailand' } })
  fireEvent.keyDown(source, { key: 'Escape' })
  fireEvent.blur(source)
  expect(source).toHaveValue('')
  expect(saveFields).not.toHaveBeenCalled()
})

test('a Board card shows the material photo', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(load([
    section('s1', 1, 'Wall Finishing'),
    material('x1', 2, 'XX-01', 4, { data: { ...material('x1', 2, 'XX-01', 4).data, images: { image: ['abc.webp'], sample: ['def.webp'] } } }),
  ]))
  open('/admin?v=board')
  const card = await screen.findByRole('button', { name: 'Sample panel XX-01. Open details' })
  expect(card.querySelector('.mi-kc-ph img')).toHaveAttribute('src', '/mat/abc.webp')
  expect(within(card).getByText('2')).toBeInTheDocument()
})

test('a Board card shows each team’s latest note, muted when older than this week', async () => {
  open('/admin?v=board')
  const card = await screen.findByRole('button', { name: 'Sample panel XX-01. Open details' })
  const pm = within(card).getByText('Quote received').closest<HTMLElement>('.mi-kc-note')!
  expect(within(pm).getByText('PM')).toBeInTheDocument()
  expect(pm).not.toHaveAttribute('data-old')
  expect(within(card).queryByText('Waiting for supplier quote')).toBeNull()
  const purchase = within(card).getByText('Lead time 3 weeks').closest<HTMLElement>('.mi-kc-note')!
  expect(within(purchase).getByText('Purchase')).toBeInTheDocument()
  expect(purchase).toHaveAttribute('data-old', 'true')
  expect(purchase).toHaveAttribute('title', expect.stringMatching(/^Last week · 8 – 14 Nov\nLead time 3 weeks$/))
  // A material with no notes shows no note rows.
  const other = await screen.findByRole('button', { name: 'Sample panel XX-02. Open details' })
  expect(other.querySelector('.mi-kc-notes')).toBeNull()
})

test('an entry whose change is no longer in place has nothing to undo', async () => {
  // x1 has no overrides: the logged status change was already put back.
  vi.mocked(fetchPackage).mockResolvedValue({
    ...load(),
    log: [{ id: 7, itemId: 'x1', at: new Date().toISOString(), by: 'u1', kind: 'fields', detail: { msStatus: 'Rejected' }, before: { msStatus: null } }],
    people: { u1: 'Dara' },
  })
  open()
  await row('XX-01')
  fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
  const list = await screen.findByRole('dialog', { name: 'Recent activity' })
  fireEvent.click(within(list).getByRole('button', { name: /^Undo: Dara/ }))
  const confirm = await screen.findByRole('dialog', { name: 'Undo this change?' })
  expect(within(confirm).getByText(/^Nothing to undo/)).toBeInTheDocument()
  expect(within(confirm).getByRole('button', { name: 'Undo change' })).toBeDisabled()
})

test('activity groups entries by day and spells out each change, with a Changes / Notes filter', async () => {
  vi.mocked(fetchPackage).mockResolvedValue({
    ...load([section('s1', 1, 'Wall Finishing'), material('x1', 2, 'XX-01', 4, { edits: { po: 9 } }), material('x2', 3, 'XX-02', 8)]),
    log: [
      { id: 8, itemId: 'x1', at: new Date().toISOString(), by: 'u1', kind: 'fields', detail: { po: 9 }, before: { po: 4 } },
      { id: 9, itemId: 'x1', at: new Date().toISOString(), by: 'u1', kind: 'remark', detail: { team: 'pm', body: 'Quote received' }, before: { team: 'pm', week: WEEK, body: '' } },
    ],
    people: { u1: 'Dara' },
  })
  open()
  await row('XX-01')
  fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
  const pop = await screen.findByRole('dialog', { name: 'Recent activity' })
  const today = within(pop).getByRole('region', { name: 'Today' })
  // A day's changes to one material fold into one row (D-80) that opens to the entries.
  const group = within(today).getByRole('button', { name: /Sample panel XX-01.*2 changes · Dara/ })
  expect(within(today).queryByText('Ordered quantity')).toBeNull()
  fireEvent.click(group)
  // The field change reads from → to, and the note shows its text and team.
  const change = within(today).getByText('Ordered quantity').closest('li') as HTMLElement
  expect(within(change).getByText('4')).toHaveClass('mi-ae-from')
  expect(within(change).getByText('9')).toHaveClass('mi-ae-to')
  expect(within(today).getByText('Quote received')).toBeInTheDocument()
  expect(within(today).getAllByRole('button', { name: /Sample panel XX-01/ }).length).toBeGreaterThan(0)
  fireEvent.click(within(pop).getByRole('button', { name: /^Notes/ }))
  expect(within(pop).queryByText('Ordered quantity')).toBeNull()
  expect(within(pop).getByText('Quote received')).toBeInTheDocument()
  // The search narrows by material, person or note text.
  fireEvent.click(within(pop).getByRole('button', { name: /^All/ }))
  fireEvent.change(within(pop).getByRole('searchbox', { name: 'Search activity' }), { target: { value: 'nothing like this' } })
  expect(await within(pop).findByText('No activity matches this search.')).toBeInTheDocument()
  fireEvent.change(within(pop).getByRole('searchbox', { name: 'Search activity' }), { target: { value: 'dara' } })
  expect(await within(pop).findByRole('button', { name: /2 changes · Dara/ })).toBeInTheDocument()
})

test('an omitted material is marked clearly in the List and the panel and is never late', async () => {
  const base = material('x1', 2, 'XX-01', 0)
  vi.mocked(fetchPackage).mockResolvedValue(load([
    section('s1', 1, 'Wall Finishing'),
    { ...base, data: { ...base.data, mark: 'omit', cols: { ...base.data.cols, poPlan: '2025-10-07' } } },
  ]))
  open()
  const x1 = await row('XX-01')
  expect(within(x1).getAllByText('Omitted').length).toBe(2)
  expect(within(x1).queryByText(/^\d+d late$/)).toBeNull()
  fireEvent.click(within(x1).getByRole('button', { name: /Sample panel XX-01$/ }))
  const panel = await screen.findByRole('complementary', { name: 'Sample panel XX-01 details' })
  expect(within(panel).getByRole('note')).toHaveTextContent(/Omitted/)
  expect(within(panel).queryByText('Now')).toBeNull()
})

test('a material splits into batches, shows per-batch Procurement statuses, and updates each batch independently', async () => {
  open()
  const row1 = await row('XX-01')
  fireEvent.click(within(row1).getByRole('button', { name: /^Procurement:/ }))
  const first = await screen.findByRole('dialog', { name: 'Change procurement stage' })
  // Only the step due now flags its missing plan date in red (D-103); later stages keep a neutral Set plan pill.
  expect(first.querySelectorAll('.mi-dp[data-warn]')).toHaveLength(1)
  fireEvent.click(within(first).getByRole('button', { name: 'Split batches' }))
  await waitFor(() => expect(saveFields).toHaveBeenLastCalledWith('x1', expect.objectContaining({ batches: [{ id: 'b1', qty: 2 }, { id: 'b2', qty: 2 }] })))
  fireEvent.click(await within(first).findByRole('tab', { name: /^Batch 1/ }))
  fireEvent.click(within(first).getByRole('button', { name: /^In production/ }))
  fireEvent.click(within(first).getByRole('button', { name: /^Today/ }))
  await waitFor(() => expect(saveFields).toHaveBeenLastCalledWith('x1', expect.objectContaining({ batches: [{ id: 'b1', qty: 2, start: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) }, { id: 'b2', qty: 2 }] })))
  // D-98: a batch still in production adds nothing to Production In Progress.
  expect(vi.mocked(saveFields).mock.calls.at(-1)![1]).not.toHaveProperty('production')
  const x1 = document.querySelector<HTMLElement>('[data-mi-row="x1"]')!
  expect(await within(x1).findByRole('button', { name: 'Batch 1 procurement: In production. Change' })).toBeInTheDocument()
  expect(within(x1).getByRole('button', { name: 'Batch 2 procurement: Ordered. Change' })).toBeInTheDocument()
  // Clicking Batch 2 opens the Procurement popover on the Batch 2 tab and moves only Batch 2 to Shipping.
  fireEvent.click(within(x1).getByRole('button', { name: 'Batch 2 procurement: Ordered. Change' }))
  const pop = await screen.findByRole('dialog', { name: 'Change procurement stage' })
  expect(within(pop).getByRole('tab', { name: /^Batch 2/ })).toHaveAttribute('aria-selected', 'true')
  fireEvent.change(within(pop).getByLabelText('Batch 2 · Shipped plan date'), { target: { value: '2026-12-22' } })
  await waitFor(() => expect(saveFields).toHaveBeenLastCalledWith('x1', expect.objectContaining({ batches: expect.arrayContaining([expect.objectContaining({ id: 'b2', shipPlan: '2026-12-22' })]) })))
  fireEvent.click(within(pop).getByRole('button', { name: /^Shipping/ }))
  fireEvent.click(within(pop).getByRole('button', { name: /^Today/ }))
  await waitFor(() => expect(within(x1).getByRole('button', { name: 'Batch 2 procurement: Shipping. Change' })).toBeInTheDocument())
  expect(within(x1).getByRole('button', { name: 'Batch 1 procurement: In production. Change' })).toBeInTheDocument()
  // One of two batches has finished production: 50%. None has arrived: Shipping On The Way stays 0.
  await waitFor(() => expect(saveFields).toHaveBeenLastCalledWith('x1', expect.objectContaining({ production: 0.5 })))
  expect(vi.mocked(saveFields).mock.calls.at(-1)![1]).not.toHaveProperty('shipping')
})

test('a split material has one tab per batch and no All tab; the shared order can still be set and taken back (D-112)', async () => {
  open()
  const x1 = await row('XX-01')
  fireEvent.click(within(x1).getByRole('button', { name: /^Procurement:/ }))
  const pop = await screen.findByRole('dialog', { name: 'Change procurement stage' })
  // Delivered as one: no tabs.
  expect(within(pop).queryByRole('tablist')).toBeNull()
  fireEvent.click(within(pop).getByRole('button', { name: 'Split batches' }))
  await waitFor(() => expect(within(pop).getAllByRole('tab')).toHaveLength(2))
  expect(within(pop).queryByRole('tab', { name: /All/ })).toBeNull()
  expect(within(pop).getByRole('tab', { name: /^Batch 1/ })).toHaveAttribute('aria-selected', 'true')
  // The order is shared: every batch tab shows its dates and can take it back.
  fireEvent.click(within(pop).getByRole('tab', { name: /^Batch 2/ }))
  expect(within(pop).getByLabelText('Order placed actual date')).toBeInTheDocument()
  // Adding a batch opens it.
  fireEvent.click(within(pop).getByRole('button', { name: 'Add batch' }))
  await waitFor(() => expect(within(pop).getByRole('tab', { name: /^Batch 3/ })).toHaveAttribute('aria-selected', 'true'))
  fireEvent.click(within(pop).getByRole('button', { name: /^Not ordered/ }))
  const confirm = within(pop).getByRole('group', { name: 'Move stage backward?' })
  expect(within(confirm).getByText('All 3 batches')).toBeInTheDocument()
  fireEvent.click(within(confirm).getByRole('button', { name: 'Move back' }))
  await waitFor(() => expect(within(x1).getByRole('button', { name: 'Batch 1 procurement: Not ordered. Change' })).toBeInTheDocument())
})

test('the Submission popover skips the sample and holds its dates (D-111)', async () => {
  open()
  const x1 = await row('XX-01')
  fireEvent.click(within(x1).getByRole('button', { name: /^Submission:/ }))
  const pop = await screen.findByRole('dialog', { name: 'Change submission stage' })
  const sample = within(pop).getByRole('group', { name: 'Sample' })
  expect(within(sample).getByLabelText('Sample submitted plan date')).toBeInTheDocument()
  expect(within(sample).getByLabelText('Sample approved actual date')).toBeInTheDocument()
  fireEvent.click(within(sample).getByRole('button', { name: 'Skip' }))
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', { ssApproved: 'N/A' }))
  expect(await within(sample).findByText('Not required')).toBeInTheDocument()
  expect(within(sample).getByRole('button', { name: 'Require' })).toBeInTheDocument()
})

test('Sort is removed, removing a batch asks to confirm, and splitting from Procurement keeps popover anchored (D-92)', async () => {
  open()
  const x1 = await row('XX-01')
  expect(screen.queryByRole('button', { name: /^Sort/ })).toBeNull()
  // Splitting batches from inside the Procurement popover keeps the dialog open with one tab per batch instead of detaching.
  fireEvent.click(within(x1).getByRole('button', { name: /^Procurement:/ }))
  const procPop = await screen.findByRole('dialog', { name: 'Change procurement stage' })
  fireEvent.click(within(procPop).getByRole('button', { name: 'Split batches' }))
  await waitFor(() => expect(within(procPop).getByRole('tab', { name: /^Batch 1/ })).toBeInTheDocument())
  fireEvent.click(within(procPop).getByRole('tab', { name: /^Batch 2/ }))

  // Removing Batch 2 asks to confirm; Cancel leaves both batches intact, Remove batch deletes it.
  vi.mocked(saveFields).mockClear()
  fireEvent.click(within(procPop).getByRole('button', { name: 'Remove batch 2' }))
  const confirm = within(procPop).getByRole('group', { name: 'Remove Batch 2?' })
  expect(saveFields).not.toHaveBeenCalled()
  fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }))
  fireEvent.click(within(procPop).getByRole('tab', { name: /^Batch 2/ }))
  fireEvent.click(within(procPop).getByRole('button', { name: 'Remove batch 2' }))
  fireEvent.click(within(within(procPop).getByRole('group', { name: 'Remove Batch 2?' })).getByRole('button', { name: 'Remove batch' }))
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', expect.objectContaining({ batches: null })))
  await waitFor(() => expect(within(procPop).queryByRole('tab', { name: /^Batch 2/ })).toBeNull())
})

test('missing plan dates are highlighted in the List and on the step due now, without a Missing plan toolbar chip (D-100, D-103)', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(load([
    section('s1', 1, 'Wall Finishing'),
    material('x1', 2, 'XX-01', 4),
    material('x2', 3, 'XX-02', 4, { data: { ...material('x2', 3, 'XX-02', 4).data, cols: { ...material('x2', 3, 'XX-02', 4).data.cols, arrPlan: '2026-12-20' } } }),
  ]))
  open()
  const x1 = await row('XX-01')
  expect(within(x1).getByRole('button', { name: /^Set plan date/ })).toHaveAttribute('data-tone', 'missing')
  expect(screen.queryByRole('button', { name: /^Missing plan/ })).toBeNull()

  fireEvent.click(within(x1).getByRole('button', { name: /Sample panel XX-01$/ }))
  const panel = await screen.findByRole('complementary', { name: 'Sample panel XX-01 details' })
  expect(panel.querySelectorAll('.mi-tx-static[data-warn]')).toHaveLength(1)

  fireEvent.click(within(x1).getByRole('button', { name: /^Procurement:/ }))
  const pop = await screen.findByRole('dialog', { name: 'Change procurement stage' })
  const plan = within(pop).getByLabelText('Production started plan date')
  expect(plan.closest('.mi-dp')).toHaveAttribute('data-warn')
  fireEvent.change(plan, { target: { value: '2026-12-10' } })
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', { startPlan: '2026-12-10' }))
})

test('there is no sheet-wide Reset week; only each material resets its own week (D-103)', async () => {
  vi.mocked(fetchPackage).mockResolvedValue({
    ...load([
      section('s1', 1, 'Wall Finishing'),
      material('x1', 2, 'XX-01', 4, { edits: { po: 9 }, changedWeek: WEEK, weekEdits: {} }),
    ]),
    log: [{ id: 12, itemId: 'x1', at: NOW, by: 'u1', kind: 'fields', detail: { po: 9 }, before: { po: null } }],
    people: { u1: 'Dara' },
  })
  open()
  const x1 = await row('XX-01')
  fireEvent.click(screen.getByRole('button', { name: /^Changed this week/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
  const pop = await screen.findByRole('dialog', { name: 'Recent activity' })
  expect(within(pop).queryByRole('button', { name: /Reset week/ })).toBeNull()
  expect(screen.queryByRole('button', { name: /^Reset week/ })).toBeNull()
  expect(within(x1).getByRole('button', { name: "Reset this week's changes" })).toBeInTheDocument()
  expect(resetSheetWeek).not.toHaveBeenCalled()
})

test('Add material creates a new item in the selected section and opens its panel (D-100)', async () => {
  open()
  await row('XX-01')
  fireEvent.click(screen.getByRole('button', { name: 'Add material' }))
  const dialog = await screen.findByRole('dialog', { name: 'Add material' })
  fireEvent.change(within(dialog).getByLabelText(/^Description/), { target: { value: 'Custom brass trim' } })
  fireEvent.change(within(dialog).getByLabelText('Code'), { target: { value: 'ID-BR-99' } })
  fireEvent.change(within(dialog).getByLabelText('BOQ quantity'), { target: { value: '120' } })
  fireEvent.change(within(dialog).getByLabelText('Order by'), { target: { value: '2026-12-18' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add material' }))
  await waitFor(() => expect(createMatItem).toHaveBeenCalledWith({
    package: 'bp03',
    sheet: 'id',
    sectionId: 's1',
    cols: expect.objectContaining({ description: 'Custom brass trim', code: 'ID-BR-99', poPlan: '2026-12-18', msStatus: 'Not Yet Submit' }),
    total: 120,
  }))
  expect(await screen.findByRole('complementary', { name: 'Custom brass trim details' })).toBeInTheDocument()
})

test('an active material can be switched to Omitted after confirming, and restored from the Detail Panel (D-100, D-105)', async () => {
  open()
  const x1 = await row('XX-01')
  fireEvent.click(within(x1).getByRole('button', { name: /Sample panel XX-01$/ }))
  const panel = await screen.findByRole('complementary', { name: 'Sample panel XX-01 details' })
  fireEvent.click(within(panel).getByRole('button', { name: 'Omit' }))
  // Omitting asks first; Cancel changes nothing.
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'Omit this material?' })).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Omit this material?' })).toBeNull())
  expect(saveFields).not.toHaveBeenCalled()
  fireEvent.click(within(panel).getByRole('button', { name: 'Omit' }))
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'Omit this material?' })).getByRole('button', { name: 'Omit material' }))
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', { mark: 'omit' }))
  expect(within(panel).getByRole('note')).toHaveTextContent(/Omitted/)
  expect(within(x1).getAllByText('Omitted').length).toBe(2)

  fireEvent.click(within(panel).getByRole('button', { name: 'Restore material' }))
  await waitFor(() => expect(saveFields).toHaveBeenLastCalledWith('x1', { mark: null }))
  expect(within(panel).queryByRole('note')).toBeNull()
})

test('switching Procurement stage backward asks to confirm before clearing progress (D-101)', async () => {
  open()
  const x1 = await row('XX-01')
  fireEvent.click(within(x1).getByRole('button', { name: /^Procurement: Ordered/ }))
  const pop = await screen.findByRole('dialog', { name: 'Change procurement stage' })
  fireEvent.click(within(pop).getByRole('button', { name: /^Not ordered/ }))
  const ask = within(pop).getByRole('group', { name: 'Move stage backward?' })
  expect(saveFields).not.toHaveBeenCalled()
  fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }))
  expect(saveFields).not.toHaveBeenCalled()
  fireEvent.click(within(pop).getByRole('button', { name: /^Not ordered/ }))
  fireEvent.click(within(pop).getByRole('button', { name: 'Move back' }))
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', expect.objectContaining({ po: 0 })))
  expect(within(x1).getByRole('button', { name: /^Procurement: Not ordered/ })).toBeInTheDocument()
})

test('each changed item can reset its own changes for this week from the List row or Detail Panel (D-101)', async () => {
  vi.mocked(fetchPackage).mockResolvedValue({
    ...load([
      section('s1', 1, 'Wall Finishing'),
      material('x1', 2, 'XX-01', 4, { edits: { po: 9 }, changedWeek: WEEK, weekEdits: {} }),
      material('x2', 3, 'XX-02', 8, { edits: { po: 12 }, changedWeek: WEEK, weekEdits: {} }),
    ]),
    log: [
      { id: 12, itemId: 'x1', at: NOW, by: 'u1', kind: 'fields', detail: { po: 9 }, before: { po: null } },
      { id: 13, itemId: 'x2', at: NOW, by: 'u1', kind: 'fields', detail: { po: 12 }, before: { po: null } },
    ],
    people: { u1: 'Dara' },
  })
  vi.mocked(resetItemWeekApi).mockResolvedValue({ itemId: 'x1', week: WEEK, edits: {}, updatedAt: NOW, resetRemarks: 1, deletedLogs: 1 })
  open()
  const x1 = await row('XX-01')
  const x2 = await row('XX-02')
  expect(within(screen.getByRole('button', { name: /^Changed this week/ })).getByText('2')).toBeInTheDocument()
  // Trigger per-item reset from the List row for XX-01 only.
  fireEvent.click(within(x1).getByRole('button', { name: "Reset this week's changes" }))
  const confirm = await screen.findByRole('dialog', { name: "Reset this week's changes?" })
  expect(resetItemWeekApi).not.toHaveBeenCalled()
  fireEvent.click(within(confirm).getByRole('button', { name: 'Reset item' }))
  await waitFor(() => expect(resetItemWeekApi).toHaveBeenCalledExactlyOnceWith('x1'))
  // XX-01 is no longer Changed; XX-02 stays Changed and still shows Reset week in its Detail Panel.
  expect(within(x1).queryByText('Changed')).toBeNull()
  expect(within(x2).getByText('Changed')).toBeInTheDocument()
  expect(within(screen.getByRole('button', { name: /^Changed this week/ })).getByText('1')).toBeInTheDocument()

  fireEvent.click(within(x2).getByRole('button', { name: /Sample panel XX-02$/ }))
  const panel = await screen.findByRole('complementary', { name: 'Sample panel XX-02 details' })
  expect(within(panel).getByRole('button', { name: 'Reset week' })).toBeInTheDocument()
})

test('people can upload Submission image and Approved sample photos directly from the Detail Panel (D-110)', async () => {
  open()
  const x1 = await row('XX-01')
  fireEvent.click(within(x1).getByRole('button', { name: /Sample panel XX-01$/ }))
  const panel = await screen.findByRole('complementary', { name: 'Sample panel XX-01 details' })
  // Even with 0 photos, the Photos section is shown with direct upload controls for both groups.
  const subRegion = within(panel).getByRole('region', { name: 'Submission image' })
  const sampleRegion = within(panel).getByRole('region', { name: 'Approved sample' })
  const subFile = new File(['img'], 'sub.png', { type: 'image/png' })
  fireEvent.change(within(subRegion).getByLabelText('Add Submission image photo'), { target: { files: [subFile] } })
  await waitFor(() => expect(uploadMatImage).toHaveBeenCalledWith('x1', 'image', subFile))
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', { image: ['storage:x1/image/new.webp'] }))

  // Uploading into Approved sample when saveFields rejects cleans up the uploaded storage object and surfaces the error.
  vi.mocked(uploadMatImage).mockResolvedValueOnce('storage:x1/sample/fail.webp')
  vi.mocked(saveFields).mockRejectedValueOnce(new Error('Network down'))
  const sampleFile = new File(['smp'], 'sample.png', { type: 'image/png' })
  fireEvent.change(within(sampleRegion).getByLabelText('Add Approved sample photo'), { target: { files: [sampleFile] } })
  await waitFor(() => expect(deleteMatImages).toHaveBeenCalledWith(['storage:x1/sample/fail.webp']))
  expect(await within(panel).findByRole('alert')).toHaveTextContent('Network down')
})

test('Add material cascades Section -> Location -> Category and lets users add a category or location separately (D-110)', async () => {
  const head = (id: string, pos: number, no: string, name: string, level: number, end: number): MatItem =>
    ({ ...section(id, pos, '', { level, end }), data: { cols: { no, description: name }, cells: {}, level, end } })
  vi.mocked(fetchPackage).mockResolvedValue(load([
    head('s1', 1, '1', 'Wall Finishing', 0, 5),
    head('s11', 2, '1.1', 'GF Lobby', 1, 5),
    head('s111', 3, '1.1.1', 'Stone/Marble', 2, 4),
    material('x1', 4, 'XX-01', 4),
    head('s112', 5, '1.1.2', 'Wallpaper', 2, 5),
  ]))
  open()
  await row('XX-01')
  fireEvent.click(screen.getByRole('button', { name: 'Add material' }))
  const dialog = await screen.findByRole('dialog', { name: 'Add material' })

  // Material tab selects cascading Section -> Location -> Material category (picking s112 puts the material inside 1.1.2).
  fireEvent.change(within(dialog).getByLabelText('Material category'), { target: { value: 's112' } })
  fireEvent.change(within(dialog).getByLabelText(/^Description/), { target: { value: 'Textured vinyl' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add material' }))
  await waitFor(() => expect(createMatItem).toHaveBeenCalledWith(expect.objectContaining({
    sectionId: 's112',
    cols: expect.objectContaining({ description: 'Textured vinyl' }),
  })))

  // Reopen and go to the new-category page: auto-suggests 1.1.3 under 1.1 GF Lobby and creates the category separately.
  fireEvent.click(screen.getByRole('button', { name: 'Add material' }))
  const catDialog = await screen.findByRole('dialog', { name: 'Add material' })
  expect(within(catDialog).queryByRole('tab')).toBeNull()
  fireEvent.change(within(catDialog).getByLabelText(/^Description/), { target: { value: 'Kept while away' } })
  fireEvent.click(within(catDialog).getByRole('button', { name: '+ New category' }))
  // Back returns to the material form with what was typed still there (D-111).
  fireEvent.click(within(catDialog).getByRole('button', { name: 'Back' }))
  expect(within(catDialog).getByLabelText(/^Description/)).toHaveValue('Kept while away')
  expect(within(catDialog).queryByRole('button', { name: 'Back' })).toBeNull()
  fireEvent.click(within(catDialog).getByRole('button', { name: '+ New category' }))
  expect(within(catDialog).getByLabelText('No.')).toHaveValue('1.1.3')
  fireEvent.change(within(catDialog).getByLabelText('Category name *'), { target: { value: 'Glass / Mirror' } })
  fireEvent.click(within(catDialog).getByRole('button', { name: 'Add category' }))
  await waitFor(() => expect(createMatSection).toHaveBeenCalledWith({
    package: 'bp03', sheet: 'id', parentId: 's11', name: 'Glass / Mirror', no: '1.1.3',
  }))
  expect(await screen.findByText('Glass / Mirror')).toBeInTheDocument()

  // The new-location page: auto-suggests 1.2 under 1 Wall Finishing and creates the location separately.
  vi.mocked(createMatSection).mockResolvedValueOnce({
    section: { id: 'bp03-id-sec-loc2', package: 'bp03', sheet: 'id', pos: 999999, kind: 'section', data: { cols: { no: '1.2', description: 'L10-L11 WC' }, cells: {}, level: 1 }, edits: {}, updatedAt: NOW },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Add material' }))
  const locDialog = await screen.findByRole('dialog', { name: 'Add material' })
  fireEvent.click(within(locDialog).getByRole('button', { name: '+ New location' }))
  expect(within(locDialog).getByLabelText('No.')).toHaveValue('1.2')
  fireEvent.change(within(locDialog).getByLabelText('Location name *'), { target: { value: 'L10-L11 WC' } })
  fireEvent.click(within(locDialog).getByRole('button', { name: 'Add location' }))
  await waitFor(() => expect(createMatSection).toHaveBeenLastCalledWith({
    package: 'bp03', sheet: 'id', parentId: 's1', name: 'L10-L11 WC', no: '1.2',
  }))
  expect(await screen.findByText('L10-L11 WC')).toBeInTheDocument()
})

test('scrolling to leaf materials freezes the related Section, Location, and Material category headers (D-110)', async () => {
  const head = (id: string, pos: number, no: string, name: string, level: number, end: number): MatItem =>
    ({ ...section(id, pos, '', { level, end }), data: { cols: { no, description: name }, cells: {}, level, end } })
  vi.mocked(fetchPackage).mockResolvedValue(load([
    head('s1', 1, '1', 'Wall Finishing', 0, 4),
    head('s11', 2, '1.1', 'L10-L11 WC', 1, 4),
    head('s111', 3, '1.1.1', 'Glass / Mirror', 2, 4),
    material('x1', 4, 'XX-01', 4),
  ]))
  open()
  await row('XX-01')

  const scroller = document.querySelector('.mi') as HTMLElement
  const body = document.querySelector('.mi-list-body') as HTMLElement
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 800, left: 0, right: 1200, width: 1200, height: 800, x: 0, y: 0, toJSON: () => ({}) })

  // At top: body starts below the header -> no frozen context bar.
  vi.spyOn(body, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 320, left: 0, right: 1200, width: 1200, height: 220, x: 0, y: 100, toJSON: () => ({}) })
  fireEvent.scroll(scroller)
  expect(screen.queryByRole('region', { name: 'Current section' })).toBeNull()

  // Scrolled past the 3 section headers so the leaf row sits below targetY -> shows full Section > Location > Category trail.
  vi.spyOn(body, 'getBoundingClientRect').mockReturnValue({ top: -120, bottom: 100, left: 0, right: 1200, width: 1200, height: 220, x: 0, y: -120, toJSON: () => ({}) })
  const kids = Array.from(body.children) as HTMLElement[]
  const rects = [[-120, -80], [-80, -40], [-40, 0], [0, 80]] as const
  kids.forEach((el, idx) => {
    const [top, bottom] = rects[idx]!
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ top, bottom, left: 0, right: 1200, width: 1200, height: bottom - top, x: 0, y: top, toJSON: () => ({}) })
  })
  fireEvent.scroll(scroller)

  const ctxBar = await screen.findByRole('region', { name: 'Current section' })
  expect(within(ctxBar).getByRole('button', { name: /Wall Finishing/ })).toBeInTheDocument()
  expect(within(ctxBar).getByRole('button', { name: /L10-L11 WC/ })).toBeInTheDocument()
  expect(within(ctxBar).getByRole('button', { name: /^1\.1\.1\s*Glass \/ Mirror$/ })).toBeInTheDocument()
  expect(within(ctxBar).getByRole('button', { name: 'Collapse Glass / Mirror' })).toBeInTheDocument()

  // Scrolling back to the top hides the frozen context bar.
  vi.spyOn(body, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 320, left: 0, right: 1200, width: 1200, height: 220, x: 0, y: 100, toJSON: () => ({}) })
  fireEvent.scroll(scroller)
  expect(screen.queryByRole('region', { name: 'Current section' })).toBeNull()
})

test('a material is deleted only after confirming, and a failure keeps the question open (D-113)', async () => {
  vi.mocked(deleteMatItem).mockRejectedValueOnce(new Error('No connection')).mockResolvedValue()
  open()
  fireEvent.click(within(await row('XX-01')).getByRole('button', { name: 'Sample panel XX-01' }))
  const panel = await screen.findByRole('complementary', { name: 'Sample panel XX-01 details' })
  const ask = () => fireEvent.click(within(panel).getByRole('button', { name: 'Delete' }))
  ask()
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'Delete this material?' })).getByRole('button', { name: 'Cancel' }))
  expect(deleteMatItem).not.toHaveBeenCalled()
  ask()
  const confirm = await screen.findByRole('dialog', { name: 'Delete this material?' })
  fireEvent.click(within(confirm).getByRole('button', { name: 'Delete material' }))
  expect(await within(confirm).findByRole('alert')).toHaveTextContent('No connection')
  fireEvent.click(within(confirm).getByRole('button', { name: 'Delete material' }))
  await waitFor(() => expect(screen.queryByText('Sample panel XX-01')).toBeNull())
  expect(deleteMatItem).toHaveBeenLastCalledWith('x1')
  expect(screen.getByText('Material deleted')).toBeInTheDocument()
  expect(screen.getByText('Sample panel XX-02')).toBeInTheDocument()
})

test('sections, locations and categories offer no delete (D-113)', async () => {
  open()
  await row('XX-01')
  fireEvent.click(screen.getByRole('button', { name: 'Add material' }))
  const form = await screen.findByRole('dialog', { name: 'Add material' })
  expect(within(form).queryByRole('button', { name: /delete/i })).toBeNull()
})

test('clearing a date offers Undo above the popover, which stays open (D-113)', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(load([
    section('s1', 1, 'Wall Finishing'),
    material('x1', 2, 'XX-01', 4, { edits: { msApprovedPlan: '2026-12-30' } }),
    material('x2', 3, 'XX-02', 0),
  ]))
  open()
  fireEvent.click(within(await row('XX-01')).getByRole('button', { name: /^Submission: / }))
  const pop = await screen.findByRole('dialog', { name: 'Change submission stage' })
  fireEvent.click(within(pop).getByRole('button', { name: 'Clear Material approved plan date' }))
  const toast = (await screen.findByText('Plan date cleared')).closest('.mi-toast') as HTMLElement
  expect(toast.parentElement).toBe(document.body)
  const undo = within(toast).getByRole('button', { name: 'Undo' })
  fireEvent.pointerDown(undo)
  fireEvent.click(undo)
  expect(screen.getByRole('dialog', { name: 'Change submission stage' })).toBeInTheDocument()
  expect(await screen.findByText('Undone')).toBeInTheDocument()
  await waitFor(() => expect(saveFields).toHaveBeenCalledTimes(2))
})

test('"Set plan date" on the timeline opens the status selector on the missing date (D-113)', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(load([
    section('s1', 1, 'Wall Finishing'),
    material('x1', 2, 'XX-01', 4),
  ]))
  open()
  const first = await row('XX-01')
  const label = within(first).getByRole('button', { name: /^Set plan date/ }).getAttribute('aria-label')!
  fireEvent.click(within(first).getByRole('button', { name: label }))
  // Its quantity is ordered, so the step waiting for a date is the start of production, in Procurement.
  expect(label).toBe('Set plan date: Start production')
  const proc = await screen.findByRole('dialog', { name: 'Change procurement stage' })
  await waitFor(() => expect(within(proc).getByLabelText('Production started plan date')).toHaveFocus())
  fireEvent.change(within(proc).getByLabelText('Production started plan date'), { target: { value: '2026-12-15' } })
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', expect.objectContaining({ startPlan: '2026-12-15' })))
  expect(within(first).queryByRole('button', { name: /^Set plan date/ })).toBeNull()
  expect(screen.getByRole('dialog', { name: 'Change procurement stage' })).toBeInTheDocument()
})

test('"Set plan date" for a material not yet submitted opens Submission on the approval plan date (D-113, D-156)', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(load([
    section('s1', 1, 'Wall Finishing'),
    material('x1', 2, 'XX-01', 0, { data: { ...material('x1', 2, 'XX-01', 0).data, cols: { code: 'XX-01', description: 'Sample panel XX-01', msStatus: 'Not Yet Submit' } } }),
  ]))
  open()
  const first = await row('XX-01')
  fireEvent.click(within(first).getByRole('button', { name: 'Set plan date: Submit material' }))
  const sub = await screen.findByRole('dialog', { name: 'Change submission stage' })
  await waitFor(() => expect(within(sub).getByLabelText('Material approved plan date')).toHaveFocus())
  fireEvent.change(within(sub).getByLabelText('Material approved plan date'), { target: { value: '2026-12-30' } })
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', expect.objectContaining({ msApprovedPlan: '2026-12-30' })))
  expect(within(first).queryByRole('button', { name: /^Set plan date/ })).toBeNull()
})

test('Submission selector keeps Plan only on Approved, Actual on other statuses, and Get approval counts down to the approval plan date (D-156)', async () => {
  const { addDaysIso, todayIso } = await import('./stage')
  const today = todayIso()
  const submittedOn = addDaysIso(today, -1)
  const planOn = addDaysIso(today, 5)
  vi.mocked(fetchPackage).mockResolvedValue(load([
    section('s1', 1, 'Wall Finishing'),
    material('x1', 2, 'XX-01', 0, {
      data: {
        ...material('x1', 2, 'XX-01', 0).data,
        cols: { code: 'XX-01', description: 'Sample panel XX-01', msStatus: 'Under Review', msActual: submittedOn },
      },
    }),
  ]))
  open()
  const first = await row('XX-01')

  // Without an approval plan date, Get approval does not auto-count +14d Expected; it asks to set the plan date.
  expect(within(first).getByRole('button', { name: 'Set plan date: Get approval' })).toBeInTheDocument()
  fireEvent.click(within(first).getByRole('button', { name: /^Timeline:/ }))
  const tlBefore = await screen.findByRole('dialog', { name: 'Timeline' })
  expect(within(tlBefore).getByText('Get approval')).toBeInTheDocument()
  expect(within(tlBefore).queryByText(/Expected/)).toBeNull()
  expect(within(tlBefore).getAllByText('No plan date').length).toBeGreaterThan(0)
  fireEvent.keyDown(document, { key: 'Escape' })

  // Clicking Set plan date opens Submission focused on Approved's Plan box.
  fireEvent.click(within(first).getByRole('button', { name: 'Set plan date: Get approval' }))
  const sub = await screen.findByRole('dialog', { name: 'Change submission stage' })
  const reviewRow = sub.querySelector('.mi-stagerow[data-stage="review"]') as HTMLElement
  const approvedRow = sub.querySelector('.mi-stagerow[data-stage="approved"]') as HTMLElement
  // Under review has Actual only (no Plan input); Approved has Plan input.
  expect(within(reviewRow).queryByLabelText('Material submitted plan date')).toBeNull()
  expect(within(reviewRow).getByLabelText('Material submitted actual date')).toHaveValue(submittedOn)
  expect(within(approvedRow).getByLabelText('Material approved plan date')).toHaveFocus()
  expect(within(approvedRow).queryByLabelText('Material approved actual date')).toBeNull()

  // Setting the approval plan date saves msApprovedPlan and drives the Get approval countdown.
  fireEvent.change(within(approvedRow).getByLabelText('Material approved plan date'), { target: { value: planOn } })
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', expect.objectContaining({ msApprovedPlan: planOn })))
  expect(within(first).queryByRole('button', { name: /^Set plan date/ })).toBeNull()
  expect(within(first).getByText('In 5d')).toBeInTheDocument()

  // Timeline popover now shows the countdown and Plan date (not Expected).
  fireEvent.keyDown(document, { key: 'Escape' })
  fireEvent.click(within(first).getByRole('button', { name: /^Timeline:/ }))
  const tlAfter = await screen.findByRole('dialog', { name: 'Timeline' })
  expect(within(tlAfter).getByText('In 5d')).toBeInTheDocument()
  expect(within(tlAfter).queryByText(/Expected/)).toBeNull()
  expect(within(tlAfter).getByText(/^Plan /)).toBeInTheDocument()
})

test('overview header bar shows renamed filters, collapsed stages toggle, and + Plan / + Actual placeholders (D-115)', async () => {
  open()
  const x1 = await row('XX-01')
  const overview = screen.getByRole('region', { name: 'Overview' })
  for (const label of ['Late', 'Due in 14 days', 'No changes for 2+ wks']) {
    expect(within(overview).getByRole('button', { name: new RegExp(`^${label.replace('+', '\\+')}`) })).toBeInTheDocument()
  }
  expect(within(overview).getByText('0 of 2 on site · 0% delivered')).toBeInTheDocument()
  // Stages tray starts collapsed; clicking All stages expands the stage filter pills.
  const toggle = within(overview).getByRole('button', { name: 'All stages' })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(within(overview).queryByRole('group', { name: 'Filter by stage' })).toBeNull()
  fireEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  const stages = within(overview).getByRole('group', { name: 'Filter by stage' })
  const ordered = within(stages).getByRole('button', { name: /^Ordered/ })
  fireEvent.click(ordered)
  expect(ordered).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(toggle)
  expect(within(overview).queryByRole('group', { name: 'Filter by stage' })).toBeNull()

  // Status selector uses "+ Plan" and "+ Actual" placeholders for missing dates.
  fireEvent.click(within(x1).getByRole('button', { name: /^Procurement:/ }))
  const pop = await screen.findByRole('dialog', { name: 'Change procurement stage' })
  expect(within(pop).getAllByText('+ Plan').length).toBeGreaterThan(0)
  expect(within(pop).getAllByText('+ Actual').length).toBeGreaterThan(0)
})

test('the MEP add form is built around systems: next number, source and one-tap units (D-117)', async () => {
  const mep = (m: MatItem): MatItem => ({ ...m, sheet: 'mep' })
  const system: MatItem = { ...section('m1', 1, '', { level: 0, end: 2 }), sheet: 'mep', data: { cols: { no: '1', description: 'ACMV SYSTEM' }, cells: {}, level: 0, end: 2 } }
  const fcu = mep(material('x1', 2, 'FCU', 4))
  fcu.data = { ...fcu.data, cols: { ...fcu.data.cols, no: '1.1', unit: 'set', source: 'VMEP Sub', brand: 'Hisense' } }
  vi.mocked(fetchPackage).mockResolvedValue(load([system, fcu]))
  open()
  fireEvent.click(await screen.findByRole('button', { name: 'MEP Material' }))
  await row('FCU')
  fireEvent.click(screen.getByRole('button', { name: 'Add material' }))
  const dialog = await screen.findByRole('dialog', { name: 'Add material' })
  expect(within(dialog).getByLabelText('System')).toHaveValue('m1')
  expect(within(dialog).queryByLabelText('Location')).toBeNull()
  expect(within(dialog).queryByLabelText('Owner (PIC)')).toBeNull()
  expect(within(dialog).getByLabelText('No.')).toHaveValue('1.2')
  fireEvent.change(within(dialog).getByLabelText(/^Description/), { target: { value: 'FCU valves' } })
  fireEvent.click(within(within(dialog).getByRole('group', { name: 'Common sources' })).getByRole('button', { name: 'VMEP Sub' }))
  fireEvent.click(within(within(dialog).getByRole('group', { name: 'Common units' })).getByRole('button', { name: 'set' }))
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add material' }))
  await waitFor(() => expect(createMatItem).toHaveBeenCalledWith(expect.objectContaining({
    sheet: 'mep', sectionId: 'm1',
    cols: expect.objectContaining({ description: 'FCU valves', no: '1.2', source: 'VMEP Sub', unit: 'set' }),
  })))
})

test('the Submission selector lists Not required first without changing the track order (D-117)', async () => {
  open()
  fireEvent.click(within(await row('XX-01')).getByRole('button', { name: /^Submission: / }))
  const pop = await screen.findByRole('dialog', { name: 'Change submission stage' })
  expect([...pop.querySelectorAll('.mi-stagerow[data-stage]')].map((el) => el.getAttribute('data-stage'))).toEqual(['notreq', 'notsub', 'review', 'revise', 'approved'])
})

test('selecting text or copying a past week note keeps the note popover open', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  open()
  const x1 = await row('XX-01')
  fireEvent.click(within(x1).getByRole('button', { name: /^Purchase notes:/ }))
  const pop = await screen.findByRole('dialog', { name: "This week's note" })
  const past = within(pop).getByRole('list', { name: 'Earlier Purchase notes' })
  const noteText = within(past).getByText('Lead time 3 weeks')

  // Background scroll while dragging to select inside the popover must not close it.
  fireEvent.pointerDown(noteText)
  fireEvent.scroll(document.querySelector('.mi')!)
  expect(screen.getByRole('dialog', { name: "This week's note" })).toBeInTheDocument()
  fireEvent.pointerUp(document.body)

  // Copy button on past note copies its text and leaves the popover open.
  fireEvent.click(within(past).getByRole('button', { name: 'Copy Last week note' }))
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('Lead time 3 weeks'))
  expect(screen.getByRole('dialog', { name: "This week's note" })).toBeInTheDocument()
  expect(within(past).getByRole('button', { name: 'Copied' })).toBeInTheDocument()
})

test('pressing on the note card keeps it open; pressing outside or scrolling the page closes it', async () => {
  const { container } = open()
  // The app's <main> is focusable (the skip link's target), so it is where focus lands from anything that cannot hold it.
  container.tabIndex = -1
  const x1 = await row('XX-01')
  const openNote = async () => {
    fireEvent.click(within(x1).getByRole('button', { name: /^Purchase notes:/ }))
    const pop = await screen.findByRole('dialog', { name: "This week's note" })
    await waitFor(() => expect(within(pop).getByRole('textbox')).toHaveFocus())
    return pop
  }
  // jsdom moves no focus on a press; a browser gives it to the nearest focusable ancestor.
  const press = (el: Element) => {
    fireEvent.pointerDown(el)
    act(() => el.closest<HTMLElement>('button,input,textarea,[tabindex]')?.focus())
    fireEvent.pointerUp(el)
  }

  const pop = await openNote()
  const past = within(pop).getByRole('list', { name: 'Earlier Purchase notes' })
  press(within(past).getByText('Lead time 3 weeks'))
  press(within(pop).getByText('Purchase notes'))
  expect(pop).toBeInTheDocument()

  press(container)
  expect(screen.queryByRole('dialog', { name: "This week's note" })).toBeNull()

  // Text left selected in the card does not pin it open once the page is scrolled.
  const again = await openNote()
  const noteText = within(again).getByText('Lead time 3 weeks')
  press(noteText)
  getSelection()!.selectAllChildren(noteText)
  await new Promise((done) => setTimeout(done, 200))
  fireEvent.scroll(document.querySelector('.mi')!)
  expect(screen.queryByRole('dialog', { name: "This week's note" })).toBeNull()
})

test('switching owner asks for confirmation before saving', async () => {
  const pic = (id: string, pos: number, code: string, name: string) => {
    const m = material(id, pos, code, 4)
    return { ...m, data: { ...m.data, cols: { ...m.data.cols, pic: name } } }
  }
  vi.mocked(fetchPackage).mockResolvedValue(load([
    section('s1', 1, 'Wall Finishing'),
    pic('x1', 2, 'XX-01', 'Sitha'), pic('x2', 3, 'XX-02', 'EangKheng'),
  ]))
  open()
  fireEvent.click(within(await row('XX-01')).getByRole('button', { name: /Sample panel XX-01$/ }))
  const panel = await screen.findByRole('complementary', { name: 'Sample panel XX-01 details' })
  fireEvent.click(within(panel).getByRole('button', { name: 'Owner: Sitha. Change' }))
  const pop = await screen.findByRole('dialog', { name: 'Change owner' })

  // Picking a different owner asks to confirm instead of saving immediately.
  fireEvent.click(within(pop).getByRole('button', { name: 'Eangkheng' }))
  expect(saveFields).not.toHaveBeenCalled()
  const confirm = within(pop).getByRole('group', { name: 'Switch owner?' })
  expect(confirm).toHaveTextContent('Sitha')
  expect(confirm).toHaveTextContent('Eangkheng')

  // Cancel returns to the owner list without saving.
  fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }))
  expect(saveFields).not.toHaveBeenCalled()
  expect(within(pop).getByRole('button', { name: 'Eangkheng' })).toBeInTheDocument()

  // Clicking the current owner closes without saving or confirming.
  fireEvent.click(within(pop).getByRole('button', { name: 'Sitha' }))
  expect(saveFields).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog', { name: 'Change owner' })).toBeNull()

  // Confirming switches the owner.
  fireEvent.click(within(panel).getByRole('button', { name: 'Owner: Sitha. Change' }))
  const pop2 = await screen.findByRole('dialog', { name: 'Change owner' })
  fireEvent.click(within(pop2).getByRole('button', { name: 'Eangkheng' }))
  fireEvent.click(within(pop2).getByRole('button', { name: 'Switch owner' }))
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', { pic: 'Eangkheng' }))
  expect(screen.queryByRole('dialog', { name: 'Change owner' })).toBeNull()
})

test('changing an unordered item to In production, Waiting for shipment, or Shipping omits null batch qty so the server accepts it (D-137)', async () => {
  vi.mocked(fetchPackage).mockResolvedValue(load([
    section('s1', 1, 'Ironmongery'),
    material('u1', 2, 'IR-07', 0),
    material('u2', 3, 'HW-05', 0),
    material('u3', 4, 'GL-01', 0),
  ]))
  open()

  const pick = async (code: string, target: RegExp) => {
    const r = await row(code)
    fireEvent.click(within(r).getByRole('button', { name: /^Procurement: Not ordered/ }))
    const pop = await screen.findByRole('dialog', { name: 'Change procurement stage' })
    fireEvent.click(within(pop).getByRole('button', { name: target }))
    fireEvent.click(within(pop).getByRole('button', { name: /^Today/ }))
    await waitFor(() => expect(saveFields).toHaveBeenCalled())
    return vi.mocked(saveFields).mock.calls.at(-1)!
  }

  for (const [code, label, id] of [
    ['IR-07', /^In production/, 'u1'],
    ['HW-05', /^Waiting for shipment/, 'u2'],
    ['GL-01', /^Shipping/, 'u3'],
  ] as const) {
    const [savedId, patch] = await pick(code, label)
    expect(savedId).toBe(id)
    expect(Array.isArray(patch.batches)).toBe(true)
    const wire = JSON.parse(JSON.stringify(patch.batches)) as Record<string, unknown>[]
    expect(wire[0]).not.toHaveProperty('qty')
    expect(patch).toMatchObject({ po: 10, poActual: expect.stringMatching(/^\d{4}-/) })
  }
})

test('note week windows stay compact across a month boundary', async () => {
  const pkg: MatPackage = {
    ...load([section('s1', 1, 'Wall Finishing'), material('x1', 2, 'XX-01', 4)]),
    week: '2026-11-29', now: '2026-11-29T03:00:00.000Z',
    remarks: [
      { itemId: 'x1', team: 'purchase', weekStart: '2026-11-15', body: 'Budget checked' },
      { itemId: 'x1', team: 'purchase', weekStart: '2026-11-22', body: 'Lead time 3 weeks' },
    ],
  }
  vi.mocked(fetchPackage).mockResolvedValue(pkg)
  open()
  const x1 = await row('XX-01')
  expect(within(x1).getByText('Lead time 3 weeks')).toHaveAttribute('title', expect.stringMatching(/^Last week · 22 – 28 Nov/))
  fireEvent.click(within(x1).getByRole('button', { name: /^Purchase notes:/ }))
  const pop = await screen.findByRole('dialog', { name: "This week's note" })
  const past = within(pop).getByRole('list', { name: 'Earlier Purchase notes' })
  expect(past).toHaveTextContent('Last week · 22 – 28 Nov')
  expect(past).toHaveTextContent('15 – 21 Nov')
  expect(past).not.toHaveTextContent('Week of')
  expect(within(pop).getByText('29 Nov – 5 Dec')).toBeInTheDocument()
  expect(within(pop).getByRole('button', { name: 'Copy 15 – 21 Nov note' })).toBeInTheDocument()
})

test('the panel Notes section shows the week window and the history windows', async () => {
  open()
  const x1 = await row('XX-01')
  fireEvent.click(within(x1).getByRole('button', { name: 'Sample panel XX-01' }))
  const panel = await screen.findByRole('complementary', { name: 'Sample panel XX-01 details' })
  expect(within(panel).getByText('This week')).toBeInTheDocument()
  expect(within(panel).getByText('15 – 21 Nov')).toBeInTheDocument()
  const thread = within(panel).getByRole('list', { name: 'Earlier Purchase notes' })
  expect(thread).toHaveTextContent('Last week · 8 – 14 Nov')
  expect(thread).toHaveTextContent('1 – 7 Nov')
  expect(thread).not.toHaveTextContent('Week of')
  expect(within(thread).getByRole('button', { name: 'Copy 1 – 7 Nov note' })).toBeInTheDocument()
})

test('the List material cell shows code, prioritizes brand and location on the third line, and falls back to spec and quantity', async () => {
  const base = material('x1', 2, 'ST-01', 4)
  const detailed: MatItem = {
    ...base,
    data: {
      ...base.data,
      cols: { ...base.data.cols, code: 'ST-01', description: 'Green Polished Marble', location: 'Lobby, L1-L3', brand: 'HauZhong Stone', spec: 'Polished 20 mm', unit: 'pcs' },
      cells: { ...base.data.cells, total: { v: 357 }, onsite: { v: 276 } },
    },
  }
  const brandOnly: MatItem = {
    ...base,
    id: 'x2',
    pos: 3,
    data: { ...base.data, cols: { ...base.data.cols, code: 'XX-02', description: 'Brand only panel', brand: 'FLL Stone' } },
  }
  const specQtyOnly: MatItem = {
    ...base,
    id: 'x3',
    pos: 4,
    data: {
      ...base.data,
      cols: { ...base.data.cols, code: 'XX-03', description: 'Spec and qty only', spec: 'Polished 20 mm', unit: 'pcs' },
      cells: { ...base.data.cells, total: { v: 357 } },
    },
  }
  const plainItem: MatItem = {
    ...base,
    id: 'x4',
    pos: 5,
    data: {
      ...base.data,
      cols: { ...base.data.cols, code: 'XX-04', description: 'Plain empty panel' },
      cells: {},
    },
  }
  vi.mocked(fetchPackage).mockResolvedValue(load([section('s1', 1, 'Wall Finishing'), detailed, brandOnly, specQtyOnly, plainItem]))
  open()
  const name = await screen.findByText('Green Polished Marble')
  const cell = name.closest('.mi-name') as HTMLElement
  expect(cell.querySelector('.mi-sub')).toHaveTextContent('ST-01')
  expect(cell.querySelector('.mi-meta')).toHaveTextContent('HauZhong Stone · Lobby, L1-L3')
  expect(cell.querySelector('.mi-meta')).toHaveAttribute('title', 'HauZhong Stone · Lobby, L1-L3 · Polished 20 mm · Qty 357 pcs · 276 on site')
  // Empty parts are omitted with no stray separators.
  const onlyBrand = screen.getByText('Brand only panel').closest('.mi-name') as HTMLElement
  expect(onlyBrand.querySelector('.mi-meta')?.textContent).toBe('FLL Stone')
  // When brand and location are both empty, spec and quantity show on the third line.
  const fallback = screen.getByText('Spec and qty only').closest('.mi-name') as HTMLElement
  expect(fallback.querySelector('.mi-meta')?.textContent).toBe('Polished 20 mm · Qty 357 pcs')
  const plain = screen.getByText('Plain empty panel').closest('.mi-name') as HTMLElement
  expect(plain.querySelector('.mi-meta')).toBeNull()
})

test('moving to Shipping then recording partial onsite updates Sheet percentages and keeps Shipped open in Timeline', async () => {
  const base = material('x1', 2, 'XX-01', 100)
  const item100: MatItem = {
    ...base,
    data: {
      ...base.data,
      cols: { ...base.data.cols, poActual: '2026-10-01' },
      cells: { ...base.data.cells, total: { v: 100 }, po: { v: 100 }, onsite: { v: 0 } },
    },
  }
  vi.mocked(fetchPackage).mockResolvedValue(load([section('s1', 1, 'Wall Finishing'), item100]))
  open()
  const x1 = await row('XX-01')

  // Move to Shipping via Procurement popover (creates 1-element batches with today's ship date).
  fireEvent.click(within(x1).getByRole('button', { name: /^Procurement:/ }))
  const procPop = await screen.findByRole('dialog', { name: 'Change procurement stage' })
  fireEvent.click(within(procPop).getByRole('button', { name: /^Shipping/ }))
  fireEvent.click(within(procPop).getByRole('button', { name: /^Today/ }))
  await waitFor(() => expect(within(x1).getByRole('button', { name: /^Procurement: Shipping/ })).toBeInTheDocument())

  // Record 50/100 on site -> Partly on site, Shipped still open ("Shipping") in timeline, and Sheet shows 100% / 50% / 50%.
  fireEvent.click(within(x1).getByRole('button', { name: 'On site: 0. Change' }))
  const qtyPop = await screen.findByRole('dialog', { name: 'Change quantity' })
  fireEvent.change(within(qtyPop).getByLabelText('On site'), { target: { value: '50' } })
  fireEvent.click(within(qtyPop).getByRole('button', { name: 'Set' }))
  await waitFor(() => expect(within(x1).getByRole('button', { name: /^Procurement: Partly on site/ })).toBeInTheDocument())
  expect(within(x1).getByRole('button', { name: /^Timeline: .*\. Next: Shipping,/ })).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Sheet' }))
  expect(await screen.findByRole('button', { name: 'XX-01 Shipping On The Way' })).toHaveTextContent('100%')
  expect(screen.getByRole('button', { name: 'XX-01 Arrived WH & Site' })).toHaveTextContent('50%')
  expect(screen.getByRole('button', { name: 'XX-01 Waiting For Shipment' })).toHaveTextContent('50%')
})

test('typing 40/100 onsite, moving to On site fills 100, and moving back to Shipping clears onsite to 0', async () => {
  const base = material('x1', 2, 'XX-01', 100)
  const item100: MatItem = {
    ...base,
    data: {
      ...base.data,
      cols: { ...base.data.cols, poActual: '2026-10-01' },
      cells: { ...base.data.cells, total: { v: 100 }, po: { v: 100 }, onsite: { v: 0 } },
    },
  }
  vi.mocked(fetchPackage).mockResolvedValue(load([section('s1', 1, 'Wall Finishing'), item100]))
  open()
  const x1 = await row('XX-01')

  fireEvent.click(within(x1).getByRole('button', { name: 'On site: 0. Change' }))
  const qtyPop = await screen.findByRole('dialog', { name: 'Change quantity' })
  fireEvent.change(within(qtyPop).getByLabelText('On site'), { target: { value: '40' } })
  fireEvent.click(within(qtyPop).getByRole('button', { name: 'Set' }))
  await waitFor(() => expect(within(x1).getByRole('button', { name: /^Procurement: Partly on site/ })).toBeInTheDocument())

  fireEvent.click(within(x1).getByRole('button', { name: /^Procurement:/ }))
  const onsitePop = await screen.findByRole('dialog', { name: 'Change procurement stage' })
  fireEvent.click(within(onsitePop).getByRole('button', { name: /^On site/ }))
  fireEvent.click(within(onsitePop).getByRole('button', { name: /^Today/ }))
  await waitFor(() => expect(saveFields).toHaveBeenLastCalledWith('x1', expect.objectContaining({ onsite: 100 })))
  expect(within(x1).getByRole('button', { name: /^Procurement: On site/ })).toBeInTheDocument()

  fireEvent.click(within(x1).getByRole('button', { name: /^Procurement:/ }))
  const shipPop = await screen.findByRole('dialog', { name: 'Change procurement stage' })
  fireEvent.click(within(shipPop).getByRole('button', { name: /^Shipping/ }))
  fireEvent.click(within(shipPop).getByRole('button', { name: 'Move back' }))
  await waitFor(() => expect(saveFields).toHaveBeenLastCalledWith('x1', expect.objectContaining({ onsite: null })))
  expect(within(x1).getByRole('button', { name: /^Procurement: Shipping/ })).toBeInTheDocument()
})

test('setting an approval date in the UI preserves custom Approved status text', async () => {
  const custom = material('x1', 2, 'XX-01', 0, {
    data: { ...material('x1', 2, 'XX-01', 0).data, cols: { code: 'XX-01', description: 'Sample panel XX-01', msStatus: 'Approved with comments', msActual: '2026-11-01' } },
  })
  vi.mocked(fetchPackage).mockResolvedValue(load([section('s1', 1, 'Wall Finishing'), custom]))
  open()
  const x1 = await row('XX-01')
  fireEvent.click(within(x1).getByRole('button', { name: /^Submission:/ }))
  const pop = await screen.findByRole('dialog', { name: 'Change submission stage' })
  const approvalInput = within(pop).getByLabelText('Material approved actual date')
  fireEvent.change(approvalInput, { target: { value: '2026-11-12' } })
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', { msApproved: '2026-11-12' }))
})

test('manual percentage edits in Sheet are overwritten when Procurement status changes in List view', async () => {
  const ordered = material('x1', 2, 'XX-01', 10, {
    data: {
      ...material('x1', 2, 'XX-01', 10).data,
      cols: { ...material('x1', 2, 'XX-01', 10).data.cols, poActual: '2026-10-01' },
    },
  })
  vi.mocked(fetchPackage).mockResolvedValue(load([section('s1', 1, 'Wall Finishing'), ordered]))
  open('/admin?v=sheet')

  const editPct = async (colName: string, cellKey: string, val: string, num: number) => {
    fireEvent.click(await screen.findByRole('button', { name: colName }))
    const input = screen.getByRole('textbox', { name: colName })
    fireEvent.change(input, { target: { value: val } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(saveCell).toHaveBeenLastCalledWith('x1', cellKey, num))
  }

  await editPct('XX-01 Placed Order', 'placed', '75%', 0.75)
  await editPct('XX-01 Waiting For Shipment', 'waiting', '25%', 0.25)
  await editPct('XX-01 Arrived WH & Site', 'arrived', '15%', 0.15)

  // Switch to List and move Procurement to On site -> clears manual overrides and sets On site percentages.
  fireEvent.click(screen.getByRole('button', { name: 'List' }))
  const x1 = await row('XX-01')
  fireEvent.click(within(x1).getByRole('button', { name: /^Procurement:/ }))
  const procPop = await screen.findByRole('dialog', { name: 'Change procurement stage' })
  fireEvent.click(within(procPop).getByRole('button', { name: /^On site/ }))
  fireEvent.click(within(procPop).getByRole('button', { name: /^Today/ }))
  await waitFor(() => expect(saveFields).toHaveBeenCalledWith('x1', expect.objectContaining({
    placed: null,
    waiting: null,
    arrived: null,
    onsite: 10,
  })))

  fireEvent.click(screen.getByRole('button', { name: 'Sheet' }))
  expect(await screen.findByRole('button', { name: 'XX-01 Placed Order' })).toHaveTextContent('100%')
  expect(screen.getByRole('button', { name: 'XX-01 Waiting For Shipment' })).toHaveTextContent('0%')
  expect(screen.getByRole('button', { name: 'XX-01 Arrived WH & Site' })).toHaveTextContent('100%')
  expect(screen.getByRole('button', { name: 'XX-01 Placed Order' })).toHaveAttribute('data-source', 'formula')
})
