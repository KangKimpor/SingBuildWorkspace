import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { emptyContent, useWorkspace } from '@/data'
import NbcProject from './NbcProject'
import { fixtureActivities, fixtureProject } from './test-fixture'
import { submissionId } from './submissions'
import type { NbcActivity, NbcSubmission, NbcWeekSummary } from './types'
import { buildNbcWeeks, reconstructAsOfWeek, resolveSelectedWeek } from './weeks'

const summary = (weekStart: string, overall: number, previous: number): NbcWeekSummary => ({
  id: `${fixtureProject.id}:${weekStart}`,
  projectId: fixtureProject.id,
  weekStart,
  overall,
  previous,
  contributions: {},
  updatedAt: `${weekStart}T08:00:00Z`,
})

const confirmed = (
  weekStart: string,
  entries: NbcSubmission['entries'],
  opts: Partial<NbcSubmission> = {},
): NbcSubmission => ({
  id: submissionId(fixtureProject.id, weekStart, opts.handler ?? 'Tola'),
  projectId: fixtureProject.id,
  weekStart,
  handler: opts.handler ?? 'Tola',
  status: 'confirmed',
  confirmedAt: opts.confirmedAt ?? `${weekStart}T08:00:00Z`,
  confirmedBy: 'guest',
  late: false,
  note: '',
  entries,
  updatedAt: `${weekStart}T08:00:00Z`,
  ...opts,
})

describe('buildNbcWeeks', () => {
  test('builds contiguous WK-01..WK-NN weeks, carries forward missing summaries, and uses live overall for current week', () => {
    const weeks = buildNbcWeeks(
      [summary('2026-10-04', 0.2, 0.1), summary('2026-10-18', 0.45, 0.2)],
      [confirmed('2026-10-04', []), confirmed('2026-10-18', []), confirmed('2026-10-25', [])],
      '2026-10-25',
      0.52,
    )
    expect(weeks.map((w) => [w.reportNo, w.weekStart, w.actual, w.confirmedCount])).toEqual([
      ['WK-01', '2026-10-04', 0.2, 1],
      ['WK-02', '2026-10-11', 0.2, 0], // no summary -> carries WK-01 forward
      ['WK-03', '2026-10-18', 0.45, 1],
      ['WK-04', '2026-10-25', 0.52, 1], // current week uses live calculation
    ])
  })

  test('starts at the earliest submission week when no summary exists yet and falls back to one current week when empty', () => {
    const fromSub = buildNbcWeeks([], [confirmed('2026-10-11', [])], '2026-10-25', 0.3)
    expect(fromSub.map((w) => w.reportNo)).toEqual(['WK-01', 'WK-02', 'WK-03'])
    expect(fromSub[0]!.actual).toBe(0)
    expect(fromSub[2]!.actual).toBe(0.3)

    const empty = buildNbcWeeks([], [], '2026-10-25', 0.4)
    expect(empty).toHaveLength(1)
    expect(empty[0]).toMatchObject({ reportNo: 'WK-01', weekStart: '2026-10-25', actual: 0.4 })
  })
})

describe('resolveSelectedWeek', () => {
  const weeks = buildNbcWeeks([summary('2026-10-11', 0.2, 0.1)], [], '2026-10-25', 0.5)

  test('returns the requested week when valid and falls back to current week on missing/invalid params', () => {
    expect(resolveSelectedWeek('2026-10-11', weeks, '2026-10-25').reportNo).toBe('WK-01')
    expect(resolveSelectedWeek('2026-10-18', weeks, '2026-10-25').reportNo).toBe('WK-02')
    expect(resolveSelectedWeek(null, weeks, '2026-10-25').reportNo).toBe('WK-03')
    expect(resolveSelectedWeek('not-a-date', weeks, '2026-10-25').reportNo).toBe('WK-03')
    expect(resolveSelectedWeek('2026-10-13', weeks, '2026-10-25').reportNo).toBe('WK-03') // Tuesday
    expect(resolveSelectedWeek('2026-01-04', weeks, '2026-10-25').reportNo).toBe('WK-03') // before earliest
    expect(resolveSelectedWeek('2026-12-27', weeks, '2026-10-25').reportNo).toBe('WK-03') // after open week
  })
})

