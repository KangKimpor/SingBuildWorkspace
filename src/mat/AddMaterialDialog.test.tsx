import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { AddMaterialDialog } from './AddMaterialDialog'
import { suggestNextItemNo } from './NoCombobox'
import { sectionTree } from './stage'
import { MS_STATUS_OPTIONS } from './types'
import type { MatItem } from './types'

const NOW = '2026-12-17T00:00:00.000Z'

function makeSection(id: string, pos: number, no: string, name: string, sheet: 'id' | 'mep' = 'id', opts: { level?: number; end?: number } = {}): MatItem {
  return {
    id,
    package: 'bp03',
    sheet,
    pos,
    kind: 'section',
    data: { cols: { no, description: name }, cells: {}, level: opts.level ?? 0, end: opts.end },
    edits: {},
    updatedAt: NOW,
  }
}

function makeItem(id: string, pos: number, no: string, description: string, sheet: 'id' | 'mep' = 'id'): MatItem {
  return {
    id,
    package: 'bp03',
    sheet,
    pos,
    kind: 'item',
    data: { cols: { no, code: `C-${id}`, description, msStatus: 'Not Yet Submit' }, cells: {} },
    edits: {},
    updatedAt: NOW,
  }
}

describe('suggestNextItemNo', () => {
  test('increments dot-separated, multi-digit, zero-padded, and letter-suffixed numbers and falls back to free text', () => {
    expect(suggestNextItemNo('1', ['1.1', '1.2', '1.3'])).toBe('1.4')
    expect(suggestNextItemNo('2', ['2.1', '2.2', '2.9', '2.10'])).toBe('2.11')
    expect(suggestNextItemNo('', ['A-01', 'A-02'])).toBe('A-03')
    expect(suggestNextItemNo('', ['1.1a', '1.1b'])).toBe('1.1c')
    expect(suggestNextItemNo('1', ['1.1', '1.1a', '1.2'])).toBe('1.3')
    expect(suggestNextItemNo('3', [])).toBe('3.1')
    expect(suggestNextItemNo('', ['TBD', 'Misc'])).toBe('')
  })
})

