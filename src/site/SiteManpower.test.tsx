import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { useWorkspaceUI } from '@/shell/workspace'
import { SiteManpower } from './SiteManpower'
import { fetchTelegramManpower } from './telegramApi'
import type { ManpowerDays, ManpowerRow, SiteWeek, SiteWeekPatch } from './types'

vi.mock('./telegramApi', () => ({ fetchTelegramManpower: vi.fn() }))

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

function dayInput(rowIdx: number, dayIdx: number): HTMLInputElement {
  const el = document.querySelector<HTMLInputElement>(`input[data-mp-cell="${rowIdx}:${dayIdx}"]`)
  expect(el).not.toBeNull()
  return el!
}

function dayCell(rowIdx: number, dayIdx: number): HTMLTableCellElement {
  return dayInput(rowIdx, dayIdx).closest('td') as HTMLTableCellElement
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
    vi.clearAllMocks()
    useWorkspaceUI.setState({ toast: null })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('renders ARIA grid with roving tabindex, N/A days and em-dash totals', () => {
    setup([tradeRow('mp-1', 'Painter', NA), tradeRow('mp-2', 'Electrician', NA)])

    const grid = screen.getByRole('grid', { name: /Manpower headcount grid/i })
    expect(grid).toHaveAttribute('aria-multiselectable', 'true')
    expect(within(grid).getAllByRole('gridcell')).toHaveLength(14)

    // Roving tabindex: only cell (0,0) starts tabbable.
    expect(dayInput(0, 0)).toHaveAttribute('tabindex', '0')
    expect(dayInput(0, 1)).toHaveAttribute('tabindex', '-1')
    expect(dayInput(1, 0)).toHaveAttribute('tabindex', '-1')

    const cell = firstDayCell('Painter')
    expect(cell).toHaveValue('')
    expect(cell).toHaveAttribute('placeholder', 'N/A')
    expect(cell.getAttribute('aria-label')).toMatch(/not available/i)

    // Every day has no report at all: row totals and the daily total row show "—", never 0.
    expect(within(rowOf('Painter')).getByText('—')).toBeInTheDocument()
    const cells = footCells()
    for (let day = 0; day < 7; day++) expect(cells[2 + day]!.textContent).toBe('—')
  })

  test('keyboard entry: typing a digit replaces value, Enter commits and moves down, Shift+Enter moves up', async () => {
    const { onSave } = setup([
      tradeRow('mp-1', 'Painter', [12, null, null, null, null, null, null]),
      tradeRow('mp-2', 'Electrician', NA),
    ])

    const c00 = dayInput(0, 0)
    const c10 = dayInput(1, 0)

    fireEvent.mouseDown(c00)
    expect(dayCell(0, 0)).toHaveAttribute('aria-selected', 'true')

    // Typing a digit replaces existing "12" (as in Excel) and updates totals live.
    fireEvent.keyDown(c00, { key: '4' })
    expect(c00).toHaveValue('4')
    expect(within(rowOf('Painter')).getByText('4')).toBeInTheDocument()

    // Enter commits (1 save) and moves focus + active cell down to row 1, col 0.
    fireEvent.keyDown(c00, { key: 'Enter' })
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(savedManpower(onSave)[0]!.days).toEqual([4, null, null, null, null, null, null])
    expect(document.activeElement).toBe(c10)
    expect(dayCell(1, 0)).toHaveAttribute('aria-selected', 'true')
    expect(c10).toHaveAttribute('tabindex', '0')

    // Shift+Enter moves back up to row 0, col 0.
    fireEvent.keyDown(c10, { key: 'Enter', shiftKey: true })
    expect(document.activeElement).toBe(c00)
    expect(dayCell(0, 0)).toHaveAttribute('aria-selected', 'true')

    await waitFor(() => {
      const cells = footCells()
      expect(cells[2]!.textContent).toBe('4')
      expect(cells[3]!.textContent).toBe('—')
    })
  })

  test('F2 and double-click edit in place, Escape cancels without saving, typing "N/A" sets N/A', () => {
    const { onSave } = setup([tradeRow('mp-1', 'Painter', [12, 5, null, null, null, null, null])])

    const c00 = dayInput(0, 0)
    fireEvent.mouseDown(c00)

    // F2 keeps existing value "12"
    fireEvent.keyDown(c00, { key: 'F2' })
    expect(c00).toHaveAttribute('data-editing', 'true')
    expect(c00).toHaveValue('12')

    fireEvent.change(c00, { target: { value: '99' } })
    expect(c00).toHaveValue('99')

    // Escape cancels the edit and restores 12 without calling onSaveWeek
    fireEvent.keyDown(c00, { key: 'Escape' })
    expect(c00).toHaveValue('12')
    expect(c00).not.toHaveAttribute('data-editing')
    expect(onSave).not.toHaveBeenCalled()

    // Double-click edits in place; typing "n/a" sets cell back to N/A
    const c01 = dayInput(0, 1)
    fireEvent.doubleClick(c01)
    expect(c01).toHaveAttribute('data-editing', 'true')
    expect(c01).toHaveValue('5')
    fireEvent.change(c01, { target: { value: 'n/a' } })
    fireEvent.keyDown(c01, { key: 'Enter' })

    expect(onSave).toHaveBeenCalledTimes(1)
    expect(savedManpower(onSave)[0]!.days).toEqual([12, null, null, null, null, null, null])
  })

  test('Arrow keys move active cell and Tab / Shift+Tab wrap across rows', () => {
    setup([tradeRow('mp-1', 'Painter', NA), tradeRow('mp-2', 'Electrician', NA)])

    const c00 = dayInput(0, 0)
    fireEvent.mouseDown(c00)
    fireEvent.keyDown(c00, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(dayInput(0, 1))

    fireEvent.keyDown(dayInput(0, 1), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(dayInput(1, 1))

    // Tab from last column of row 0 wraps to first column of row 1
    fireEvent.mouseDown(dayInput(0, 6))
    fireEvent.keyDown(dayInput(0, 6), { key: 'Tab' })
    expect(document.activeElement).toBe(dayInput(1, 0))

    // Shift+Tab from first column of row 1 wraps back to last column of row 0
    fireEvent.keyDown(dayInput(1, 0), { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(dayInput(0, 6))
  })

  test('Shift+Arrow extends rectangular range and Delete clears every selected cell to N/A in one save with Undo', async () => {
    const { onSave } = setup([
      tradeRow('mp-1', 'Painter', [4, 5, 6, null, null, null, null]),
      tradeRow('mp-2', 'Electrician', [7, 8, 9, null, null, null, null]),
    ])

    const c00 = dayInput(0, 0)
    fireEvent.mouseDown(c00)
    fireEvent.keyDown(c00, { key: 'ArrowRight', shiftKey: true })
    fireEvent.keyDown(c00, { key: 'ArrowDown', shiftKey: true })

    // 2x2 selection: (0,0), (0,1), (1,0), (1,1)
    expect(dayCell(0, 0)).toHaveAttribute('aria-selected', 'true')
    expect(dayCell(0, 1)).toHaveAttribute('aria-selected', 'true')
    expect(dayCell(1, 0)).toHaveAttribute('aria-selected', 'true')
    expect(dayCell(1, 1)).toHaveAttribute('aria-selected', 'true')
    expect(dayCell(0, 2)).toHaveAttribute('aria-selected', 'false')

    // Delete clears the entire 2x2 range in one save
    fireEvent.keyDown(c00, { key: 'Delete' })
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(savedManpower(onSave)[0]!.days).toEqual([null, null, 6, null, null, null, null])
    expect(savedManpower(onSave)[1]!.days).toEqual([null, null, 9, null, null, null, null])

    const toast = useWorkspaceUI.getState().toast
    expect(toast?.message).toBe('Cleared 4 cells to N/A')
    expect(typeof toast?.undo).toBe('function')

    // Visually hidden live hint reflects the clear result
    expect(screen.getByRole('status', { name: 'Manpower grid status' })).toHaveTextContent(
      'Cleared 4 cells to N/A',
    )

    // Undo restores all 4 cells in one save
    act(() => {
      toast?.undo?.()
    })
    expect(onSave).toHaveBeenCalledTimes(2)
    expect(savedManpower(onSave)[0]!.days).toEqual([4, 5, 6, null, null, null, null])
    expect(savedManpower(onSave)[1]!.days).toEqual([7, 8, 9, null, null, null, null])
  })

  test('click-drag and Shift+click select ranges and Ctrl+C copies TSV (N/A as empty)', () => {
    setup([
      tradeRow('mp-1', 'Painter', [4, null, 0, null, null, null, null]),
      tradeRow('mp-2', 'Electrician', [2, 3, null, null, null, null, null]),
    ])

    // Click-drag from (0,0) to (1,2)
    fireEvent.mouseDown(dayCell(0, 0))
    fireEvent.mouseEnter(dayCell(1, 2))
    fireEvent.mouseUp(window)

    expect(dayCell(0, 0)).toHaveAttribute('aria-selected', 'true')
    expect(dayCell(1, 2)).toHaveAttribute('aria-selected', 'true')

    const setData = vi.fn()
    fireEvent.copy(dayInput(0, 0), { clipboardData: { setData } })
    expect(setData).toHaveBeenCalledWith('text/plain', '4\t\t0\n2\t3\t')

    // Shift+click shrinks selection to (0,0)..(0,1)
    fireEvent.click(dayCell(0, 1), { shiftKey: true })
    expect(dayCell(0, 1)).toHaveAttribute('aria-selected', 'true')
    expect(dayCell(1, 2)).toHaveAttribute('aria-selected', 'false')
  })

  test('TSV paste of a 2x3 block saves once, updates totals, and supports Undo', async () => {
    const { onSave } = setup([
      tradeRow('mp-1', 'Painter', [1, 1, 1, 1, null, null, null]),
      tradeRow('mp-2', 'Electrician', [2, 2, 2, 2, null, null, null]),
    ])

    const c01 = dayInput(0, 1)
    fireEvent.mouseDown(c01)

    fireEvent.paste(c01, {
      clipboardData: {
        getData: () => '10\tN/A\t3\r\n0\t\t8\r\n',
      },
    })

    // Single onSaveWeek call for the whole 2x3 block
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(savedManpower(onSave)[0]!.days).toEqual([1, 10, null, 3, null, null, null])
    expect(savedManpower(onSave)[1]!.days).toEqual([2, 0, null, 8, null, null, null])

    const toast = useWorkspaceUI.getState().toast
    expect(toast?.message).toBe('Pasted 6 cells')
    expect(typeof toast?.undo).toBe('function')
    expect(screen.getByRole('status', { name: 'Manpower grid status' })).toHaveTextContent('Pasted 6 cells')

    // Undo restores the pre-paste snapshot
    act(() => {
      toast?.undo?.()
    })
    expect(onSave).toHaveBeenCalledTimes(2)
    expect(savedManpower(onSave)[0]!.days).toEqual([1, 1, 1, 1, null, null, null])
    expect(savedManpower(onSave)[1]!.days).toEqual([2, 2, 2, 2, null, null, null])
  })

  test('TSV paste skips invalid values and reports skipped count in toast', () => {
    const { onSave } = setup([tradeRow('mp-1', 'Painter', [5, 6, 7, null, null, null, null])])

    const c00 = dayInput(0, 0)
    fireEvent.mouseDown(c00)
    fireEvent.paste(c00, {
      clipboardData: {
        getData: () => '4\t-3\t2.5\tabc',
      },
    })

    expect(onSave).toHaveBeenCalledTimes(1)
    // Only col 0 ("4") applied; cols 1, 2, 3 were invalid and untouched
    expect(savedManpower(onSave)[0]!.days).toEqual([4, 6, 7, null, null, null, null])
    expect(useWorkspaceUI.getState().toast?.message).toBe('Pasted 1 cell · skipped 3 invalid cells')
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

  test('shows the updated Excel keyboard hint under the sheet', () => {
    setup([tradeRow('mp-1', 'Painter', NA)])
    expect(
      screen.getByText(/Shift\+arrows select · Enter down · F2 edit · Del clear \(N\/A\) · Ctrl\+C\/V copy\/paste/),
    ).toBeInTheDocument()
  })

  test('renders Telegram AI button with tooltip, busy state, success sparks, and error shake', async () => {
    let resolveFetch!: (value: { chat: string; messages: { id: number; date: string; sender: string; text: string }[] }) => void
    vi.mocked(fetchTelegramManpower).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }),
    )

    const { onSave } = setup([tradeRow('mp-1', 'Painter', NA)])
    const btn = screen.getByRole('button', { name: 'Telegram AI' })
    expect(btn).toHaveAttribute('data-state', 'idle')
    expect(btn).toHaveAttribute('title', expect.stringMatching(/foreman's daily Telegram reports/i))

    // Idle -> Busy
    fireEvent.click(btn)
    expect(btn).toBeDisabled()
    expect(btn).toHaveAttribute('data-state', 'busy')
    expect(btn).toHaveTextContent('Reading reports…')

    // Busy -> Success
    resolveFetch({
      chat: 'Chamkarmon Site',
      messages: [
        {
          id: 1,
          date: '2025-01-06T08:00:00+07:00',
          sender: 'Chin Sros',
          text: [
            '2025/01/06',
            'មេការ: 1',
            'សុវត្ថិភាព:0',
            'ជាងការ៉ូនិងរៀបឥដ្ឋ:0',
            'ជាងដែក:2',
            'ជាងឈើ:1',
            'ជាងទឹកនិងភ្លើង:3',
            'ជាងថ្នាំ:4',
            'អនាម័យ:1',
            'ក្រុមម៉ៅក្រៅ:0',
            'សរុប:12នាក់',
          ].join('\n'),
        },
      ],
    })

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(btn).toHaveAttribute('data-state', 'success')
    expect(btn).toHaveTextContent('Filled 1 day')
    expect(document.querySelectorAll('.site-tg-ai-spark')).toHaveLength(10)

    // Error state triggers shake attribute and existing error toast
    vi.mocked(fetchTelegramManpower).mockRejectedValueOnce(new Error('Telegram offline'))
    fireEvent.click(btn)
    await waitFor(() => expect(btn).toHaveAttribute('data-state', 'error'))
    expect(useWorkspaceUI.getState().toast?.message).toBe('Telegram offline')
  })
})
