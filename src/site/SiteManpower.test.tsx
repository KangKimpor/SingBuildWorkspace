import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { useWorkspaceUI } from '@/shell/workspace'
import { SiteManpower } from './SiteManpower'
import type { ManpowerDays, ManpowerRow, SiteWeek, SiteWeekPatch } from './types'

/** Sunday 5 Jan 2025 — the week the fixture rows report into. */
const WEEK_START = '2025-01-05'
const NA: ManpowerDays = [null, null, null, null, null, null, null]

function tradeRow(id: string, trade: string, days: ManpowerDays, remark = ''): ManpowerRow {
  return { id, trade, type: 'Direct', days, remark }
}

function makeWeek(manpower: ManpowerRow[]): SiteWeek {
  return {
    projectId: 'chamkarmon',
    weekStart: WEEK_START,
    weekNo: 2,
    reportNo: 'WK-02',
    progress: {},
    manpower,
    keyWorks: [],
    nextWeekPlan: [],
    plannedPct: null,
    actualPct: null,
    designPct: null,
    handoverPct: null,
    updatedAt: '2025-01-12T00:00:00.000Z',
    updatedBy: null,
  }
}

function setup(manpower: ManpowerRow[]) {
  const week = makeWeek(manpower)
  const onSave = vi.fn(async (_weekStart: string, _patch: SiteWeekPatch) => {})
  render(<SiteManpower weeks={[week]} week={week} onSaveWeek={onSave} />)
  return { onSave, week }
}

function firstDayCell(trade: string): HTMLInputElement {
  return screen.getAllByLabelText(new RegExp(`${trade} headcount`, 'i'))[0] as HTMLInputElement
}

function rowOf(trade: string): HTMLElement {
  return screen.getByDisplayValue(trade).closest('tr') as HTMLElement
}

function footCells(): HTMLTableCellElement[] {
  const foot = document.querySelector('tfoot')
  expect(foot).not.toBeNull()
  return [...(foot as HTMLElement).querySelectorAll('tr > td')] as HTMLTableCellElement[]
}

function savedManpower(onSave: ReturnType<typeof setup>['onSave'], call = -1): ManpowerRow[] {
  const calls = onSave.mock.calls
  const index = call === -1 ? calls.length - 1 : call
  const patch = calls[index]?.[1]
  expect(patch?.manpower).toBeDefined()
  return patch!.manpower!
}

