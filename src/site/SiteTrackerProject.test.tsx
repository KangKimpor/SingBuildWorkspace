import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ProjectSummary } from '@/data'
import { useWorkspace } from '@/data'
import { useWorkspaceUI } from '@/shell/workspace'
import * as api from './api'
import SiteTrackerProject from './SiteTrackerProject'
import { resetSiteCacheForTests } from './store'

const PROJECT: ProjectSummary = {
  id: 'chamkarmon',
  name: 'Chamkarmon – Mixed Use Building',
  color: 'blue',
  progress: 0.0408461538,
  description: 'ID & MEP fit-out · Chamkarmon, Phnom Penh',
  target: '',
  status: 'Active',
  nbcBp03: true,
  progressTracking: true,
  siteTracker: true,
  materials: 'chamkarmon',
}

const TABS = [
  ['overview', 'Overview'],
  ['activities', 'Project Progress'],
  ['update', 'Update Progress'],
  ['manpower', 'Manpower'],
  ['materials', 'Material List'],
] as const

/** The first change to a week in a session asks which week is being edited (SiteWeekGuard). */
async function confirmFirstEdit() {
  fireEvent.click(await screen.findByRole('button', { name: /^Yes, edit WK-/ }))
}

describe('SiteTrackerProject UI', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    resetSiteCacheForTests()
    useWorkspace.setState({ scope: 'guest', projects: [PROJECT] })
  })

  test('renders Executive Summary KPIs, S-Curve, Key Works, and Floor breakdown on Overview', async () => {
    render(
      <MemoryRouter initialEntries={['/projects-progress/chamkarmon/overview']}>
        <SiteTrackerProject project={PROJECT} view="overview" tabs={TABS} />
      </MemoryRouter>,
    )

    await waitFor(() => expect(screen.getAllByText('4.08%').length).toBeGreaterThanOrEqual(2))
    expect(screen.getByText('162 man-days')).toBeInTheDocument()
    expect(screen.getByText('25 days')).toBeInTheDocument()
    expect(screen.getByText('S-Curve & Weekly Record')).toBeInTheDocument()
    expect(screen.getByText('Ground Floor')).toBeInTheDocument()
    expect(screen.getByText('Common Work')).toBeInTheDocument()
    // Executive summary details is read-only by default with automatic Report No.
    expect(screen.getByText('CHAMKARMON MIXED USE BUILDING')).toBeInTheDocument()
    expect(screen.queryByLabelText(/Report No/i)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.getByLabelText('Project Title')).toBeInTheDocument()
    expect(screen.queryByLabelText(/Report No/i)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByLabelText('Project Title')).not.toBeInTheDocument()
  })

  test('renders Project Progress strictly read-only without Update progress button', async () => {
    render(
      <MemoryRouter initialEntries={['/projects-progress/chamkarmon/activities?floor=ground&week=2026-11-29']}>
        <SiteTrackerProject project={PROJECT} view="activities" tabs={TABS} />
      </MemoryRouter>,
    )

    await waitFor(() => expect(screen.getByText('Plastering')).toBeInTheDocument())
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
    expect(screen.queryByLabelText(/accumulate percentage/i)).not.toBeInTheDocument()
    expect(screen.getByText('Read-only view. Make changes in Update Progress.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Update progress' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Update progress' })).not.toBeInTheDocument()
  })

  test('edits percentages in draft and supports confirm, undo, edit, and delete update flow', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/projects-progress/chamkarmon/update?floor=ground']}>
        <SiteTrackerProject project={PROJECT} view="update" tabs={TABS} />
      </MemoryRouter>,
    )

    const strip = await screen.findByRole('region', { name: 'Active editing week' })
    expect(within(strip).getByText(/Updating WK-02 · 6 Dec – 12 Dec/)).toBeInTheDocument()
    expect(within(strip).queryByText('Past week')).not.toBeInTheDocument()

    // No hairline meter inside the percentage input.
    expect(container.querySelector('.site-pct-meter')).toBeNull()

    const input = await screen.findByLabelText('Plastering accumulate percentage')
    fireEvent.change(input, { target: { value: '50' } })
    fireEvent.blur(input)

    // Draft updates the floor KPI live without triggering FirstEditDialog.
    expect(screen.queryByRole('button', { name: /^Yes, edit WK-/ })).not.toBeInTheDocument()
    // Ground Floor Masonry Work was 10% (only RC Curb 10%, Plastering blank).
    // With Plastering = 50%, Masonry avg = (10% + 50%)/2 = 30%, Ground Floor = 0.1 * 30% = 3.00%.
    await waitFor(() => expect(screen.getByText('3.00%')).toBeInTheDocument())

    // Sticky bottom action bar exposes Confirm update.
    const actionBar = screen.getByRole('group', { name: 'Update actions' })
    const confirmTrigger = within(actionBar).getByRole('button', { name: 'Confirm update' })
    fireEvent.click(confirmTrigger)

    // Confirm sheet opens with Changed / Overall / Lowered stats.
    const dialog = await screen.findByRole('dialog', { name: 'Confirm update' })
    expect(within(dialog).getByText('Changed')).toBeInTheDocument()
    expect(within(dialog).getByText('Overall')).toBeInTheDocument()
    expect(within(dialog).getByText('Lowered')).toBeInTheDocument()
    expect(within(dialog).queryByText('Past week')).not.toBeInTheDocument()

    // Expand updated tasks list via switch.
    const listSwitch = within(dialog).getByRole('switch', { name: /Show all updated tasks and percentages changed/i })
    fireEvent.click(listSwitch)
    const updatedList = within(dialog).getByRole('list', { name: 'Updated tasks' })
    const gfItem = within(updatedList)
      .getAllByRole('listitem')
      .find((li) => li.textContent?.includes('GF') && li.textContent?.includes('Plastering'))
    expect(gfItem).toBeDefined()
    expect(gfItem).toHaveTextContent('0.0% → 50.0%')

    // Add an optional weekly note and confirm.
    const noteField = within(dialog).getByLabelText(/Weekly note/i)
    fireEvent.change(noteField, { target: { value: 'Ground plastering halfway done' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }))

    // Dialog closes, inputs lock, Confirmed status and weekly note appear.
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Confirm update' })).not.toBeInTheDocument())
    expect(screen.queryByLabelText(/accumulate percentage/i)).not.toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'Update actions' })).getByText(/Confirmed /i)).toBeInTheDocument()
    expect(screen.getByText('Ground plastering halfway done')).toBeInTheDocument()

    // Undo toast restores the previous unconfirmed state.
    const toast = useWorkspaceUI.getState().toast
    expect(toast?.message).toMatch(/Update confirmed/i)
    expect(typeof toast?.undo).toBe('function')
    toast?.undo?.()
    await waitFor(() => expect(screen.getByLabelText('Plastering accumulate percentage')).toHaveValue('0'))

    // Confirm again so we can test Edit (reopen) and Delete update.
    const inputAgain = screen.getByLabelText('Plastering accumulate percentage')
    fireEvent.change(inputAgain, { target: { value: '50' } })
    fireEvent.blur(inputAgain)
    await waitFor(() => expect(screen.getByText('3.00%')).toBeInTheDocument())
    fireEvent.click(within(screen.getByRole('group', { name: 'Update actions' })).getByRole('button', { name: 'Confirm update' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Confirm update' })).getByRole('button', { name: 'Confirm' }))
    await waitFor(() => expect(screen.queryByLabelText(/accumulate percentage/i)).not.toBeInTheDocument())

    // Clicking Edit reopens the confirmed update so percentage inputs are editable again.
    fireEvent.click(within(screen.getByRole('group', { name: 'Update actions' })).getByRole('button', { name: 'Edit' }))
    await waitFor(() => expect(screen.getByLabelText('Plastering accumulate percentage')).toHaveValue('50'))

    // Confirm once more, then delete via Update actions MoreMenu to restore previous week's values.
    fireEvent.click(within(screen.getByRole('group', { name: 'Update actions' })).getByRole('button', { name: 'Confirm update' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Confirm update' })).getByRole('button', { name: 'Confirm' }))
    await waitFor(() => expect(screen.queryByLabelText(/accumulate percentage/i)).not.toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Update actions' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Delete update' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))

    await waitFor(() => expect(screen.getByLabelText('Plastering accumulate percentage')).toHaveValue('0'))
  })

  test('supports Shift+ArrowUp (+5%), Shift+ArrowDown (-5%), typing 100, Unfinished only filter, and past-week confirm sheet', async () => {
    render(
      <MemoryRouter initialEntries={['/projects-progress/chamkarmon/update?floor=ground&week=2026-11-29']}>
        <SiteTrackerProject project={PROJECT} view="update" tabs={TABS} />
      </MemoryRouter>,
    )

    const strip = await screen.findByRole('region', { name: 'Active editing week' })
    expect(within(strip).getByText(/Updating WK-01 · 29 Nov – 5 Dec/)).toBeInTheDocument()
    expect(within(strip).getByText('Past week')).toBeInTheDocument()

    const plastering = await screen.findByLabelText('Plastering accumulate percentage')
    fireEvent.keyDown(plastering, { key: 'ArrowUp', shiftKey: true })
    await waitFor(() => expect(screen.getByLabelText('Plastering accumulate percentage')).toHaveValue('5'))

    // Second Shift+ArrowUp adds another 5%.
    fireEvent.keyDown(screen.getByLabelText('Plastering accumulate percentage'), { key: 'ArrowUp', shiftKey: true })
    await waitFor(() => expect(screen.getByLabelText('Plastering accumulate percentage')).toHaveValue('10'))

    // Shift+ArrowDown subtracts 5%.
    fireEvent.keyDown(screen.getByLabelText('Plastering accumulate percentage'), { key: 'ArrowDown', shiftKey: true })
    await waitFor(() => expect(screen.getByLabelText('Plastering accumulate percentage')).toHaveValue('5'))

    // Typing 100 completes the activity (no separate tick button) and "Unfinished only" hides it.
    expect(screen.queryByRole('button', { name: 'Mark Plastering 100%' })).not.toBeInTheDocument()
    const field = screen.getByLabelText('Plastering accumulate percentage')
    fireEvent.change(field, { target: { value: '100' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => expect(screen.getByLabelText('Plastering accumulate percentage')).toHaveValue('100'))

    fireEvent.click(screen.getByRole('button', { name: /Unfinished only/i }))
    await waitFor(() => expect(screen.queryByLabelText('Plastering accumulate percentage')).not.toBeInTheDocument())

    // Confirm sheet flags past week edits.
    fireEvent.click(within(screen.getByRole('group', { name: 'Update actions' })).getByRole('button', { name: 'Confirm update' }))
    const dialog = await screen.findByRole('dialog', { name: 'Confirm update' })
    expect(within(dialog).getByText('Past week')).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  })

  test('allows direct headcount editing on Manpower sheet and updates totals', async () => {
    render(
      <MemoryRouter initialEntries={['/projects-progress/chamkarmon/manpower']}>
        <SiteTrackerProject project={PROJECT} view="manpower" tabs={TABS} />
      </MemoryRouter>,
    )

    await waitFor(() => expect(screen.getAllByText('162').length).toBeGreaterThanOrEqual(2))
    const cell = screen.getByLabelText(/Painter headcount Sun 06 Dec/i)
    fireEvent.change(cell, { target: { value: '4' } })
    fireEvent.blur(cell)
    await confirmFirstEdit()

    await waitFor(() => expect(screen.getAllByText('166').length).toBeGreaterThanOrEqual(2))
  })

  test('resets all manpower headcounts and remarks with confirmation and supports Undo', async () => {
    render(
      <MemoryRouter initialEntries={['/projects-progress/chamkarmon/manpower']}>
        <SiteTrackerProject project={PROJECT} view="manpower" tabs={TABS} />
      </MemoryRouter>,
    )

    await waitFor(() => expect(screen.getAllByText('162').length).toBeGreaterThanOrEqual(2))

    // Add a remark on Painter first to verify remarks are also cleared on reset
    const remarkInput = screen.getByLabelText('Remark for Painter')
    fireEvent.change(remarkInput, { target: { value: 'Double shift' } })
    fireEvent.blur(remarkInput)
    await confirmFirstEdit()

    const resetBtn = screen.getByRole('button', { name: 'Reset' })
    expect(resetBtn).not.toBeDisabled()
    fireEvent.click(resetBtn)

    // Confirmation dialog appears
    expect(await screen.findByText(/Reset manpower for WK-02\?/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Reset values' }))

    // All counts drop to 0, remark clears, trade rows stay, Reset button disables
    await waitFor(() => expect(resetBtn).toBeDisabled())
    expect((screen.getByLabelText('Remark for Painter') as HTMLInputElement).value).toBe('')
    expect(screen.getByLabelText(/Painter headcount Sun 06 Dec/i)).toHaveValue('0')
    expect(screen.getByDisplayValue('Painter')).toBeInTheDocument()

    // Workspace toast carries an Undo handler that restores the previous counts and remark
    const toast = useWorkspaceUI.getState().toast
    expect(toast?.message).toMatch(/Cleared manpower for WK-02/i)
    expect(typeof toast?.undo).toBe('function')
    toast?.undo?.()

    await waitFor(() => expect(screen.getAllByText('162').length).toBeGreaterThanOrEqual(2))
    expect((screen.getByLabelText('Remark for Painter') as HTMLInputElement).value).toBe('Double shift')
  })

  test('allows removing any existing manpower trade with Undo restore', async () => {
    render(
      <MemoryRouter initialEntries={['/projects-progress/chamkarmon/manpower']}>
        <SiteTrackerProject project={PROJECT} view="manpower" tabs={TABS} />
      </MemoryRouter>,
    )

    await waitFor(() => expect(screen.getAllByText('162').length).toBeGreaterThanOrEqual(2))
    expect(screen.getByDisplayValue('Electrician')).toBeInTheDocument()

    // Remove an existing seeded trade (Electrician: 34 man-days -> total drops 162 -> 128)
    fireEvent.click(screen.getByRole('button', { name: 'Remove Electrician' }))
    await confirmFirstEdit()
    await waitFor(() => expect(screen.queryByDisplayValue('Electrician')).not.toBeInTheDocument())
    expect(screen.getAllByText('128').length).toBeGreaterThanOrEqual(2)

    // Undo toast restores Electrician and 162 man-days
    const toast = useWorkspaceUI.getState().toast
    expect(toast?.message).toMatch(/Removed "Electrician"/i)
    toast?.undo?.()

    await waitFor(() => expect(screen.getByDisplayValue('Electrician')).toBeInTheDocument())
    expect(screen.getAllByText('162').length).toBeGreaterThanOrEqual(2)
  })
})

describe('auto week rollover', () => {
  const realSaveSiteWeek = api.saveSiteWeek

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  test('a signed-in view starts and selects the new reporting week on rollover without clicking Start', async () => {
    localStorage.clear()
    sessionStorage.clear()
    resetSiteCacheForTests()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    // Sunday 20 Dec 2026 10:00 in Phnom Penh: the open reporting week is ahead of the latest recorded
    // seed week (WK-02, 6 Dec), so the tracker should start 20 Dec (WK-03) and select it on its own.
    vi.setSystemTime(new Date('2026-12-20T10:00:00+07:00'))
    useWorkspace.setState({ scope: 'user-1', projects: [PROJECT] })

    vi.spyOn(api, 'fetchSiteTracker').mockImplementation(async (projectId) => api.guestSeedPayload(projectId))
    const save = vi.spyOn(api, 'saveSiteWeek').mockImplementation((projectId, weekStart, patch) =>
      realSaveSiteWeek(projectId, weekStart, patch, 'guest'),
    )

    render(
      <MemoryRouter initialEntries={['/projects-progress/chamkarmon/overview']}>
        <SiteTrackerProject project={PROJECT} view="overview" tabs={TABS} />
      </MemoryRouter>,
    )

    const trigger = await screen.findByRole('combobox', { name: 'Select reporting week' })
    await waitFor(() => expect(trigger).toHaveTextContent('WK-03 · 20 Dec – 26 Dec'))
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0]![1]).toBe('2026-12-20')
  })
})