describe('reconstructAsOfWeek', () => {
  test('reverses later weeks (including compacted older submissions) and computes start-of-week baseline', () => {
    const acts: NbcActivity[] = fixtureActivities()
    // Live values after WK-03: A = 0.50, B = 0.60
    const sitha = acts[1]! // nbc:1.6.1.1
    const tola = acts[2]!  // nbc:1.6.1.2
    sitha.progress = 0.6
    tola.progress = 0.5

    const submissions: NbcSubmission[] = [
      // WK-01 compacted: only tola changed (0.1 -> 0.2); sitha unchanged (omitted).
      confirmed('2026-10-11', [{ activityId: tola.id, previous: 0.1, progress: 0.2, remark: '' }], { compacted: true }),
      // WK-02 compacted: both changed.
      confirmed('2026-10-18', [{ activityId: tola.id, previous: 0.2, progress: 0.4, remark: '' }], { compacted: true }),
      confirmed('2026-10-18', [{ activityId: sitha.id, previous: 0.5, progress: 0.6, remark: '' }], { handler: 'Sitha', compacted: true }),
      // WK-03 (current): only tola changed (0.4 -> 0.5).
      confirmed('2026-10-25', [{ activityId: tola.id, previous: 0.4, progress: 0.5, remark: '' }]),
      // Orphan activity ID must be safely ignored.
      confirmed('2026-10-25', [{ activityId: 'nbc:deleted-row', previous: 0.1, progress: 0.9, remark: '' }], { handler: 'Kheng' }),
    ]

    const wk3 = reconstructAsOfWeek(acts, submissions, '2026-10-25')
    expect(wk3.endDiffers).toBe(false)
    expect(wk3.activitiesAsOf).toBe(acts)
    expect(wk3.endValues.get(tola.id)).toBe(0.5)
    expect(wk3.startValues.get(tola.id)).toBe(0.4)
    expect(wk3.startValues.get(sitha.id)).toBe(0.6)
    expect(wk3.startValues.has('nbc:deleted-row')).toBe(false)

    const wk2 = reconstructAsOfWeek(acts, submissions, '2026-10-18')
    expect(wk2.endDiffers).toBe(true)
    expect(wk2.activitiesAsOf.find((a) => a.id === tola.id)!.progress).toBe(0.4)
    expect(wk2.activitiesAsOf.find((a) => a.id === sitha.id)!.progress).toBe(0.6)
    expect(wk2.startValues.get(tola.id)).toBe(0.2)
    expect(wk2.startValues.get(sitha.id)).toBe(0.5)

    const wk1 = reconstructAsOfWeek(acts, submissions, '2026-10-11')
    expect(wk1.endValues.get(tola.id)).toBe(0.2)
    expect(wk1.endValues.get(sitha.id)).toBe(0.5)
    expect(wk1.startValues.get(tola.id)).toBe(0.1)
    expect(wk1.startValues.get(sitha.id)).toBe(0.5)
  })

  test('reverses multiple submissions for the same activity in descending confirmedAt order and honours reopened drafts', () => {
    const acts = fixtureActivities()
    const tola = acts[2]!
    tola.progress = 0.8

    const submissions: NbcSubmission[] = [
      confirmed('2026-10-25', [{ activityId: tola.id, previous: 0.2, progress: 0.5, remark: '' }], {
        id: 'early',
        confirmedAt: '2026-10-25T08:00:00Z',
      }),
      {
        id: 'reopened-later',
        projectId: fixtureProject.id,
        weekStart: '2026-10-25',
        handler: 'Tola',
        status: 'draft',
        confirmedAt: '2026-10-25T12:00:00Z',
        confirmedBy: 'guest',
        late: false,
        note: '',
        entries: [{ activityId: tola.id, previous: 0.5, progress: 0.9, remark: '' }],
        appliedEntries: [{ activityId: tola.id, previous: 0.5, progress: 0.8, remark: '' }],
        updatedAt: '2026-10-25T12:00:00Z',
      },
    ]

    const res = reconstructAsOfWeek(acts, submissions, '2026-10-18')
    expect(res.endValues.get(tola.id)).toBe(0.2)
  })
})

