import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, test } from 'vitest'
import type { ProjectSummary } from '@/data'
import { useWorkspace } from '@/data'
import { useWorkspaceUI } from '@/shell/workspace'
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

  test('allows direct inline percentage editing on Project Progress floors', async () => {
    render(
      <MemoryRouter initialEntries={['/projects-progress/chamkarmon/activities?floor=ground']}>
        <SiteTrackerProject project={PROJECT} view="activities" tabs={TABS} />
      </MemoryRouter>,
    )

    const input = await screen.findByLabelText('Plastering accumulate percentage')
    fireEvent.change(input, { target: { value: '50' } })
    fireEvent.blur(input)
    await confirmFirstEdit()

    // Ground Floor Masonry Work was 10% (only RC Curb 10%, Plastering blank).
    // With Plastering = 50%, Masonry avg = (10% + 50%)/2 = 30%, Ground Floor = 0.1 * 30% = 3.00%.
    await waitFor(() => expect(screen.getByText('3.00%')).toBeInTheDocument())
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
