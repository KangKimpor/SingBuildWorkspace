import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { MatSourcePanel } from './MatSourcePanel'
import type { MatItem } from './types'

const item: MatItem = {
  id: 'm1',
  package: 'bp03',
  sheet: 'id',
  pos: 1,
  kind: 'item',
  data: {
    cols: { no: '1.1', code: 'ST-01', description: 'Marble wall panel', pic: 'Dara' },
    cells: {},
  },
  edits: {},
  updatedAt: '2026-12-17T00:00:00.000Z',
}

test('Person In Charge menu portals inside the MatSourcePanel dialog and lets the user pick an option', async () => {
  const onFields = vi.fn().mockResolvedValue(undefined)
  const onClose = vi.fn()
  render(
    <MatSourcePanel
      item={item}
      picOptions={['Dara', 'Chhorvoan', 'Sitha']}
      onClose={onClose}
      onFields={onFields}
      onPicture={vi.fn()}
    />,
  )

  const dialog = screen.getByRole('dialog', { name: 'Material Source' })
  const picTrigger = within(dialog).getByRole('combobox', { name: 'Person In Charge' })
  expect(picTrigger).toHaveTextContent('Dara')

  fireEvent.click(picTrigger)

  const listbox = await within(dialog).findByRole('listbox', { name: 'Person In Charge' })
  const option = within(listbox).getByRole('option', { name: 'Chhorvoan' })
  fireEvent.click(option)

  expect(within(dialog).queryByRole('listbox')).toBeNull()
  expect(picTrigger).toHaveTextContent('Chhorvoan')

  fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }))
  await waitFor(() => expect(onFields).toHaveBeenCalledWith('m1', { pic: 'Chhorvoan' }))
  expect(onClose).toHaveBeenCalledOnce()
})
