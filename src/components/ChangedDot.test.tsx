import { fireEvent, render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { ChangedDot } from './ChangedDot'

test('touch tap (pointerdown touch -> compatibility hover/focus -> click) leaves tip open and closes on second tap, outside tap, or Escape', () => {
  render(
    <div>
      <ChangedDot previous="4" who="Dara" when="15 Nov, 10:00" />
      <button type="button">Outside</button>
    </div>,
  )

  const dot = screen.getByRole('button', { name: 'Previous value: 4, changed this week' })

  // Touch tap sequence: pointerdown(touch), compatibility mouseover/mouseenter, focus, click.
  fireEvent.pointerDown(dot, { pointerType: 'touch' })
  fireEvent.mouseOver(dot)
  fireEvent.mouseEnter(dot)
  fireEvent.focus(dot)
  fireEvent.click(dot)

  const tip = screen.getByRole('tooltip')
  expect(tip).toHaveTextContent('Previous4')
  expect(tip).toHaveTextContent('Dara · 15 Nov, 10:00')

  // Second touch tap on the dot toggles the tip closed.
  fireEvent.pointerDown(dot, { pointerType: 'touch' })
  fireEvent.focus(dot)
  fireEvent.click(dot)
  expect(screen.queryByRole('tooltip')).toBeNull()

  // Reopen with a touch tap, then dismiss with an outside tap.
  fireEvent.pointerDown(dot, { pointerType: 'touch' })
  fireEvent.focus(dot)
  fireEvent.click(dot)
  expect(screen.getByRole('tooltip')).toBeInTheDocument()
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Outside' }), { pointerType: 'touch' })
  expect(screen.queryByRole('tooltip')).toBeNull()

  // Reopen with a touch tap, then dismiss with Escape.
  fireEvent.pointerDown(dot, { pointerType: 'touch' })
  fireEvent.focus(dot)
  fireEvent.click(dot)
  expect(screen.getByRole('tooltip')).toBeInTheDocument()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('tooltip')).toBeNull()
})

test('hover only opens for mouse pointers, not touch pointers', () => {
  render(<ChangedDot previous="10%" />)
  const dot = screen.getByRole('button', { name: 'Previous value: 10%, changed this week' })

  fireEvent.pointerEnter(dot, { pointerType: 'touch' })
  expect(screen.queryByRole('tooltip')).toBeNull()

  fireEvent.pointerEnter(dot, { pointerType: 'mouse' })
  expect(screen.getByRole('tooltip')).toHaveTextContent('Previous10%')

  fireEvent.pointerLeave(dot, { pointerType: 'mouse' })
  expect(screen.queryByRole('tooltip')).toBeNull()
})
