import { createElement } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { useWorkspaceUI } from '@/shell/workspace'
import { SiteManpower } from './SiteManpower'
import {
  applyTelegramManpower,
  parseManpowerMessage,
  parseManpowerMessages,
  type DailyManpowerReport,
  type ManpowerCategoryKey,
  type TelegramMessage,
} from './telegramManpower'
import { fetchTelegramManpower } from './telegramApi'
import type { ManpowerRow, SiteWeek, SiteWeekPatch } from './types'

vi.mock('./telegramApi', () => ({ fetchTelegramManpower: vi.fn() }))

const SAMPLE_17 = `ការដ្ឋានចំការមន
2026/12/17
មេការ: 1
សុវត្ថិភាព:0
ជាងការ៉ូនិងរៀបឥដ្ឋ:0
ជាងដែក:4
ជាងឈើ:2
ជាងទឹកនិងភ្លើង:12
ជាងថ្នាំ:0
អនាម័យ:1
ក្រុមម៉ៅក្រៅ:10
សរុប:30នាក់
ការងារជញ្ជូនអីវ៉ាន់តាមជាន់
ការងារចាក់ឡាំងតូក្រវ៉ាត់តលលើទ្វារតាមជាន់`

const SAMPLE_18 = `ការដ្ឋានចំការមន
2026/12/18
មេការ: 2
សុវត្ថិភាព:0
ការ៉ូ/ឥដ្ឋ:0
ដែក:3
ឈើ:2
ទឹកនិងភ្លើង:11
ថ្នាំ:0
អនាម័យ:1
ក្រុមម៉ៅក្រៅ:10
សរុប:29នាក់`

const COUNTS_17: Record<ManpowerCategoryKey, number> = {
  foreman: 1,
  safety: 0,
  tiler: 0,
  steel: 4,
  carpenter: 2,
  mep: 12,
  painter: 0,
  cleaner: 1,
  subcon: 10,
}

const COUNTS_18: Record<ManpowerCategoryKey, number> = {
  foreman: 2,
  safety: 0,
  tiler: 0,
  steel: 3,
  carpenter: 2,
  mep: 11,
  painter: 0,
  cleaner: 1,
  subcon: 10,
}

const KHMER = '០១២៣៤៥៦៧៨៩'
const kd = (value: number | string) => String(value).replace(/\d/g, (d) => KHMER[Number(d)]!)

function emptyDays(): ManpowerRow['days'] {
  return [0, 0, 0, 0, 0, 0, 0]
}

function seededRows(): ManpowerRow[] {
  const seeded: [string, string, string][] = [
    ['mp-1', 'SB Staff', 'SB Staff'],
    ['mp-2', 'Site Supervisor', 'Direct'],
    ['mp-3', 'General workers', 'Direct'],
    ['mp-4', 'Carpenter', 'Direct'],
    ['mp-5', 'Mason / Plasterer', 'Direct'],
    ['mp-6', 'Painter', 'Direct'],
    ['mp-7', 'Electrician', 'MEP'],
    ['mp-8', 'Plumber', 'MEP'],
    ['mp-9', 'HVAC technician', 'MEP'],
    ['mp-10', 'Cleaner', 'Direct'],
    ['mp-11', 'Sub-Con', 'Sub-con'],
  ]
  return seeded.map(([id, trade, type]) => ({ id, trade, type, days: emptyDays(), remark: '' }))
}

