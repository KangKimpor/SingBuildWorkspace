import { expect, test } from 'vitest'
import { deadlineNote } from './deadline'

const week = '2026-10-25'
test('counts days, then hours, then flips to late at Saturday midnight in Phnom Penh', () => {
  expect(deadlineNote(week, Date.parse('2026-10-27T07:05:00Z'))).toMatchObject({ text: 'Due Fri 11:59 PM · 3d left', tone: 'calm', late: false })
  expect(deadlineNote(week, Date.parse('2026-10-30T09:00:00Z'))).toMatchObject({ text: 'Due Fri 11:59 PM · 8h left', tone: 'soon' })
  expect(deadlineNote(week, Date.parse('2026-10-30T16:30:00Z')).text).toBe('Due Fri 11:59 PM · <1h left')
  expect(deadlineNote(week, Date.parse('2026-10-30T17:00:00Z'))).toMatchObject({ tone: 'late', late: true })
  expect(deadlineNote(week, Date.parse('2026-11-01T12:00:00Z')).late).toBe(true)
})
test('an extended week names its Sunday deadline until it passes', () => {
  const extended = '2026-11-29'
  expect(deadlineNote(extended, Date.parse('2026-12-05T11:00:00+07:00'))).toMatchObject({ text: 'Due Sun 11:59 PM · 1d left', tone: 'calm', late: false })
  expect(deadlineNote(extended, Date.parse('2026-12-06T20:00:00+07:00'))).toMatchObject({ text: 'Due Sun 11:59 PM · 4h left', tone: 'soon' })
  expect(deadlineNote(extended, Date.parse('2026-12-07T00:00:00+07:00')).text).toBe('Deadline passed Sunday 11:59 PM · updates are marked Late')
})