describe('AddMaterialDialog', () => {
  const originalSupports = typeof CSS !== 'undefined' ? CSS.supports : undefined

  afterEach(() => {
    if (typeof CSS !== 'undefined') {
      Object.defineProperty(CSS, 'supports', { configurable: true, value: originalSupports })
    }
  })

  test('auto-grows Description and Specification textareas via JS fallback when field-sizing is unsupported', () => {
    if (typeof CSS !== 'undefined') {
      Object.defineProperty(CSS, 'supports', { configurable: true, value: () => false })
    }
    const rows = [makeSection('s1', 1, '1', 'Wall Finishing', 'id', { end: 2 }), makeItem('i1', 2, '1.1', 'Porcelain tile')]
    const tree = sectionTree(rows)
    render(
      <AddMaterialDialog
        open
        sheet="id"
        sections={tree.sections}
        items={rows.filter((r) => r.kind === 'item')}
        pathOf={tree.pathOf}
        picOptions={['Chhorvoan', 'EangKheng']}
        onClose={vi.fn()}
        onAdd={vi.fn()}
      />,
    )
    const dialog = screen.getByRole('dialog', { name: 'Add material' })
    expect(within(dialog).getByText('Required')).toBeInTheDocument()

    const desc = within(dialog).getByLabelText(/^Description/) as HTMLTextAreaElement
    Object.defineProperty(desc, 'scrollHeight', { configurable: true, value: 118 })
    fireEvent.change(desc, { target: { value: 'Line 1\nLine 2\nLine 3\nLine 4' } })
    expect(desc.style.height).toBe('118px')

    const spec = within(dialog).getByRole('textbox', { name: 'Specification' }) as HTMLTextAreaElement
    Object.defineProperty(spec, 'scrollHeight', { configurable: true, value: 260 })
    fireEvent.change(spec, { target: { value: 'Very long specification text' } })
    expect(spec.style.height).toBe('180px')
  })

  test('No. combobox lists existing section items, suggests New: next number, warns on duplicate, and keeps Escape scoped', async () => {
    const rows = [
      makeSection('s1', 1, '1', 'Wall Finishing', 'id', { end: 4 }),
      makeItem('i1', 2, '1.1', 'Porcelain floor tile'),
      makeItem('i2', 3, '1.2', 'Marble cladding'),
      makeItem('i3', 4, '1.3', 'Brass trim'),
    ]
    const tree = sectionTree(rows)
    const onClose = vi.fn()
    const onAdd = vi.fn().mockResolvedValue(rows[1])
    render(
      <AddMaterialDialog
        open
        sheet="id"
        sections={tree.sections}
        items={rows.filter((r) => r.kind === 'item')}
        pathOf={tree.pathOf}
        picOptions={['Chhorvoan']}
        onClose={onClose}
        onAdd={onAdd}
      />,
    )

    const dialog = screen.getByRole('dialog', { name: 'Add material' })
    const noInput = within(dialog).getByRole('combobox', { name: 'No.' })
    expect(noInput).toHaveValue('')

    // Open with ArrowDown: shows "New: 1.4" first, followed by existing items with descriptions.
    fireEvent.keyDown(noInput, { key: 'ArrowDown' })
    const listbox = await within(dialog).findByRole('listbox', { name: 'No. suggestions' })
    const options = within(listbox).getAllByRole('option')
    expect(options[0]).toHaveTextContent('New:1.4')
    expect(options[1]).toHaveTextContent('1.1Porcelain floor tile')
    expect(options[2]).toHaveTextContent('1.2Marble cladding')
    expect(options[3]).toHaveTextContent('1.3Brass trim')

    // Escape closes only the combobox menu, not the dialog.
    fireEvent.keyDown(noInput, { key: 'Escape' })
    expect(within(dialog).queryByRole('listbox', { name: 'No. suggestions' })).toBeNull()
    expect(onClose).not.toHaveBeenCalled()

    // Picking an existing number shows the duplicate hint.
    fireEvent.click(noInput)
    fireEvent.click(await within(dialog).findByRole('option', { name: /1\.2\s*Marble cladding/ }))
    expect(noInput).toHaveValue('1.2')
    expect(within(dialog).getByRole('status')).toHaveTextContent('Matches existing row 1.2 (Marble cladding)')

    // Picking "New: 1.4" clears the duplicate hint.
    fireEvent.click(noInput)
    fireEvent.click(await within(dialog).findByRole('option', { name: /New:\s*1\.4/ }))
    expect(noInput).toHaveValue('1.4')
    expect(within(dialog).queryByRole('status')).toBeNull()

    // Free typing still works.
    fireEvent.change(noInput, { target: { value: '1.4-REV' } })
    expect(noInput).toHaveValue('1.4-REV')
  })

  test('MEP No. combobox preserves "numbered for you" and updates when switching System', () => {
    const rows = [
      makeSection('m1', 1, '1', 'ACMV SYSTEM', 'mep', { end: 2 }),
      makeItem('i1', 2, '1.1', 'Fan Coil Unit', 'mep'),
      makeSection('m2', 3, '2', 'ELECTRICAL SYSTEM', 'mep', { end: 5 }),
      makeItem('i2', 4, '2.9', 'Distribution Board', 'mep'),
      makeItem('i3', 5, '2.10', 'Cable Tray', 'mep'),
    ]
    const tree = sectionTree(rows)
    render(
      <AddMaterialDialog
        open
        sheet="mep"
        sections={tree.sections}
        items={rows.filter((r) => r.kind === 'item')}
        pathOf={tree.pathOf}
        picOptions={[]}
        onClose={vi.fn()}
        onAdd={vi.fn()}
      />,
    )
    const dialog = screen.getByRole('dialog', { name: 'Add material' })
    expect(within(dialog).getByRole('combobox', { name: 'No.' })).toHaveValue('1.2')
    fireEvent.change(within(dialog).getByLabelText('System'), { target: { value: 'm2' } })
    expect(within(dialog).getByRole('combobox', { name: 'No.' })).toHaveValue('2.11')
  })

  test('Owner (PIC) and Submission status render custom Apple-style popup menus with avatars and StagePill badges', async () => {
    const rows = [makeSection('s1', 1, '1', 'Wall Finishing', 'id', { end: 2 }), makeItem('i1', 2, '1.1', 'Tile')]
    const tree = sectionTree(rows)
    const onAdd = vi.fn().mockResolvedValue(rows[1])
    render(
      <AddMaterialDialog
        open
        sheet="id"
        sections={tree.sections}
        items={rows.filter((r) => r.kind === 'item')}
        pathOf={tree.pathOf}
        picOptions={['Chhorvoan', 'EangKheng']}
        onClose={vi.fn()}
        onAdd={onAdd}
      />,
    )

    const dialog = screen.getByRole('dialog', { name: 'Add material' })

    // Owner (PIC) custom popup menu with coloured avatars, Unassigned, and Someone else…
    const picTrigger = within(dialog).getByRole('combobox', { name: 'Owner (PIC)' })
    expect(picTrigger).toHaveTextContent('Unassigned')
    fireEvent.keyDown(picTrigger, { key: 'ArrowDown' })
    const picList = await within(dialog).findByRole('listbox', { name: 'Owner (PIC)' })
    const chhorvoanOpt = within(picList).getByRole('option', { name: 'Chhorvoan' })
    expect(chhorvoanOpt.querySelector('.nbc-av')).toHaveAttribute('data-initials', 'C')
    expect(within(picList).getByRole('option', { name: 'Someone else…' })).toBeInTheDocument()

    // Select EangKheng, then test Someone else… & Choose from list, then re-select Chhorvoan.
    fireEvent.click(within(picList).getByRole('option', { name: 'EangKheng' }))
    expect(picTrigger).toHaveTextContent('EangKheng')

    fireEvent.click(picTrigger)
    fireEvent.click(await within(dialog).findByRole('option', { name: 'Someone else…' }))
    const customInput = within(dialog).getByRole('textbox', { name: 'Owner (PIC)' })
    fireEvent.change(customInput, { target: { value: 'Sokha' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Choose from list' }))
    const restoredTrigger = within(dialog).getByRole('combobox', { name: 'Owner (PIC)' })
    fireEvent.click(restoredTrigger)
    fireEvent.click(await within(dialog).findByRole('option', { name: 'Chhorvoan' }))
    expect(restoredTrigger).toHaveTextContent('Chhorvoan')

    // Submission status custom popup menu with StagePill coloured capsules and type-ahead.
    const statusTrigger = within(dialog).getByRole('combobox', { name: 'Submission status' })
    expect(statusTrigger.querySelector('.mi-stage')).toHaveAttribute('data-stage', 'notsub')
    fireEvent.keyDown(statusTrigger, { key: 'ArrowDown' })
    const statusList = await within(dialog).findByRole('listbox', { name: 'Submission status' })
    for (const opt of MS_STATUS_OPTIONS) {
      expect(within(statusList).getByRole('option', { name: opt })).toBeInTheDocument()
    }
    const approvedOpt = within(statusList).getByRole('option', { name: 'Approved' })
    expect(approvedOpt.querySelector('.mi-stage')).toHaveAttribute('data-stage', 'approved')
    expect(within(statusList).getByRole('option', { name: 'Under Review' }).querySelector('.mi-stage')).toHaveAttribute('data-stage', 'review')
    expect(within(statusList).getByRole('option', { name: 'Rejected' }).querySelector('.mi-stage')).toHaveAttribute('data-stage', 'revise')
    expect(within(statusList).getByRole('option', { name: 'Not Required' }).querySelector('.mi-stage')).toHaveAttribute('data-stage', 'notreq')

    // Type-ahead jumps to Rejected, then Enter/click picks it.
    fireEvent.keyDown(statusList, { key: 'r' })
    fireEvent.keyDown(statusList, { key: 'e' })
    fireEvent.keyDown(statusList, { key: 'j' })
    await waitFor(() => expect(within(statusList).getByRole('option', { name: 'Rejected' })).toHaveFocus())
    fireEvent.click(within(statusList).getByRole('option', { name: 'Rejected' }))
    expect(statusTrigger).toHaveTextContent('Rejected')
    expect(statusTrigger.querySelector('.mi-stage')).toHaveAttribute('data-stage', 'revise')

    // Submit form and verify values.
    fireEvent.change(within(dialog).getByLabelText(/^Description/), { target: { value: 'Acoustic wall panel' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add material' }))
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({
      cols: expect.objectContaining({
        description: 'Acoustic wall panel',
        pic: 'Chhorvoan',
        msStatus: 'Rejected',
      }),
    })))
  })
})