describe('parseManpowerMessage', () => {
  test('parses the 17 Dec real sample exactly (total 30)', () => {
    const report = parseManpowerMessage(SAMPLE_17)
    expect(report).not.toBeNull()
    expect(report!.date).toBe('2026-12-17')
    expect(report!.counts).toEqual(COUNTS_17)
    expect(report!.total).toBe(30)
    expect(report!.totalMatches).toBe(true)
    expect(report!.warnings).toEqual([])
  })

  test('parses the 18 Dec sample with abbreviated labels (total 29)', () => {
    const report = parseManpowerMessage(SAMPLE_18)
    expect(report).not.toBeNull()
    expect(report!.date).toBe('2026-12-18')
    expect(report!.counts).toEqual(COUNTS_18)
    expect(report!.total).toBe(29)
    expect(report!.totalMatches).toBe(true)
    expect(report!.warnings).toEqual([])
  })

  test('tolerates Khmer digits, full-width colons, missing colon spacing, zero-width chars and នាក់', () => {
    const messy = [
      'ការដ្ឋានចំការមន',
      kd('2026/12/17'),
      `មេការ : ${kd(1)}`,
      `សុវត្ថិភាព：${kd(0)}`,
      `ជាងការ៉ូនិងរៀបឥដ្ឋ :${kd(0)}`,
      `ជាងដែក:${kd(4)}`,
      `ជាង\u200Bឈើ:${kd(2)}`,
      `ជាងទឹកនិងភ្លើង  :  ${kd(12)}`,
      `ជាងថ្នាំ:${kd(0)}`,
      `អនាម័យ:${kd(1)}`,
      `ក្រុមម៉ៅក្រៅ:${kd(10)}`,
      `សរុប : ${kd(30)} នាក់`,
    ].join('\n')
    const report = parseManpowerMessage(messy)
    expect(report).not.toBeNull()
    expect(report!.date).toBe('2026-12-17')
    expect(report!.counts).toEqual(COUNTS_17)
    expect(report!.total).toBe(30)
    expect(report!.totalMatches).toBe(true)
  })

  test('accepts DD/MM/YYYY when unambiguous (day > 12) and rejects ambiguous dates', () => {
    const dmy = parseManpowerMessage(SAMPLE_17.replace('2026/12/17', '17/12/2026'))
    expect(dmy?.date).toBe('2026-12-17')

    expect(parseManpowerMessage(SAMPLE_17.replace('2026/12/17', '05/12/2026'))).toBeNull()
  })

  test('falls back to message date with a warning when the text has no date line', () => {
    const noDate = SAMPLE_17.split('\n')
      .filter((line) => line.trim() !== '2026/12/17')
      .join('\n')
    expect(parseManpowerMessage(noDate)).toBeNull()
    const reports = parseManpowerMessages([
      { id: 5, date: '2026-12-17T07:15:00+07:00', sender: 'Chin Sros', text: noDate },
    ])
    expect(reports).toHaveLength(1)
    expect(reports[0]!.date).toBe('2026-12-17')
    expect(reports[0]!.counts).toEqual(COUNTS_17)
    expect(reports[0]!.warnings).toContain('date taken from message time')
    expect(reports[0]!.messageId).toBe(5)
  })

  test('position fallback assigns garbled labels when there are exactly 9 category lines', () => {
    const garbled = [
      'ការដ្ឋានចំការមន',
      '2026/12/17',
      'អីអី: 1',
      'អីអី: 0',
      'អីអី: 0',
      'អីអី: 4',
      'អីអី: 2',
      'អីអី: 12',
      'អីអី: 0',
      'អីអី: 1',
      'អីអី: 10',
      'សរុប: 30នាក់',
    ].join('\n')
    const report = parseManpowerMessage(garbled)
    expect(report).not.toBeNull()
    expect(report!.counts).toEqual(COUNTS_17)
    expect(report!.totalMatches).toBe(true)
    expect(report!.warnings).toEqual([])
  })

  test('warns on total mismatch', () => {
    const report = parseManpowerMessage(SAMPLE_17.replace('សរុប:30នាក់', 'សរុប:31នាក់'))
    expect(report).not.toBeNull()
    expect(report!.total).toBe(31)
    expect(report!.totalMatches).toBe(false)
    expect(report!.warnings.some((w) => /does not match/i.test(w))).toBe(true)
  })

  test('warns when fewer than 9 categories are found and returns null for non-reports/short lines', () => {
    const partial = ['2026/12/17', 'មេការ: 1', 'សុវត្ថិភាព:0', 'ជាងដែក:4', 'ជាងឈើ:2', 'សរុប:7នាក់'].join('\n')
    const report = parseManpowerMessage(partial)
    expect(report).not.toBeNull()
    expect(report!.totalMatches).toBe(true)
    expect(report!.warnings.some((w) => /Only 4 of 9 categories/i.test(w))).toBe(true)

    expect(parseManpowerMessage('Hello team, see you tomorrow')).toBeNull()
    expect(parseManpowerMessage(['2026/12/17', 'មេការ: 1', 'សុវត្ថិភាព:0', 'សរុប:1នាក់'].join('\n'))).toBeNull()
  })

  test('parseManpowerMessages keeps the latest (highest id) edit per date and sorts by date', () => {
    const messages: TelegramMessage[] = [
      { id: 8, date: '2026-12-18T07:00:00+07:00', sender: 'Chin Sros', text: SAMPLE_18 },
      { id: 12, date: '2026-12-17T08:00:00+07:00', sender: 'Chin Sros', text: SAMPLE_17 },
      { id: 9, date: '2026-12-17T07:15:00+07:00', sender: 'Chin Sros', text: SAMPLE_17.replace('មេការ: 1', 'មេការ: 9') },
    ]
    const reports = parseManpowerMessages(messages)
    expect(reports.map((r) => r.date)).toEqual(['2026-12-17', '2026-12-18'])
    expect(reports.map((r) => r.messageId)).toEqual([12, 8])
    expect(reports[0]!.counts.foreman).toBe(1)
    expect(reports[0]!.totalMatches).toBe(true)
  })
})