describe('NbcProject week dial integration', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-10-27T07:05:00Z'))
    const acts = fixtureActivities()
    acts[2]!.progress = 0.5
    useWorkspace.setState({
      ...structuredClone(emptyContent),
      scope: 'guest',
      projects: [{ ...fixtureProject, materials: 'bp03' }],
      nbc_activities: acts,
      nbc_summaries: [
        summary('2026-10-11', 0.3, 0.2),
        summary('2026-10-18', 0.4, 0.3),
        summary('2026-10-25', 0.625, 0.4),
      ],
      nbc_submissions: [
        confirmed('2026-10-11', [{ activityId: 'nbc:1.6.1.2', previous: 0.1, progress: 0.2, remark: '' }], { compacted: true }),
        confirmed('2026-10-18', [{ activityId: 'nbc:1.6.1.2', previous: 0.2, progress: 0.3, remark: '' }], { compacted: true }),
        confirmed('2026-10-25', [{ activityId: 'nbc:1.6.1.2', previous: 0.3, progress: 0.5, remark: '' }]),
      ],
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function Harness() {
    const { view = 'overview' } = useParams()
    const project = useWorkspace((s) => s.projects[0]!)
    return <NbcProject project={project} view={view} />
  }

  test('renders Week Dial without Start/Delete, keeps ?week= across progress tabs, omits it on Material List, and confirms switches on Update Progress', async () => {
    render(
      <MemoryRouter initialEntries={['/projects-progress/nbc-bp03/overview?week=2026-10-18']}>
        <Routes>
          <Route path="/projects-progress/:id/:view" element={<Harness />} />
        </Routes>
      </MemoryRouter>,
    )

    const capsule = await screen.findByRole('combobox', { name: 'Select reporting week' })
    expect(capsule).toHaveTextContent('WK-02')
    expect(screen.getByRole('link', { name: 'Project Progress' })).toHaveAttribute('href', '/projects-progress/nbc-bp03/activities?week=2026-10-18')
    expect(screen.getByRole('link', { name: 'Update Progress' })).toHaveAttribute('href', '/projects-progress/nbc-bp03/update?week=2026-10-18')
    expect(screen.getByRole('link', { name: 'Material List' })).toHaveAttribute('href', '/projects-progress/nbc-bp03/materials')

    // Open dial: no Start next bead, no Delete button.
    fireEvent.click(capsule)
    const listbox = await screen.findByRole('listbox', { name: 'Reporting weeks' })
    expect(screen.queryByRole('option', { name: /^Start WK-/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Delete WK-/ })).toBeNull()
    fireEvent.keyDown(listbox, { key: 'Escape' })
    await waitFor(() => expect(capsule).toHaveAttribute('aria-expanded', 'false'))

    // Navigate to Update Progress via tab link and switch weeks -> opens SwitchWeekDialog.
    fireEvent.click(screen.getByRole('link', { name: 'Update Progress' }))
    const updateCapsule = await screen.findByRole('combobox', { name: 'Select reporting week' })
    fireEvent.click(updateCapsule)
    fireEvent.click(await screen.findByRole('option', { name: /WK-01/ }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Switch to WK-01 · 11 Oct – 17 Oct?')).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Switch to WK-01' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(await screen.findByRole('note')).toHaveTextContent(/Only the current and previous reporting weeks can be edited/)

    // Material List hides the Week Dial.
    fireEvent.click(screen.getByRole('link', { name: 'Material List' }))
    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'Select reporting week' })).not.toBeInTheDocument())
  })

  test('invalid ?week= falls back to the open week', async () => {
    render(
      <MemoryRouter initialEntries={['/projects-progress/nbc-bp03/overview?week=2099-01-01']}>
        <Routes>
          <Route path="/projects-progress/:id/:view" element={<Harness />} />
        </Routes>
      </MemoryRouter>,
    )

    const capsule = await screen.findByRole('combobox', { name: 'Select reporting week' })
    expect(capsule).toHaveTextContent('WK-03')
  })
})
