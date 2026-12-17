import { fireEvent, render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import Trend from './Trend'

const summary = { projectId: 'nbc-bp03', previous: .1, contributions: {}, updatedAt: '' }

test('actual points come only from confirmed summaries in week order, newest week first in the table, drawn against the plan, with a table view', () => {
  render(<Trend today="2026-10-28" summaries={[
    { ...summary, id: 'later', weekStart: '2026-10-25', overall: .4 },
    { ...summary, id: 'earlier', weekStart: '2026-10-18', overall: .2 },
  ]}/>)
  const chart = screen.getByRole('img')
  expect(chart.querySelector('[data-series=plan]')?.getAttribute('data-points')?.split(' ')).toHaveLength(51)
  expect(chart.querySelector('[data-series=actual]')?.getAttribute('data-points')?.split(' ')).toHaveLength(2)
  expect(chart.querySelectorAll('circle')).toHaveLength(2)
  expect(chart.textContent).toContain('Deadline 28 Feb 2027')
  fireEvent.click(screen.getByRole('button', { name: 'Table' }))
  expect(screen.getByRole('button', { name: 'Table' }).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getAllByRole('row').slice(1).map((row) => row.textContent)).toEqual(['25 Oct – 31 Oct51.07%40.00%+30.00%', '18 Oct – 24 Oct50.17%20.00%+10.00%'])
})

test('hovering a past week shows its percentage, change and planned progress', () => {
  render(<Trend today="2026-10-28" summaries={[
    { ...summary, id: 'later', weekStart: '2026-10-25', previous: .2, overall: .4 },
    { ...summary, id: 'earlier', weekStart: '2026-10-18', previous: .1, overall: .2 },
  ]}/>)
  const plot = document.querySelector('.nbc-trend-plot') as HTMLElement
  expect(plot.querySelector('.nbc-trend-tip')).toBeNull()
  const circles = plot.querySelectorAll('circle')
  expect(circles).toHaveLength(2)
  fireEvent.mouseEnter(circles[0]!)
  const tip = plot.querySelector('.nbc-trend-tip') as HTMLElement
  expect(tip).not.toBeNull()
  expect(tip.textContent).toContain('18 Oct – 24 Oct')
  expect(tip.textContent).toContain('20.00%')
  expect(tip.textContent).toContain('Plan 50.17%')
  fireEvent.mouseLeave(plot)
  expect(plot.querySelector('.nbc-trend-tip')).toBeNull()
})

test('hovering the planned line away from actual weeks shows the planned progress for that week', () => {
  render(<Trend today="2026-10-28" summaries={[]}/>)
  const plot = document.querySelector('.nbc-trend-plot') as HTMLElement
  const hit = plot.querySelector('.nbc-trend-plan-hit') as SVGRectElement
  // jsdom lays nothing out: the svg sits at 0, so clientX is the chart x. The default width is 880.
  const x = Number(hit.getAttribute('x')) + Number(hit.getAttribute('width')) / 2
  fireEvent.mouseMove(hit, { clientX: x })
  const tip = plot.querySelector('.nbc-trend-tip') as HTMLElement
  expect(tip).not.toBeNull()
  expect(tip.textContent).toMatch(/Planned/)
  expect(tip.textContent).toMatch(/\d+\.\d{2}%/)
  fireEvent.mouseLeave(plot)
  expect(plot.querySelector('.nbc-trend-tip')).toBeNull()
})

test('empty history still shows the plan and says there are no confirmed weeks', () => {
  render(<Trend summaries={[]}/>)
  expect(screen.getByRole('img').getAttribute('aria-label')).toContain('No confirmed reporting weeks')
  expect(document.querySelectorAll('.nbc-trend circle')).toHaveLength(0)
  expect(document.querySelector('[data-series=plan]')).toBeTruthy()
})

test('Today aligns on the month axis baseline and hides colliding month labels', () => {
  render(<Trend today="2026-11-22" summaries={[
    { ...summary, id: 'w1', weekStart: '2026-11-15', overall: .8 },
  ]}/>)
  const chart = screen.getByRole('img')
  const xLabels = [...chart.querySelectorAll('text.nbc-trend-axis')].filter((el) => !el.textContent?.endsWith('%'))
  const todayEl = xLabels.find((el) => el.textContent === 'Today')
  expect(todayEl).toBeTruthy()
  const ys = new Set(xLabels.map((el) => el.getAttribute('y')))
  expect(ys.size).toBe(1)
  expect(xLabels.map((el) => el.textContent)).toContain('Nov')
  expect(xLabels.map((el) => el.textContent)).not.toContain('Dec')
  const xs = xLabels.map((el) => Number(el.getAttribute('x'))).sort((a, b) => a - b)
  for (let i = 1; i < xs.length; i++) expect(xs[i]! - xs[i - 1]!).toBeGreaterThanOrEqual(44)
})