describe('SiteManpower sheet', () => {
  beforeEach(() => {
    useWorkspaceUI.setState({ toast: null })
  })

  test('renders unreported days as N/A and totals them as an em dash', () => {
    setup([tradeRow('mp-1', 'Painter', NA), tradeRow('mp-2', 'Electrician', NA)])

    const cell = firstDayCell('Painter')
    expect(cell).toHaveValue('')
    expect(cell).toHaveAttribute('placeholder', 'N/A')
    expect(cell.getAttribute('aria-label')).toMatch(/not available/i)

    // Every day has no report at all: row totals and the daily total row show "—", never 0.
    expect(within(rowOf('Painter')).getByText('—')).toBeInTheDocument()
    const cells = footCells()
    for (let day = 0; day < 7; day++) expect(cells[2 + day]!.textContent).toBe('—')
  })

  test('typing a headcount into an N/A cell saves it and updates the row total', async () => {
    const { onSave } = setup([tradeRow('mp-1', 'Painter', NA), tradeRow('mp-2', 'Electrician', NA)])

    const cell = firstDayCell('Painter')
    fireEvent.change(cell, { target: { value: '4' } })
    expect(cell).toHaveValue('4')
    fireEvent.blur(cell)

    expect(onSave).toHaveBeenCalledTimes(1)
    expect(savedManpower(onSave)[0]!.days).toEqual([4, null, null, null, null, null, null])
    expect(within(rowOf('Painter')).getByText('4')).toBeInTheDocument()

    // Reported day 0 is a real number in the daily totals; untouched days stay N/A.
    await waitFor(() => {
      const cells = footCells()
      expect(cells[2]!.textContent).toBe('4')
      expect(cells[3]!.textContent).toBe('—')
    })
  })

  test('clearing a cell sets it back to N/A and drops the total', async () => {
    const { onSave } = setup([tradeRow('mp-1', 'Painter', [4, null, null, null, null, null, null])])

    const cell = firstDayCell('Painter')
    expect(cell).toHaveValue('4')
    fireEvent.change(cell, { target: { value: '' } })
    expect(cell).toHaveValue('')
    expect(cell).toHaveAttribute('placeholder', 'N/A')
    fireEvent.blur(cell)

    expect(onSave).toHaveBeenCalledTimes(1)
    expect(savedManpower(onSave)[0]!.days).toEqual([null, null, null, null, null, null, null])
    await waitFor(() => expect(within(rowOf('Painter')).getByText('—')).toBeInTheDocument())
  })

  test('Shift+ArrowUp starts an N/A cell at 1 and Shift+ArrowDown decrements to 0', () => {
    setup([tradeRow('mp-1', 'Painter', NA)])

    const cell = firstDayCell('Painter')
    fireEvent.keyDown(cell, { key: 'ArrowUp', shiftKey: true })
    expect(cell).toHaveValue('1')

    fireEvent.keyDown(cell, { key: 'ArrowDown', shiftKey: true })
    expect(cell).toHaveValue('0')

    // 0 is a reported zero, not N/A.
    expect(cell).not.toHaveAttribute('placeholder', 'N/A')
  })

  test('Alt+ArrowDown moves the focused trade row down and saves the new order', async () => {
    const { onSave } = setup([
      tradeRow('mp-1', 'Painter', [1, 0, 0, 0, 0, 0, 0]),
      tradeRow('mp-2', 'Electrician', [2, 0, 0, 0, 0, 0, 0]),
    ])

    const cell = firstDayCell('Painter')
    cell.focus()
    fireEvent.keyDown(cell, { key: 'ArrowDown', altKey: true })

    await waitFor(() => {
      const trades = screen
        .getAllByLabelText(/Trade name row \d+/)
        .map((input) => (input as HTMLInputElement).value)
      expect(trades).toEqual(['Electrician', 'Painter'])
    })
    expect(savedManpower(onSave).map((row) => row.trade)).toEqual(['Electrician', 'Painter'])
    expect(useWorkspaceUI.getState().toast?.message).toBe('Moved "Painter"')

    // Focus stays on the same day cell, now in the row's new position.
    await waitFor(() => expect(document.activeElement).toBe(firstDayCell('Painter')))
  })

  test('Alt+ArrowUp on the first row is a no-op', () => {
    const { onSave } = setup([tradeRow('mp-1', 'Painter', NA), tradeRow('mp-2', 'Electrician', NA)])

    fireEvent.keyDown(firstDayCell('Painter'), { key: 'ArrowUp', altKey: true })

    expect(onSave).not.toHaveBeenCalled()
    expect(useWorkspaceUI.getState().toast).toBeNull()
  })

  test('exposes a keyboard-accessible reorder handle per trade', () => {
    setup([tradeRow('mp-1', 'Painter', NA), tradeRow('mp-2', 'Electrician', NA)])

    const handle = screen.getByRole('button', { name: 'Reorder Painter' })
    expect(handle).toHaveAttribute('aria-roledescription', 'sortable')
    expect(screen.getByRole('button', { name: 'Reorder Electrician' })).toBeInTheDocument()
  })

  test('shows the keyboard hint under the sheet', () => {
    setup([tradeRow('mp-1', 'Painter', NA)])
    expect(
      screen.getByText('↑↓←→ move · Shift+↑↓ ±1 · Alt+↑↓ reorder row · clear a cell for N/A'),
    ).toBeInTheDocument()
  })
})