describe('applyTelegramManpower', () => {
  test('maps categories to seeded rows, creates missing trades and applies day indexes 4 and 5', () => {
    const reports = [parseManpowerMessage(SAMPLE_17)!, parseManpowerMessage(SAMPLE_18)!]
    const input = seededRows()
    const before = JSON.parse(JSON.stringify(input))

    const result = applyTelegramManpower(input, reports, '2026-12-13')

    expect(input).toEqual(before)
    expect(result.applied).toEqual([
      { date: '2026-12-17', dayIndex: 4, total: 30, totalMatches: true },
      { date: '2026-12-18', dayIndex: 5, total: 29, totalMatches: true },
    ])
    expect(result.skipped).toEqual([])
    expect(result.createdTrades).toEqual(['Safety Officer', 'Steel fixer', 'Plumber / Electrician'])
    expect(result.rows).toHaveLength(14)
    expect(new Set(result.rows.map((r) => r.id)).size).toBe(result.rows.length)

    const byTrade = new Map(result.rows.map((r) => [r.trade, r]))
    expect(byTrade.get('Site Supervisor')!.days).toEqual([null, null, null, null, 1, 2, null])
    expect(byTrade.get('Mason / Plasterer')!.days).toEqual([null, null, null, null, 0, 0, null])
    expect(byTrade.get('Carpenter')!.days).toEqual([null, null, null, null, 2, 2, null])
    expect(byTrade.get('Painter')!.days).toEqual([null, null, null, null, 0, 0, null])
    expect(byTrade.get('Cleaner')!.days).toEqual([null, null, null, null, 1, 1, null])
    expect(byTrade.get('Sub-Con')!.days).toEqual([null, null, null, null, 10, 10, null])

    const safety = byTrade.get('Safety Officer')!
    expect(safety.type).toBe('Direct')
    expect(safety.days).toEqual([null, null, null, null, 0, 0, null])
    const steel = byTrade.get('Steel fixer')!
    expect(steel.type).toBe('Direct')
    expect(steel.days).toEqual([null, null, null, null, 4, 3, null])
    const mep = byTrade.get('Plumber / Electrician')!
    expect(mep.type).toBe('MEP')
    expect(mep.days).toEqual([null, null, null, null, 12, 11, null])

    // The separate seeded Electrician / Plumber rows are not touched by the combined MEP count.
    expect(byTrade.get('Electrician')!.days).toEqual([null, null, null, null, 0, 0, null])
    expect(byTrade.get('Plumber')!.days).toEqual([null, null, null, null, 0, 0, null])
    // Unmapped rows on reported days keep their existing value; unreported days become N/A.
    expect(byTrade.get('SB Staff')!.days).toEqual([null, null, null, null, 0, 0, null])
    expect(result.naDays).toEqual([0, 1, 2, 3, 6])
  })

  test('matches existing rows case-insensitively by trade alias', () => {
    const aliasRows: ManpowerRow[] = [
      { id: 'a', trade: 'Mason', type: 'Direct', days: emptyDays(), remark: 'keep' },
      { id: 'b', trade: 'Subcontractor', type: 'Sub-con', days: emptyDays(), remark: '' },
      { id: 'c', trade: 'Safety', type: 'Direct', days: emptyDays(), remark: '' },
      { id: 'd', trade: 'steel', type: 'Direct', days: emptyDays(), remark: '' },
    ]
    const report = parseManpowerMessage(
      ['2026/12/17', 'ការ៉ូ:5', 'ដែក:2', 'សុវត្ថិភាព:1', 'ក្រុមម៉ៅក្រៅ:7', 'សរុប:15នាក់'].join('\n'),
    )!
    const result = applyTelegramManpower(aliasRows, [report], '2026-12-13')
    expect(result.createdTrades).toEqual([])
    expect(result.rows).toHaveLength(4)
    const byId = new Map(result.rows.map((r) => [r.id, r]))
    expect(byId.get('a')!.days[4]).toBe(5)
    expect(byId.get('a')!.remark).toBe('keep')
    expect(byId.get('b')!.days[4]).toBe(7)
    expect(byId.get('c')!.days[4]).toBe(1)
    expect(byId.get('d')!.days[4]).toBe(2)
  })

  test('skips report dates outside the reporting week without creating rows', () => {
    const report = parseManpowerMessage(SAMPLE_17.replace('2026/12/17', '2026/12/20'))!
    const result = applyTelegramManpower(seededRows(), [report], '2026-12-13')
    expect(result.applied).toEqual([])
    expect(result.skipped).toEqual([{ date: '2026-12-20', reason: 'outside week' }])
    expect(result.createdTrades).toEqual([])
    expect(result.rows).toHaveLength(11)
    expect(result.rows.find((r) => r.trade === 'Site Supervisor')!.days).toEqual([null, null, null, null, null, null, null])
    expect(result.naDays).toEqual([0, 1, 2, 3, 4, 5, 6])
  })

  test('marks unreported zero/null days N/A, keeps non-zero manual cells, and leaves reported-day unmapped rows untouched', () => {
    const input = seededRows()
    const supervisor = input.find((r) => r.trade === 'Site Supervisor')!
    supervisor.days = [0, 4, null, 0, 0, 0, 0]
    const sbStaff = input.find((r) => r.trade === 'SB Staff')!
    sbStaff.days = [0, 0, 0, 0, 3, 0, 0]
    const before = JSON.parse(JSON.stringify(input))

    const reports = [parseManpowerMessage(SAMPLE_17)!, parseManpowerMessage(SAMPLE_18)!]
    const result = applyTelegramManpower(input, reports, '2026-12-13')

    expect(input).toEqual(before)
    const byTrade = new Map(result.rows.map((r) => [r.trade, r]))
    expect(byTrade.get('Site Supervisor')!.days).toEqual([null, 4, null, null, 1, 2, null])
    // SB Staff is unmapped: reported day 4 keeps the manual 3, reported day 5 keeps 0, unreported days become N/A.
    expect(byTrade.get('SB Staff')!.days).toEqual([null, null, null, null, 3, 0, null])
    expect(result.naDays).toEqual([0, 1, 2, 3, 6])
  })

  test('a second import for a later day fills that day, replacing N/A with the report count', () => {
    const report17 = parseManpowerMessage(SAMPLE_17)!
    const report18 = parseManpowerMessage(SAMPLE_18)!
    const first = applyTelegramManpower(seededRows(), [report17], '2026-12-13')
    const beforeSecond = JSON.parse(JSON.stringify(first.rows))

    const byTradeFirst = new Map(first.rows.map((r) => [r.trade, r]))
    expect(byTradeFirst.get('Site Supervisor')!.days[5]).toBeNull()
    expect(byTradeFirst.get('Steel fixer')!.days[4]).toBe(4)

    const second = applyTelegramManpower(first.rows, [report18], '2026-12-13')
    expect(first.rows).toEqual(beforeSecond)
    const byTradeSecond = new Map(second.rows.map((r) => [r.trade, r]))
    expect(byTradeSecond.get('Site Supervisor')!.days[5]).toBe(2)
    expect(byTradeSecond.get('Steel fixer')!.days[5]).toBe(3)
    expect(byTradeSecond.get('Steel fixer')!.days[4]).toBe(4)
    expect(byTradeSecond.get('Plumber / Electrician')!.days[5]).toBe(11)
    expect(byTradeSecond.get('Safety Officer')!.days[5]).toBe(0)
    expect(second.naDays).not.toContain(5)
  })
})

