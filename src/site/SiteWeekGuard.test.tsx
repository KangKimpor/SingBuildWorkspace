import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, test } from 'vitest'
import type { ProjectSummary } from '@/data'
import { useWorkspace } from '@/data'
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
  ['activities', 'Site Progress'],
  ['manpower', 'Manpower'],
  ['materials', 'Material List'],
] as const

function renderProject(view: 'overview' | 'manpower' | 'activities') {
  return render(
    <MemoryRouter initialEntries={[`/projects-progress/chamkarmon/${view}`]}>
      <SiteTrackerProject project={PROJECT} view={view} tabs={TABS} />
    </MemoryRouter>,
  )
}

async function openWeekMenu() {
  const trigger = screen.getByRole('combobox', { name: 'Select reporting week' })
  fireEvent.click(trigger)
  return trigger
}

describe('SiteWeekGuard', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    resetSiteCacheForTests()
    useWorkspace.setState({ scope: 'guest', projects: [PROJECT] })
  })

  test('changing the week selector asks first; cancel keeps the current week', async () => {
    renderProject('overview')
    const trigger = await screen.findByRole('combobox', { name: 'Select reporting week' })
    await waitFor(() => expect(trigger).toHaveTextContent('WK-02 · 6 Dec – 12 Dec'))
    expect(screen.queryByText('Past week')).not.toBeInTheDocument()

    await openWeekMenu()
    fireEvent.click(await screen.findByRole('option', { name: /WK-01/ }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Switch to WK-01 · 29 Nov – 5 Dec?')).toBeInTheDocument()
    // Both the week being edited and the week being switched to are spelled out.
    expect(within(dialog).getByText('WK-02 · 6 Dec – 12 Dec')).toBeInTheDocument()
    expect(within(dialog).getByText('WK-01 · 29 Nov – 5 Dec')).toBeInTheDocument()
    expect(within(dialog).getByText(/All edits will apply to the selected week/i)).toBeInTheDocument()

    // Choosing a week in the menu did not switch yet — the dialog is the gate.
    // The rest of the page is aria-hidden by the modal, so inspect the trigger directly.
    const modalTrigger = screen.getByText('Editing week').closest('button[role="combobox"]')
    expect(modalTrigger).toHaveTextContent('WK-02 · 6 Dec – 12 Dec')
    expect(modalTrigger).not.toHaveTextContent('WK-01')

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('combobox', { name: 'Select reporting week' })).toHaveTextContent('WK-02 · 6 Dec – 12 Dec')
    expect(screen.queryByText('Past week')).not.toBeInTheDocument()
  })

  test('confirming the switch dialog selects the new week and flags it as a past week', async () => {
    renderProject('overview')
    const trigger = await screen.findByRole('combobox', { name: 'Select reporting week' })
    await waitFor(() => expect(trigger).toHaveTextContent('WK-02'))

    await openWeekMenu()
    fireEvent.click(await screen.findByRole('option', { name: /WK-01/ }))

    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Switch to WK-01' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Select reporting week' })).toHaveTextContent('WK-01 · 29 Nov – 5 Dec'),
    )
    // WK-01 is older than the latest recorded week, so the control warns about it.
    expect(screen.getByText('Past week')).toBeInTheDocument()
    // The selector advertises itself as the week being edited.
    expect(screen.getByText('Editing week')).toBeInTheDocument()
  })

  test('keyboard navigation opens the dial with ArrowDown and chooses with ArrowLeft + Enter', async () => {
    renderProject('overview')
    const trigger = await screen.findByRole('combobox', { name: 'Select reporting week' })
    await waitFor(() => expect(trigger).toHaveTextContent('WK-02 · 6 Dec – 12 Dec'))

    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    const listbox = await screen.findByRole('listbox', { name: 'Reporting weeks' })

    fireEvent.keyDown(listbox, { key: 'ArrowLeft' })
    fireEvent.keyDown(listbox, { key: 'Enter' })

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Switch to WK-01 · 29 Nov – 5 Dec?')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Switch to WK-01' })).toBeInTheDocument()
  })

  test('first edit asks once, confirming saves, and later edits save without asking', async () => {
    renderProject('manpower')
    await waitFor(() => expect(screen.getAllByText('162').length).toBeGreaterThanOrEqual(2))

    const cell = screen.getByLabelText(/Painter headcount Sun 06 Dec/i)
    fireEvent.change(cell, { target: { value: '4' } })
    fireEvent.blur(cell)

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('You’re editing WK-02 · 6 Dec – 12 Dec')).toBeInTheDocument()
    expect(
      within(dialog).getByText(/Your first change this session will be saved to this week\. Is this the week you want to update\?/),
    ).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Change week' })).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Yes, edit WK-02' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getAllByText('166').length).toBeGreaterThanOrEqual(2))

    // Same week, second edit: saved straight away, no prompt.
    const nextCell = screen.getByLabelText(/Painter headcount Mon 07 Dec/i)
    fireEvent.change(nextCell, { target: { value: '1' } })
    fireEvent.blur(nextCell)
    await waitFor(() => expect(screen.getAllByText('167').length).toBeGreaterThanOrEqual(2))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  test('cancelling the first edit drops the save and reverts the input', async () => {
    renderProject('manpower')
    await waitFor(() => expect(screen.getAllByText('162').length).toBeGreaterThanOrEqual(2))

    const cell = screen.getByLabelText(/Painter headcount Sun 06 Dec/i)
    const original = (cell as HTMLInputElement).value
    fireEvent.change(cell, { target: { value: String(Number(original) + 5) } })
    fireEvent.blur(cell)

    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Change week' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    // Nothing was saved: the totals are untouched and the input is remounted from the stored week.
    expect(screen.getAllByText('162').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByLabelText(/Painter headcount Sun 06 Dec/i)).toHaveValue(original)

    // Because the week was never confirmed, the next edit asks again.
    const retry = screen.getByLabelText(/Painter headcount Sun 06 Dec/i)
    fireEvent.change(retry, { target: { value: '2' } })
    fireEvent.blur(retry)
    expect(await screen.findByRole('dialog')).toHaveTextContent('You’re editing WK-02 · 6 Dec – 12 Dec')
  })

  test('a week created with Start WK-NN counts as confirmed', async () => {
    renderProject('manpower')
    await waitFor(() => expect(screen.getAllByText('162').length).toBeGreaterThanOrEqual(2))

    fireEvent.click(screen.getByRole('button', { name: 'Start WK-03' }))
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Select reporting week' })).toHaveTextContent('WK-03'),
    )

    // The new week starts on a different Sunday, so match the trade rather than the date.
    const cell = screen.getAllByLabelText(/^Painter headcount /i)[0]!
    fireEvent.change(cell, { target: { value: '3' } })
    fireEvent.blur(cell)

    await waitFor(() => expect(screen.getAllByText('3').length).toBeGreaterThanOrEqual(2))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
