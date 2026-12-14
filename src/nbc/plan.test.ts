import { expect, test } from 'vitest'
import { daysToCompletion, NBC_PLAN, plannedProgress, projectPlan } from './plan'

test('each package ends on the latest handover date in its schedule', () => {
  expect(projectPlan('nbc-bp02').completion).toBe('2027-01-26')
  expect(projectPlan('nbc-bp03').completion).toBe('2027-02-28')
  expect(projectPlan('nbc-bp04').completion).toBe('2027-02-28')
})

test('every curve starts at 0 on commencement, only rises, and reaches 100% on the handover date', () => {
  for (const id of ['nbc-bp02', 'nbc-bp03', 'nbc-bp04']) {
    const { commencement, completion, points } = projectPlan(id)
    expect(points[0]).toEqual([commencement, 0])
    expect(points.at(-1)).toEqual([completion, 1])
    expect(points.every((p, i, all) => i === 0 || (p[0] > all[i - 1]![0] && p[1] >= all[i - 1]![1]))).toBe(true)
  }
})

test('planned progress interpolates between weekly points and clamps at both ends', () => {
  expect(plannedProgress('2026-01-01')).toBe(0)
  expect(plannedProgress('2026-03-29')).toBeCloseTo(.029, 10)
  expect(plannedProgress('2026-04-02')).toBeCloseTo(.029 + (.039 - .029) * 4 / 7, 10)
  expect(plannedProgress('2027-03-30')).toBe(1)
  expect(NBC_PLAN).toBe(projectPlan('nbc-bp03'))
})

test('days to completion count down to the handover date and go negative afterwards', () => {
  expect(daysToCompletion('2027-02-18')).toBe(10)
  expect(daysToCompletion('2027-02-28')).toBe(0)
  expect(daysToCompletion('2027-03-10')).toBe(-10)
})