describe('SiteManpower Telegram import', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.clearAllMocks()
    useWorkspaceUI.setState({ toast: null })
  })

  test('clicks Telegram, fills the week through onSaveWeek and offers Undo', async () => {
    const messages: TelegramMessage[] = [
      { id: 1, date: '2026-12-17T07:15:00+07:00', sender: 'Chin Sros', text: SAMPLE_17 },
      { id: 2, date: '2026-12-18T07:15:00+07:00', sender: 'Chin Sros', text: SAMPLE_18 },
    ]
    vi.mocked(fetchTelegramManpower).mockResolvedValue({ chat: 'Chamkarmon Site', messages })

    const manpower = seededRows()
    const week: SiteWeek = {
      projectId: 'chamkarmon',
      weekStart: '2026-12-13',
      weekNo: 3,
      reportNo: 'WK-03',
      progress: {},
      manpower,
      keyWorks: [],
      nextWeekPlan: [],
      plannedPct: null,
      actualPct: null,
      designPct: null,
      handoverPct: null,
      updatedAt: '2026-12-13T00:00:00.000Z',
      updatedBy: null,
    }
    const onSaveWeek = vi.fn(async (_weekStart: string, _patch: SiteWeekPatch) => {})

    render(createElement(SiteManpower, { weeks: [week], week, onSaveWeek }))
    fireEvent.click(screen.getByRole('button', { name: /Telegram/i }))

    await waitFor(() => expect(onSaveWeek).toHaveBeenCalledTimes(1))
    expect(fetchTelegramManpower).toHaveBeenCalledWith('2026-12-13', '2026-12-19')
    const [savedWeekStart, patch] = onSaveWeek.mock.calls[0] as [string, SiteWeekPatch]
    expect(savedWeekStart).toBe('2026-12-13')
    const savedRows = patch.manpower!
    expect(savedRows.find((r) => r.trade === 'Site Supervisor')!.days).toEqual([null, null, null, null, 1, 2, null])
    expect(savedRows.find((r) => r.trade === 'Steel fixer')!.days).toEqual([null, null, null, null, 4, 3, null])
    expect(savedRows.find((r) => r.trade === 'Plumber / Electrician')!.days).toEqual([null, null, null, null, 12, 11, null])

    const toast = useWorkspaceUI.getState().toast
    expect(toast?.message).toBe('Telegram: filled Thu 17 Dec (30), Fri 18 Dec (29)')
    expect(typeof toast?.undo).toBe('function')

    toast?.undo?.()
    await waitFor(() => expect(onSaveWeek).toHaveBeenCalledTimes(2))
    const restored = onSaveWeek.mock.calls[1]![1].manpower!
    expect(restored).toHaveLength(11)
    expect(restored.some((r) => r.trade === 'Plumber / Electrician')).toBe(false)
    expect(restored.find((r) => r.trade === 'Site Supervisor')!.days).toEqual([0, 0, 0, 0, 0, 0, 0])
  })

  test('mentions total mismatch in the toast', async () => {
    const report: DailyManpowerReport = parseManpowerMessage(SAMPLE_17.replace('សរុប:30នាក់', 'សរុប:31នាក់'))!
    vi.mocked(fetchTelegramManpower).mockResolvedValue({
      chat: 'Chamkarmon Site',
      messages: [{ id: 1, date: '2026-12-17T07:15:00+07:00', sender: 'Chin Sros', text: SAMPLE_17.replace('សរុប:30នាក់', 'សរុប:31នាក់') }],
    })
    expect(report.totalMatches).toBe(false)
    const week: SiteWeek = {
      projectId: 'chamkarmon',
      weekStart: '2026-12-13',
      weekNo: 3,
      reportNo: 'WK-03',
      progress: {},
      manpower: seededRows(),
      keyWorks: [],
      nextWeekPlan: [],
      plannedPct: null,
      actualPct: null,
      designPct: null,
      handoverPct: null,
      updatedAt: '2026-12-13T00:00:00.000Z',
      updatedBy: null,
    }
    const onSaveWeek = vi.fn(async (_weekStart: string, _patch: SiteWeekPatch) => {})
    render(createElement(SiteManpower, { weeks: [week], week, onSaveWeek }))
    fireEvent.click(screen.getByRole('button', { name: /Telegram/i }))
    await waitFor(() => expect(onSaveWeek).toHaveBeenCalledTimes(1))
    expect(useWorkspaceUI.getState().toast?.message).toBe(
      'Telegram: filled Thu 17 Dec (31) · total mismatch on 17 Dec',
    )
  })
})
