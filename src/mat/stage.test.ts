import { expect, test } from 'vitest'
import {
  batchStagePatch, batchesPatch, clearPctOverridesOnStatusChange, isSheetOverride, nextOf, nextSectionNo, onsitePatch,
  pctEditValue, procurementOf, procurementPatch, qtyOf, sampleSkipPatch, sampleSkipped, sectionTree,
  sheetPercentages, sheetValues, snapshot, stageOf, stagePatch, stagePercentages, stonesOf, submissionOf,
  submissionPatch, withNewBatch,
} from './stage'
import { computeSheetAverages, effective } from './formulas'
import type { MatItem } from './types'

const applyPatch = (base: MatItem, patch: Record<string, unknown>): MatItem => {
  const edits: Record<string, unknown> = { ...base.edits }
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === undefined) delete edits[k]
    else edits[k] = v
  }
  return { ...base, edits: edits as MatItem['edits'] }
}

const item = (cols: MatItem['data']['cols'], qty: [number, number, number] = [10, 0, 0], edits: MatItem['edits'] = {}): MatItem => ({
  id: 'i', package: 'bp03', sheet: 'id', pos: 2, kind: 'item', updatedAt: '2026-11-20T00:00:00Z', edits,
  data: { cols, cells: { total: { v: qty[0] }, po: { v: qty[1] }, onsite: { v: qty[2] }, shd: { v: 0 } } },
})

test('the stage follows the furthest step the workbook shows', () => {
  expect(stageOf(item({ msStatus: 'Not Yet Submit' }))).toBe('notsub')
  expect(stageOf(item({ msActual: '2026-10-01' }))).toBe('review')
  expect(stageOf(item({ msActual: '2026-10-01', msStatus: 'Revise & Resubmit' }))).toBe('revise')
  expect(stageOf(item({ msStatus: 'Approved with comments' }))).toBe('approved')
  expect(stageOf(item({ msStatus: 'Approved' }, [10, 10, 0]))).toBe('ordered')
  expect(stageOf(item({}, [10, 10, 4]))).toBe('partial')
  expect(stageOf(item({}, [10, 10, 10]))).toBe('onsite')
})

test('the next step is due from its plan column, with approval using its own approval plan date (D-156)', () => {
  expect(nextOf(item({ msPlan: '2026-11-20' }), '2026-11-25')).toMatchObject({ label: 'Submit material', date: '2026-11-20', diff: -5, expected: false })
  expect(nextOf(item({ msApprovedPlan: '2026-12-04' }), '2026-11-25')).toMatchObject({ label: 'Submit material', date: '2026-12-04', diff: 9, expected: false })
  expect(nextOf(item({ msActual: '2026-11-20' }), '2026-11-25')).toMatchObject({ label: 'Get approval', date: null, diff: null, expected: false })
  expect(nextOf(item({ msActual: '2026-11-20', msApprovedPlan: '2026-12-04' }), '2026-11-25')).toMatchObject({ label: 'Get approval', date: '2026-12-04', diff: 9, expected: false })
  expect(nextOf(item({}, [10, 10, 10]), '2026-11-25')).toMatchObject({ label: 'Complete', done: true, diff: null })
  const stones = stonesOf(item({ msActual: '2026-11-20', msApprovedPlan: '2026-12-04' }), '2026-11-25')
  expect(stones.find((s) => s.key === 'submitted')?.planAt).toBeNull()
  expect(stones.find((s) => s.key === 'approved')?.planAt).toEqual({ col: 'msApprovedPlan' })
})

test('moving to a stage keeps earlier dates, stamps missing ones and clears later steps', () => {
  const it = item({ msActual: '2026-10-01', msStatus: 'Under Review', poActual: 'TBC' }, [10, 0, 0])
  expect(stagePatch(it, 'ordered', '2026-11-25')).toMatchObject({ msActual: null, msApproved: '2026-11-25', msStatus: 'Approved', poActual: '2026-11-25', po: 10 })
  expect(stagePatch(item({ msActual: '2026-10-01', msApproved: '2026-10-09', poActual: '2026-10-20' }, [10, 10, 4]), 'review', '2026-11-25'))
    .toMatchObject({ msApproved: '', poActual: '', po: 0, onsite: 0 })
})

test('moving a stage never overwrites workbook text or blank cells', () => {
  const it: MatItem = { ...item({ msStatus: 'Not Yet Submit', poActual: 'n/a' }), data: { cols: { msStatus: 'Not Yet Submit', poActual: 'n/a' }, cells: { total: { v: 'As per BOQ' }, po: { v: 'TBC' }, onsite: { v: null } } } }
  const patch = stagePatch(it, 'review', '2026-11-25')
  expect(patch).toEqual({ msActual: '2026-11-25', msStatus: 'Under Review' })
})

test('On site keeps over-deliveries and works without a numeric total', () => {
  expect(stagePatch(item({}, [40, 40, 60]), 'onsite', '2026-11-25')).not.toHaveProperty('onsite')
  const noTotal = item({}, [0, 0, 5])
  const patch = stagePatch(noTotal, 'onsite', '2026-11-25')
  expect(patch).not.toHaveProperty('onsite')
  expect(stageOf({ ...noTotal, edits: { ...(patch as MatItem['edits']) } })).toBe('onsite')
  expect(onsitePatch(item({ poActual: '2026-11-01' }, [40, 40, 60]), 65, '2026-11-25')).toMatchObject({ onsite: 65 })
})

test('a delivery that reaches the total stamps arrival; undo restores the previous edits exactly', () => {
  const it = item({ poActual: '2026-11-01' }, [10, 10, 4], { onsite: 6 })
  const patch = onsitePatch(it, 10, '2026-11-25')
  expect(patch).toMatchObject({ onsite: 10, arrActual: '2026-11-25' })
  expect(snapshot(it, patch)).toEqual({ onsite: 6, arrActual: null })
})

test('each material sits under the same nested sections as on the Sheet', () => {
  const sec = (id: string, pos: number, level: number, end?: number, cols: MatItem['data']['cols'] = { no: id, description: `S ${id}` }): MatItem =>
    ({ id, package: 'bp03', sheet: 'id', pos, kind: 'section', edits: {}, updatedAt: '', data: { cols, cells: {}, level, end } })
  const at = (id: string, pos: number): MatItem => ({ ...item({}), id, pos })
  const rows = [
    sec('1', 1, 0, 6, { no: '1', code: 'Wall Finishing' }), sec('1.1', 2, 1, 6, { no: '1.1', pic: 'L23 Club Lounge' }), sec('1.1.1', 3, 2, 4), at('a', 4),
    sec('1.1.2', 5, 2, 6), at('b', 6), at('c', 7), sec('2', 8, 0), at('d', 9),
  ]
  const { sections, pathOf } = sectionTree(rows)
  const ids = (id: string) => pathOf.get(id)?.map((s) => s.id)
  expect(ids('a')).toEqual(['1', '1.1', '1.1.1'])
  expect(ids('b')).toEqual(['1', '1.1', '1.1.2'])
  expect(ids('c')).toBeUndefined() // past every enclosing section's end
  expect(ids('d')).toEqual(['2'])
  expect(sections.map((s) => [s.label, s.depth, s.parent])).toEqual([
    ['1 Wall Finishing', 0, null], ['1.1 L23 Club Lounge', 1, '1'], ['1.1.1 S 1.1.1', 2, '1.1'], ['1.1.2 S 1.1.2', 2, '1.1'], ['2 S 2', 0, null],
  ])
})

test('activity entries read as plain sentences and hide internal percentage noise (D-100)', async () => {
  const { describeLog } = await import('./MatItems')
  const { logDiffs } = await import('./activity')
  const log = (kind: 'fields' | 'remark', detail: Record<string, unknown>, before: Record<string, unknown> | null = null) => ({ id: 1, itemId: 'i', at: '', by: null, kind, detail, before })
  expect(describeLog(log('remark', { team: 'pm', body: 'ETA 2 Dec' }))).toBe('wrote a PM note')
  expect(describeLog(log('remark', { team: 'pm', body: 'Updated' }, { team: 'pm', body: 'Old' }))).toBe('updated the PM note')
  expect(describeLog(log('fields', { pic: 'Dara' }))).toBe('assigned to Dara')
  expect(describeLog(log('fields', { msStatus: 'Approved', msApproved: '2026-11-25' }))).toBe('moved submission to Approved')
  expect(describeLog(log('fields', { onsite: 40, arrActual: '2026-11-25' }))).toBe('set on-site quantity to 40')
  expect(describeLog(log('fields', { msPlan: '2026-12-01' }))).toBe('set submission plan date to 1 Dec 2026')
  expect(describeLog(log('fields', { msApprovedPlan: '2026-12-30' }))).toBe('set approval plan date to 30 Dec 2026')
  expect(describeLog(log('fields', { brand: null }))).toBe('cleared brand')
  expect(describeLog(log('fields', { mark: 'omit' }))).toBe('omitted this material')
  expect(describeLog(log('fields', { _created: true, description: 'Tile' }))).toBe('added this material')

  // Batch stage changes spell out the procurement move and date, hiding derived production/waiting/shipping percentages.
  const ordered = item({ poActual: '2026-10-01' }, [10, 10, 0])
  const entry = log('fields', { batches: [{ id: 'b1', start: 'done', made: 'done', ship: '2026-11-24' }], production: 1, waiting: 0 }, { batches: null, production: null, waiting: null })
  expect(describeLog(entry, ordered)).toBe('moved to Shipping')
  const diffs = logDiffs(entry, ordered)
  expect(diffs.map((d) => [d.label, d.from, d.to])).toEqual([
    ['Procurement', 'Ordered', 'Shipping'],
    ['Shipped date', 'Not set', '24 Nov 2026'],
  ])
})

test('explicit completion date overrides recorded dates on Submission and Procurement stages (D-100)', () => {
  const approved = item({ msActual: '2026-10-01', msApproved: '2026-10-10', msStatus: 'Approved', poActual: '2026-10-12' }, [10, 10, 0])
  expect(submissionPatch(approved, 'approved', '2026-11-18', true)).toMatchObject({ msApproved: '2026-11-18' })
  expect(procurementPatch(approved, 'ordered', '2026-11-19', true)).toMatchObject({ poActual: '2026-11-19' })
  expect(procurementPatch(approved, 'shipping', '2026-11-20', true).batches).toEqual([
    { id: 'b1', start: 'done', made: 'done', ship: '2026-11-20' },
  ])
})

test('a resubmission takes the date given; a first submission keeps the date already recorded', () => {
  const revise = item({ msActual: '2026-10-01', msStatus: 'Revise & Resubmit' })
  expect(stagePatch(revise, 'review', '2026-11-25')).toMatchObject({ msActual: '2026-11-25', msStatus: 'Under Review' })
  // Already submitted on 1 Oct and marked Under Review again: the recorded date stays (null = the workbook's own value).
  const submitted = item({ msActual: '2026-10-01', msStatus: 'Approved' })
  expect(stagePatch(submitted, 'review', '2026-11-25')).toMatchObject({ msActual: null })
})

test('a total the workbook holds as text is kept as text, not read as zero', () => {
  const it: MatItem = { ...item({ unit: 'set' }), data: { cols: { unit: 'set' }, cells: { total: { v: 'As per BOQ' }, onsite: { v: 0 } } } }
  expect(qtyOf(it)).toMatchObject({ total: 0, totalText: 'As per BOQ' })
  expect(qtyOf(item({}, [10, 0, 0])).totalText).toBeNull()
})

test('initials use the first and last word, skip suffixes and keep whole characters', async () => {
  const { initials } = await import('./MatItems')
  expect(initials('Christopher Alexander Montgomery III')).toBe('CM')
  expect(initials('Đặng Thị Ngọc Hân')).toBe('ĐH')
  expect(initials('Jo')).toBe('J')
  expect(initials('dara')).toBe('D')
  expect(initials('🦊 Fox')).toBe('🦊F')
  expect(initials('  ')).toBe('?')
})

test('submission and procurement are separate tracks, with Production, Waiting for shipment and Shipping between ordered and on site', () => {
  const ordered = item({ msStatus: 'Under Review', msActual: '2026-10-01' }, [10, 10, 0])
  const withFormulas: MatItem = { ...ordered, data: { ...ordered.data, cells: { ...ordered.data.cells, production: { v: 0 }, waiting: { f: 'waiting' }, shipping: { v: 0 }, arrived: { f: 'arrived' } } } }
  expect([submissionOf(withFormulas), procurementOf(withFormulas), stageOf(withFormulas)]).toEqual(['review', 'ordered', 'ordered'])

  // D-98: Production In Progress stays 0 until production has finished; the started batch is kept as a one-batch edit.
  const inProdPatch = procurementPatch(withFormulas, 'production', '2026-11-25')
  expect(inProdPatch).toMatchObject({ batches: [{ id: 'b1', start: '2026-11-25' }] })
  expect(inProdPatch).not.toHaveProperty('production')
  expect(inProdPatch).not.toHaveProperty('waiting')
  expect(inProdPatch).not.toHaveProperty('msStatus')
  const inProd: MatItem = { ...withFormulas, edits: { ...(inProdPatch as MatItem['edits']) } }
  expect(procurementOf(inProd)).toBe('production')

  // Production finished: 100%, and the workbook's waiting formula shows it as waiting for shipment.
  const waitPatch = procurementPatch(inProd, 'waiting', '2026-11-25')
  expect(waitPatch).toMatchObject({ production: 1 })
  expect(waitPatch).not.toHaveProperty('waiting')
  const waiting: MatItem = { ...withFormulas, edits: { ...inProd.edits, ...(waitPatch as MatItem['edits']) } }
  expect(procurementOf(waiting)).toBe('waiting')
  expect(effective(waiting)).toMatchObject({ production: 1, waiting: 1, shipping: 0 })

  // When a row has no formula for waiting (or a text total), moving to Waiting still sets waiting to 100%.
  const textTotal: MatItem = { ...ordered, data: { ...ordered.data, cells: { total: { v: 'As per BOQ' }, po: { v: 10 }, onsite: { v: 0 }, waiting: { f: 'waiting' } } } }
  const textWait = procurementPatch(textTotal, 'waiting', '2026-11-25')
  expect(textWait).toMatchObject({ production: 1, waiting: 1 })
  expect(procurementOf({ ...textTotal, edits: { ...(textWait as MatItem['edits']) } })).toBe('waiting')

  // On the way: Shipping On The Way stays 0 until it arrives, and waiting is held at 0.
  const shipPatch = procurementPatch(waiting, 'shipping', '2026-11-25')
  expect(shipPatch).toMatchObject({ waiting: 0 })
  expect(shipPatch).not.toHaveProperty('shipping')
  const shipping: MatItem = { ...withFormulas, edits: { ...waiting.edits, ...(shipPatch as MatItem['edits']) } }
  expect(procurementOf(shipping)).toBe('shipping')
  expect(effective(shipping)).toMatchObject({ production: 1, waiting: 0, shipping: 0 })
  expect(procurementOf(item({}, [10, 0, 0]))).toBe('none')

  // Moving the submission leaves the order alone; moving procurement leaves the submission alone.
  const sub = submissionPatch(ordered, 'approved', '2026-11-25')
  expect(sub).toMatchObject({ msStatus: 'Approved', msApproved: '2026-11-25' })
  expect(sub).not.toHaveProperty('po')
  // On site: both columns read 100%.
  const onsite = procurementPatch(shipping, 'onsite', '2026-11-25')
  expect(onsite).toMatchObject({ onsite: 10, arrActual: '2026-11-25' })
  // A null in a patch removes the override, as the store does.
  const arrived = Object.fromEntries(Object.entries({ ...shipping.edits, ...onsite }).filter(([, v]) => v !== null)) as MatItem['edits']
  expect(effective({ ...shipping, edits: arrived })).toMatchObject({ production: 1, waiting: 0, shipping: 1 })
})

test('materials can skip submission and sample stages and order directly', () => {
  const direct = item({ msStatus: 'Not Yet Submit' })
  const skip = submissionPatch(direct, 'notreq', '2026-11-25')
  expect(skip).toMatchObject({ msStatus: 'Not Required' })
  const skipped: MatItem = { ...direct, edits: { ...(skip as MatItem['edits']) } }
  expect(submissionOf(skipped)).toBe('notreq')
  expect(nextOf(skipped, '2026-11-25').label).toBe('Place order')

  // Ordering a material whose submission is not required keeps Not Required instead of marking it Approved.
  const orderPatch = stagePatch(skipped, 'ordered', '2026-11-25')
  expect(orderPatch).not.toHaveProperty('msApproved')
  expect(orderPatch).not.toHaveProperty('msStatus')

  // Workbook "N/A" on msActual counts as not required, and moving back to Not submitted clears it without writing a spurious status override.
  const naItem = item({ msActual: 'N/A' })
  expect(submissionOf(naItem)).toBe('notreq')
  const backPatch = submissionPatch(naItem, 'notsub', '2026-11-25')
  expect(backPatch).toMatchObject({ msActual: '', msStatus: null })
  expect(submissionOf({ ...naItem, edits: { ...(backPatch as MatItem['edits']) } })).toBe('notsub')

  // Sample skip marks ssApproved as N/A and clearing removes both ssApproved and ssActual N/A markers.
  expect(sampleSkipped(direct)).toBe(false)
  const sSkip = sampleSkipPatch(direct, true)
  expect(sSkip).toEqual({ ssApproved: 'N/A' })
  const skippedSample: MatItem = { ...direct, edits: { ...(sSkip as MatItem['edits']) } }
  expect(sampleSkipped(skippedSample)).toBe(true)
  expect(sampleSkipPatch(skippedSample, false)).toEqual({ ssApproved: null })
})

test('a material split into batches takes its Procurement stage from the furthest batch (D-89)', () => {
  const ordered = item({ poActual: '2026-10-01' }, [10, 10, 0])
  const two = (b: MatItem['edits']['batches']) => ({ ...ordered, edits: { batches: b } })
  expect(procurementOf(two([{ id: 'b1', qty: 6 }, { id: 'b2', qty: 4 }]))).toBe('ordered')
  expect(procurementOf(two([{ id: 'b1', qty: 6, start: 'done', made: '2026-11-01' }, { id: 'b2', qty: 4, start: 'done' }]))).toBe('waiting')
  expect(procurementOf(two([{ id: 'b1', qty: 6, arr: '2026-11-10' }, { id: 'b2', qty: 4, start: 'done' }]))).toBe('partial')
  expect(procurementOf(two([{ id: 'b1', qty: 6, arr: '2026-11-10' }, { id: 'b2', qty: 4, arr: 'done' }]))).toBe('onsite')
})

test('a partly delivered material splits into the delivered part and the balance, and the timeline has a group per batch', () => {
  const partial = item({ poActual: '2026-10-01', arrPlan: '2026-12-01' }, [10, 10, 4])
  const batches = withNewBatch(partial)
  expect(batches).toMatchObject([{ id: 'b1', qty: 4, arr: 'done' }, { id: 'b2', qty: 6, arrPlan: '2026-12-01' }])
  const split = { ...partial, edits: { batches } }
  const stones = stonesOf(split, '2026-11-25')
  expect(stones.filter((s) => s.group === 'batch')).toHaveLength(8)
  expect(nextOf(split, '2026-11-25')).toMatchObject({ label: 'Start production · Batch 2', date: '2026-12-01', diff: 6 })
})

test('saving batches keeps the workbook summary in step: order, on site, arrival and percentages', () => {
  const ordered = item({}, [10, 0, 0])
  const patch = batchesPatch(ordered, [{ id: 'b1', qty: 6, arr: '2026-11-20' }, { id: 'b2', qty: 4, ship: '2026-11-22', shipPlan: '2026-11-21', arrPlan: '2026-12-05' }], '2026-11-25')
  // D-98: each batch is an equal part. Both made (100%); one of two on site (50%).
  expect(patch).toMatchObject({ poActual: '2026-11-25', po: 10, onsite: 6, production: 1, shipping: 1, arrPlan: '2026-12-05' })
  expect(patch).not.toHaveProperty('arrActual')
  const done = batchesPatch(ordered, [{ id: 'b1', qty: 6, arr: '2026-11-20' }, { id: 'b2', qty: 4, arr: '2026-11-24' }], '2026-11-25')
  expect(done).toMatchObject({ onsite: 10, arrActual: '2026-11-24', production: 1, shipping: 1 })
  // Three batches, one finished production and one still in production: 33.3% made, nothing on site yet.
  const three = batchesPatch(ordered, [{ id: 'b1', qty: null, made: '2026-11-20' }, { id: 'b2', qty: null, start: '2026-11-21' }, { id: 'b3', qty: null }], '2026-11-25')
  expect(three).toMatchObject({ production: 0.333333, waiting: 0.333333 })
  expect(three).not.toHaveProperty('shipping')
})

test('moving Procurement moves every batch, keeping dates already recorded', () => {
  const it = { ...item({ poActual: '2026-10-01' }, [10, 10, 0]), edits: { batches: [{ id: 'b1', qty: 6, start: '2026-10-10' }, { id: 'b2', qty: 4 }] } }
  expect(procurementPatch(it, 'shipping', '2026-11-25').batches).toEqual([
    { id: 'b1', qty: 6, start: '2026-10-10', made: 'done', ship: '2026-11-25' },
    { id: 'b2', qty: 4, start: 'done', made: 'done', ship: '2026-11-25' },
  ])
  expect(procurementPatch(it, 'ordered', '2026-11-25').batches).toEqual([{ id: 'b1', qty: 6 }, { id: 'b2', qty: 4 }])
})

test('timeline includes Sample submitted and Sample approved in their own group, and skipping sample skips both (D-90)', () => {
  const it = item({ msStatus: 'Approved', ssPlan: '2026-10-01', ssActual: '2026-10-05' }, [10, 0, 0])
  const stones = stonesOf(it, '2026-11-25')
  expect(stones.map((s) => s.key)).toEqual(['submitted', 'approved', 'sampleSub', 'sample', 'ordered', 'b1:start', 'b1:made', 'b1:ship', 'b1:arr'])
  const sampleSub = stones.find((s) => s.key === 'sampleSub')!
  const sampleApp = stones.find((s) => s.key === 'sample')!
  expect(sampleSub).toMatchObject({ group: 'sample', plan: '2026-10-01', date: '2026-10-05', done: true })
  expect(sampleApp).toMatchObject({ group: 'sample', plan: '2026-10-19', done: false, late: true })

  // Skipping sample skips both sample steps.
  const skipped = item({ msStatus: 'Approved', ssApproved: 'N/A' }, [10, 0, 0])
  expect(stonesOf(skipped, '2026-11-25').filter((s) => s.group === 'sample').every((s) => s.skipped)).toBe(true)
})

test('reverting edits back to original week values clears the Changed indicator, and removing Batch 2 collapses batches (D-91)', async () => {
  const { changedCells } = await import('./changes')
  const week = '2026-11-22'
  // Blank workbook cells reverted to 0, or a 1-batch wrapper matching unsplit state, must not count as changed.
  const base: MatItem = {
    id: 'x', package: 'bp03', sheet: 'id', pos: 2, kind: 'item', updatedAt: '2026-11-25T00:00:00Z',
    data: { cols: { msStatus: null }, cells: { total: { v: 10 }, po: { v: 0 }, production: { v: null }, shipping: { v: null }, onsite: { v: 0 } } },
    edits: { po: 0, production: 0, shipping: 0, msStatus: 'Not Yet Submit', batches: [{ id: 'b1', qty: 10 }] },
    changedWeek: week, weekEdits: {},
  }
  expect(changedCells([base], {}, week).has('x')).toBe(false)

  // Removing Batch 2 when Batch 1 has no batch-only ISO actuals collapses `batches` to null.
  const split = { ...item({ poActual: '2026-10-01' }, [10, 10, 0]), edits: { batches: [{ id: 'b1', qty: 6 }, { id: 'b2', qty: 4 }] } }
  expect(batchesPatch(split, [{ id: 'b1', qty: 6 }], '2026-11-25')).toMatchObject({ batches: null })
})

test('nextSectionNo suggests sequential numbers and sectionTree marks app-created sections (D-110)', () => {
  const sec = (id: string, pos: number, level: number, no: string, name: string): MatItem =>
    ({ id, package: 'bp03', sheet: 'id', pos, kind: 'section', edits: {}, updatedAt: '', data: { cols: { no, description: name }, cells: {}, level } })
  const rows = [
    sec('s1', 1, 0, '1', 'Wall Finishing'),
    sec('s11', 2, 1, '1.1', 'GF Lobby'),
    sec('s111', 3, 2, '1.1.1', 'Stone/Marble'),
    sec('bp03-id-sec-1', 4, 2, '1.1.2', 'Wallpaper'),
    sec('s12', 5, 1, '1.2', 'GF WC'),
    sec('s2', 6, 0, '2', 'Floor Finishing'),
  ]
  const { sections } = sectionTree(rows)
  expect(sections.find((s) => s.id === 's111')?.appCreated).toBe(false)
  expect(sections.find((s) => s.id === 'bp03-id-sec-1')?.appCreated).toBe(true)

  const roots = sections.filter((s) => s.parent === null)
  expect(nextSectionNo(null, roots)).toBe('3')
  expect(nextSectionNo(sections[0]!, sections.filter((s) => s.parent === 's1'))).toBe('1.3')
  expect(nextSectionNo(sections[1]!, sections.filter((s) => s.parent === 's11'))).toBe('1.1.3')
  expect(nextSectionNo(sections[4]!, [])).toBe('1.2.1')
})

test('an order date chosen from a batch replaces the recorded one, since every batch shares the order (D-112)', () => {
  const split = item({ poActual: '2026-10-01' }, [10, 10, 0], { batches: [{ id: 'b1', qty: 5 }, { id: 'b2', qty: 5 }] })
  expect(batchStagePatch(split, 'b2', 'ordered', '2026-10-05', true)).toMatchObject({ poActual: '2026-10-05' })
  // A move back that asked for no date keeps the recorded one.
  expect(batchStagePatch(split, 'b2', 'ordered', '2026-10-05')).not.toHaveProperty('poActual')
})


test('a section is named by its title, not by the person in charge BP02 puts on the same row', () => {
  const row: MatItem = { id: 's', package: 'bp02', sheet: 'id', pos: 1, kind: 'section', data: { cols: { no: '1.1', pic: 'Dara', code: 'Stone' }, cells: {}, end: 1, level: 0 }, edits: {}, updatedAt: '2026-12-03T00:00:00Z' }
  expect(sectionTree([row]).sections[0]!.label).toBe('1.1 Stone')
})

test('every procurement and stage move from an unordered item produces batches accepted by kw_private.mat_valid_field (D-137)', () => {
  const BATCH_KEYS = new Set(['id', 'qty', 'startPlan', 'start', 'madePlan', 'made', 'shipPlan', 'ship', 'arrPlan', 'arr'])
  // Mirrors kw_private.mat_valid_field on the serialized JSON wire payload sent to kw_mat_set_fields.
  const expectValidBatches = (patch: Record<string, unknown>) => {
    const wire = JSON.parse(JSON.stringify(patch)) as Record<string, unknown>
    if (!('batches' in wire) || wire.batches === null) return
    expect(Array.isArray(wire.batches)).toBe(true)
    const list = wire.batches as unknown[]
    expect(list.length).toBeGreaterThanOrEqual(1)
    expect(list.length).toBeLessThanOrEqual(12)
    for (const entry of list) {
      expect(typeof entry).toBe('object')
      expect(entry).not.toBeNull()
      const obj = entry as Record<string, unknown>
      expect(typeof obj.id).toBe('string')
      for (const [k, v] of Object.entries(obj)) {
        expect(BATCH_KEYS.has(k)).toBe(true)
        if (k === 'qty') expect(typeof v).toBe('number')
        else {
          expect(typeof v).toBe('string')
          expect((v as string).length).toBeGreaterThanOrEqual(1)
          expect((v as string).length).toBeLessThanOrEqual(40)
        }
      }
    }
  }

  const unordered = item({ msStatus: 'Not Yet Submit' }, [504, 0, 0])
  const unorderedWithPlans = item({ msStatus: 'Not Yet Submit', startPlan: '2026-12-01', prodPlan: '2026-12-05', shipPlan: '2026-12-08', arrPlan: '2026-12-15' }, [168, 0, 0])
  const unorderedNoTotal: MatItem = {
    ...unordered,
    data: { cols: { msStatus: 'Not Yet Submit' }, cells: { total: { v: 'As per BOQ' }, po: { v: null }, onsite: { v: null }, shd: { v: 0 } } },
  }

  for (const source of [unordered, unorderedWithPlans, unorderedNoTotal]) {
    for (const to of ['ordered', 'production', 'waiting', 'shipping', 'onsite'] as const) {
      expectValidBatches(procurementPatch(source, to, '2026-12-11', true))
      expectValidBatches(stagePatch(source, to, '2026-12-11', true))
    }
  }

  // Raw batches with null qty or empty string fields passed directly to batchesPatch are also cleaned.
  expectValidBatches(batchesPatch(unordered, [{ id: 'b1', qty: null, start: '2026-12-11', startPlan: '' }], '2026-12-11'))
  expectValidBatches(batchStagePatch(unordered, 'b1', 'production', '2026-12-11', true))
})

test('the Sheet percentages follow the Procurement status and batches (D-98)', () => {
  // Not ordered.
  expect(stagePercentages(item({}, [10, 0, 0]))).toEqual({ placed: 0, production: 0, waiting: 0, shipping: 0, arrived: 0 })

  // Ordered and in production: nothing finished yet.
  const ordered = item({ poActual: '2026-10-01' }, [10, 10, 0])
  expect(stagePercentages(ordered)).toEqual({ placed: 1, production: 0, waiting: 0, shipping: 0, arrived: 0 })
  const production = { ...ordered, edits: { batches: [{ id: 'b1', start: 'done' }] } }
  expect(procurementOf(production)).toBe('production')
  expect(stagePercentages(production)).toEqual({ placed: 1, production: 0, waiting: 0, shipping: 0, arrived: 0 })

  // Waiting for shipment: production finished, not shipped yet.
  const waiting = { ...ordered, edits: { batches: [{ id: 'b1', start: 'done', made: 'done' }] } }
  expect(procurementOf(waiting)).toBe('waiting')
  expect(stagePercentages(waiting)).toEqual({ placed: 1, production: 1, waiting: 1, shipping: 0, arrived: 0 })

  // Shipping: production finished and on the way, nothing on site yet.
  const shipping = { ...ordered, edits: { batches: [{ id: 'b1', start: 'done', made: 'done', ship: 'done' }] } }
  expect(procurementOf(shipping)).toBe('shipping')
  expect(stagePercentages(shipping)).toEqual({ placed: 1, production: 1, waiting: 0, shipping: 0, arrived: 0 })

  // Partly on site: the delivered part shows as shipped and arrived, the balance waits.
  const partial = item({ poActual: '2026-10-01' }, [357, 357, 276])
  expect(procurementOf(partial)).toBe('partial')
  const p = stagePercentages(partial)
  expect(p.placed).toBe(1)
  expect(p.production).toBe(1)
  expect(p.arrived).toBeCloseTo(276 / 357)
  expect(p.shipping).toBe(1)
  expect(p.waiting).toBeCloseTo(1 - 276 / 357)

  // On site: everything done.
  const onsite = item({}, [10, 10, 10])
  expect(procurementOf(onsite)).toBe('onsite')
  expect(stagePercentages(onsite)).toEqual({ placed: 1, production: 1, waiting: 0, shipping: 1, arrived: 1 })
})

test('split materials share each percentage by batch count, matching batchesPatch (two and three batches)', () => {
  const ordered = item({ poActual: '2026-10-01' }, [10, 10, 5])
  const two = { ...ordered, edits: { batches: [{ id: 'b1', qty: 5, arr: '2026-11-10' }, { id: 'b2', qty: 5, start: 'done' }] } }
  expect(procurementOf(two)).toBe('partial')
  expect(stagePercentages(two)).toEqual({ placed: 1, production: 0.5, waiting: 0, shipping: 1, arrived: 0.5 })

  const three = {
    ...item({ poActual: '2026-10-01' }, [10, 10, 0]),
    edits: { batches: [{ id: 'b1', qty: null, made: '2026-11-20' }, { id: 'b2', qty: null, ship: '2026-11-21' }, { id: 'b3', qty: null }] },
  }
  expect(procurementOf(three)).toBe('shipping')
  const p = stagePercentages(three)
  expect(p.production).toBeCloseTo(2 / 3, 5)
  expect(p.waiting).toBeCloseTo(1 / 3, 5)
  expect(p.shipping).toBe(0)
  expect(p.arrived).toBe(0)

  // The saved summary cells and the Sheet read the same shares.
  const base = item({}, [10, 0, 0])
  const patch = batchesPatch(base, [{ id: 'b1', qty: 6, arr: '2026-11-20' }, { id: 'b2', qty: 4, made: '2026-11-21' }], '2026-11-25')
  const saved: MatItem = { ...base, edits: Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== null)) as MatItem['edits'] }
  expect(stagePercentages(saved)).toMatchObject({ production: patch.production, waiting: patch.waiting, shipping: patch.shipping, arrived: 0.5 })
})

test('a text total keeps the stage-based percentages (1/0)', () => {
  const textCells = { total: { v: 'As per BOQ' }, po: { v: 'TBC' }, onsite: { v: null } }
  const none: MatItem = { ...item({}, [0, 0, 0]), data: { cols: {}, cells: textCells } }
  expect(procurementOf(none)).toBe('none')
  expect(stagePercentages(none)).toEqual({ placed: 0, production: 0, waiting: 0, shipping: 0, arrived: 0 })
  const ordered: MatItem = { ...none, data: { cols: { poActual: '2026-10-01' }, cells: textCells } }
  expect(procurementOf(ordered)).toBe('ordered')
  expect(stagePercentages(ordered)).toEqual({ placed: 1, production: 0, waiting: 0, shipping: 0, arrived: 0 })
})

test('omitted materials keep the raw workbook percentages', () => {
  const base = item({}, [10, 10, 4])
  const omitted: MatItem = {
    ...base, edits: { mark: 'omit' },
    data: { cols: {}, cells: { total: { v: 10 }, po: { v: 10 }, onsite: { v: 4 }, production: { v: 0.5 }, waiting: { v: 0.2 } } },
  }
  expect(stagePercentages(omitted)).toEqual({ placed: null, production: 0.5, waiting: 0.2, shipping: null, arrived: null })
})

test('section and sheet averages use the derived percentages', () => {
  const section: MatItem = { id: 's', package: 'bp03', sheet: 'id', pos: 1, kind: 'section', edits: {}, updatedAt: '', data: { cols: { no: '1' }, cells: {}, level: 0, end: 3 } }
  const partial = { ...item({ poActual: '2026-10-01' }, [357, 357, 276]), id: 'p', pos: 2 }
  const none = { ...item({}, [10, 0, 0]), id: 'n', pos: 3 }
  const rows = [section, partial, none]
  expect(computeSheetAverages(rows).sheet.shipping).toBeNull()
  const values = (i: MatItem) => ({ ...effective(i), ...stagePercentages(i) })
  const sums = computeSheetAverages(rows, values)
  expect(sums.sheet.shipping).toBeCloseTo(0.5)
  expect(sums.sheet.production).toBeCloseTo(0.5)
  expect(sums.byId.get('s')!.waiting).toBeCloseTo((1 - 276 / 357) / 2)
  expect(sums.byId.get('s')!.shipping).toBeCloseTo(0.5)
})


test('Partly on site with text total or over-delivery handles arrived and waiting safely', () => {
  const textTotal: MatItem = {
    ...item({ poActual: '2026-10-01' }),
    data: { cols: { poActual: '2026-10-01' }, cells: { total: { v: 'As per BOQ' }, po: { v: 10 }, onsite: { v: 4 } } },
  }
  expect(procurementOf(textTotal)).toBe('partial')
  expect(stagePercentages(textTotal)).toEqual({ placed: 1, production: 1, waiting: 1, shipping: 1, arrived: 0 })

  const overDelivered = item({ poActual: '2026-10-01' }, [10, 10, 12])
  expect(procurementOf(overDelivered)).toBe('onsite')
  expect(stagePercentages(overDelivered)).toEqual({ placed: 1, production: 1, waiting: 0, shipping: 1, arrived: 1 })
})

test('Partly on site keeps Shipped open as the next step even when a ship date was recorded', () => {
  const partial = item({
    msStatus: 'Approved', msActual: '2026-09-01', msApproved: '2026-09-10',
    ssActual: '2026-09-05', ssApproved: '2026-09-15',
    poActual: '2026-10-01', arrPlan: '2026-11-20',
  }, [357, 357, 276])
  expect(procurementOf(partial)).toBe('partial')
  const stones = stonesOf(partial, '2026-11-25')
  expect(stones.filter((s) => s.done)).toHaveLength(7)
  expect(stones.find((s) => s.key === 'b1:start')?.done).toBe(true)
  expect(stones.find((s) => s.key === 'b1:made')?.done).toBe(true)
  expect(stones.find((s) => s.key === 'b1:ship')).toMatchObject({ title: 'Shipped', todo: 'Shipping', done: false, late: true })
  expect(stones.find((s) => s.key === 'b1:arr')).toMatchObject({ title: 'Fully on site', todo: 'Deliver the balance', done: false, late: true })
  expect(nextOf(partial, '2026-11-25')).toMatchObject({ label: 'Shipping', date: '2026-11-20', diff: -5, done: false })

  // A single stored batch without an explicit ship date also keeps Shipped open.
  const withoutShipDate = { ...partial, edits: { batches: [{ id: 'b1', start: '2026-10-05', made: '2026-10-20', ship: 'done' }] } }
  expect(stonesOf(withoutShipDate, '2026-11-25').find((s) => s.key === 'b1:ship')?.done).toBe(false)
  expect(nextOf(withoutShipDate, '2026-11-25').label).toBe('Shipping')

  // Even with a recorded ship date, a single-batch Partly on site material keeps Shipped open ("Shipping") and retains the date.
  const shipped = { ...partial, edits: { batches: [{ id: 'b1', start: '2026-10-05', made: '2026-10-20', ship: '2026-11-10', arrPlan: '2026-11-20' }] } }
  const shippedStones = stonesOf(shipped, '2026-11-25')
  expect(shippedStones.filter((s) => s.done)).toHaveLength(7)
  expect(shippedStones.find((s) => s.key === 'b1:ship')).toMatchObject({ done: false, date: '2026-11-10', todo: 'Shipping', late: true })
  expect(nextOf(shipped, '2026-11-25')).toMatchObject({ label: 'Shipping', date: '2026-11-20', diff: -5, done: false })

  // A truly split multi-batch material keeps each batch's recorded Shipped step done.
  const split = { ...partial, edits: { batches: [{ id: 'b1', qty: 276, arr: '2026-11-05' }, { id: 'b2', qty: 81, start: '2026-10-05', made: '2026-10-20', ship: '2026-11-10' }] } }
  expect(stonesOf(split, '2026-11-25').find((s) => s.key === 'b2:ship')).toMatchObject({ done: true, date: '2026-11-10' })
  expect(nextOf(split, '2026-11-25').label).toBe('Deliver to site · Batch 2')
})

test('ATTENTION strip lists Late, Due in 14 days, and No changes for 2+ wks without Under Review', async () => {
  const { ATTENTION } = await import('./stage')
  expect(ATTENTION.map((a) => [a.id, a.label])).toEqual([
    ['late', 'Late'],
    ['soon', 'Due in 14 days'],
    ['quiet', 'No changes for 2+ wks'],
  ])
  const stale = { ...item({ msStatus: 'Under Review', msActual: '2026-10-01' }), updatedAt: '2026-11-01T00:00:00Z' }
  expect(ATTENTION.find((a) => a.id === 'quiet')!.test(stale, '2026-11-25')).toBe(true)
})

test('stateless status-patch rule: moves always reach target stage while preserving existing Sheet edits', () => {
  // Sheet-edited PO date and PO qty survive moves to Ordered / In production.
  const withPo = applyPatch(item({ msStatus: 'Approved' }, [100, 0, 0]), {
    poActual: '2026-10-01', po: 60, arrPlan: '2026-12-20',
  })
  const toOrdered = stagePatch(withPo, 'ordered', '2026-11-25')
  expect(toOrdered).not.toHaveProperty('poActual')
  expect(toOrdered).not.toHaveProperty('po')
  expect(toOrdered).not.toHaveProperty('arrPlan')
  const toProd = procurementPatch(withPo, 'production', '2026-11-25', true)
  expect(toProd).not.toHaveProperty('poActual')
  expect(toProd).not.toHaveProperty('po')
  expect(toProd).not.toHaveProperty('arrPlan')
  const inProd = applyPatch(withPo, toProd)
  expect(procurementOf(inProd)).toBe('production')
  expect(inProd.edits.poActual).toBe('2026-10-01')

  // Sheet-edited arrival date survives moving to On site when stamping today (non-explicit date).
  const withArr = applyPatch(item({ msStatus: 'Approved', poActual: '2026-10-01' }, [100, 100, 0]), {
    arrActual: '2026-11-10',
  })
  const toOnsite = stagePatch(withArr, 'onsite', '2026-11-25')
  expect(toOnsite).toMatchObject({ onsite: 100 })
  expect(toOnsite).not.toHaveProperty('arrActual')
  expect(procurementOf(applyPatch(withArr, toOnsite))).toBe('onsite')

  // Moving to On site when onsite already >= total leaves onsite untouched.
  const alreadyFull = applyPatch(item({ msStatus: 'Approved', poActual: '2026-10-01' }, [100, 100, 0]), { onsite: 120 })
  expect(procurementPatch(alreadyFull, 'onsite', '2026-11-25')).not.toHaveProperty('onsite')

  // Typing onsite 40/100 then moving to On site sets onsite=100; moving back to Shipping clears onsite to 0.
  const partial = applyPatch(withArr, onsitePatch(withArr, 40, '2026-11-20'))
  expect(procurementOf(partial)).toBe('partial')
  const full = applyPatch(partial, procurementPatch(partial, 'onsite', '2026-11-25'))
  expect(full.edits.onsite).toBe(100)
  expect(full.edits.arrActual).toBe('2026-11-10')
  expect(procurementOf(full)).toBe('onsite')
  const backToShip = applyPatch(full, procurementPatch(full, 'shipping', '2026-11-26'))
  expect(procurementOf(backToShip)).toBe('shipping')
  expect(backToShip.edits.onsite).toBeUndefined()

  // Under review -> Approved -> back to Under review -> Not submitted works with no client-side origin state.
  const fresh = item({ msStatus: 'Not Yet Submit' }, [100, 0, 0])
  const reviewed = applyPatch(fresh, submissionPatch(fresh, 'review', '2026-11-01', true))
  expect(submissionOf(reviewed)).toBe('review')
  const approved = applyPatch(reviewed, submissionPatch(reviewed, 'approved', '2026-11-05', true))
  expect(submissionOf(approved)).toBe('approved')
  const reloadedApproved: MatItem = JSON.parse(JSON.stringify(approved))
  const backToReview = applyPatch(reloadedApproved, submissionPatch(reloadedApproved, 'review', '2026-11-10'))
  expect(submissionOf(backToReview)).toBe('review')
  expect(backToReview.edits.msActual).toBe('2026-11-01')
  expect(backToReview.edits.msApproved).toBeUndefined()
  const backToNotSub = applyPatch(backToReview, submissionPatch(backToReview, 'notsub', '2026-11-11'))
  expect(submissionOf(backToNotSub)).toBe('notsub')
  expect(backToNotSub.edits.msActual).toBeUndefined()

  // Custom msStatus text in the same stage family is preserved on non-back moves.
  const customApproved = applyPatch(fresh, { msActual: '2026-11-01', msStatus: 'Approved with comments' })
  expect(stagePatch(customApproved, 'ordered', '2026-11-25')).not.toHaveProperty('msStatus')
})

test('single-batch material moved to Shipping then Partly on site shows Shipping 100%, Arrived 50%, Waiting 50%', () => {
  const ordered = item({ msStatus: 'Approved', poActual: '2026-10-01' }, [100, 100, 0])
  const shipping = applyPatch(ordered, procurementPatch(ordered, 'shipping', '2026-11-20', true))
  expect(shipping.edits.batches).toHaveLength(1)
  expect(procurementOf(shipping)).toBe('shipping')
  expect(stagePercentages(shipping)).toEqual({ placed: 1, production: 1, waiting: 0, shipping: 0, arrived: 0 })

  const partial = applyPatch(shipping, onsitePatch(shipping, 50, '2026-11-21'))
  expect(procurementOf(partial)).toBe('partial')
  expect(stagePercentages(partial)).toEqual({ placed: 1, production: 1, waiting: 0.5, shipping: 1, arrived: 0.5 })
})

test('manual Sheet percentage overrides show in sheetPercentages/sheetValues and are overwritten by Procurement status changes', () => {
  const ordered = item({ msStatus: 'Approved', poActual: '2026-10-01' }, [100, 100, 0])
  const manual = applyPatch(ordered, { placed: 0.75, arrived: 0.2 })
  expect(sheetPercentages(manual)).toEqual({ placed: 0.75, production: 0, waiting: 0, shipping: 0, arrived: 0.2 })
  expect(sheetValues(manual)).toMatchObject({ total: 100, po: 100, placed: 0.75, arrived: 0.2 })
  expect(isSheetOverride(manual, 'placed')).toBe(true)
  expect(isSheetOverride(manual, 'arrived')).toBe(true)
  expect(isSheetOverride(manual, 'production')).toBe(false)

  // Typing back to the derived value clears the override; status-matching edits do not count as manual overrides.
  expect(pctEditValue(manual, 'placed', 1)).toBeNull()
  expect(pctEditValue(manual, 'placed', 0.85)).toBe(0.85)
  const statusWritten = applyPatch(ordered, procurementPatch(ordered, 'waiting', '2026-11-20', true))
  expect(isSheetOverride(statusWritten, 'production')).toBe(false)

  // Submission changes and plan-date-only batch edits preserve manual percentage overrides.
  const subMoved = applyPatch(manual, submissionPatch(manual, 'review', '2026-11-20'))
  expect(sheetPercentages(subMoved)).toMatchObject({ placed: 0.75, arrived: 0.2 })

  const splitManual = applyPatch(ordered, {
    batches: [{ id: 'b1', qty: 50, start: 'done' }, { id: 'b2', qty: 50 }],
    placed: 0.6,
    production: 0.4,
    waiting: 0.2,
    shipping: 0.1,
    arrived: 0.05,
  })
  const planOnly = applyPatch(splitManual, batchesPatch(splitManual, [
    { id: 'b1', qty: 50, start: 'done', madePlan: '2026-12-01' },
    { id: 'b2', qty: 50 },
  ], '2026-11-21'))
  expect(sheetPercentages(planOnly)).toEqual({ placed: 0.6, production: 0.4, waiting: 0.2, shipping: 0.1, arrived: 0.05 })

  // Any Procurement status move overwrites manual overrides (including text like 'TBC').
  const textManual = applyPatch(ordered, {
    placed: 0.6,
    production: 'TBC',
    waiting: 'TBC',
    shipping: 'TBC',
    arrived: 'TBC',
  })
  const toWaiting = applyPatch(textManual, procurementPatch(textManual, 'waiting', '2026-11-21', true))
  expect(sheetPercentages(toWaiting)).toEqual({ placed: 1, production: 1, waiting: 1, shipping: 0, arrived: 0 })

  const backToOrdered = applyPatch(textManual, procurementPatch(textManual, 'ordered', '2026-11-21', true))
  expect(sheetPercentages(backToOrdered)).toEqual({ placed: 1, production: 0, waiting: 0, shipping: 0, arrived: 0 })

  const viaStage = applyPatch(textManual, stagePatch(textManual, 'onsite', '2026-11-21', true))
  expect(sheetPercentages(viaStage)).toEqual({ placed: 1, production: 1, waiting: 0, shipping: 1, arrived: 1 })

  // Batch stage move overwrites manual overrides across split batches.
  const viaBatch = applyPatch(splitManual, batchStagePatch(splitManual, 'b1', 'onsite', '2026-11-22', true))
  expect(sheetPercentages(viaBatch)).toEqual({ placed: 1, production: 0.5, waiting: 0, shipping: 1, arrived: 0.5 })

  // Moving onsite back to Ordered on an item with no BOQ total (base <= 0) overwrites percentages to 0%, not 'partial'.
  const noBoqTotal = item({ poActual: '2026-12-07' }, [0, 0, 562.79], { placed: 0.5, arrived: 0.8 })
  noBoqTotal.data.cells = { total: { v: null }, po: { v: null }, onsite: { v: 0 } }
  const noBoqBack = applyPatch(noBoqTotal, procurementPatch(noBoqTotal, 'ordered', '2026-12-17'))
  expect(procurementOf(noBoqBack)).toBe('ordered')
  expect(sheetPercentages(noBoqBack)).toEqual({ placed: 1, production: 0, waiting: 0, shipping: 0, arrived: 0 })

  // onsitePatch and clearPctOverridesOnStatusChange clear manual percentages when Procurement stage changes.
  const partialViaOnsite = applyPatch(manual, onsitePatch(manual, 40, '2026-11-21'))
  expect(sheetPercentages(partialViaOnsite)).toEqual({ placed: 1, production: 1, waiting: 0.6, shipping: 1, arrived: 0.4 })
  expect(clearPctOverridesOnStatusChange(manual, { onsite: 100 })).toEqual({ onsite: 100, placed: null, arrived: null })
  expect(clearPctOverridesOnStatusChange(manual, { total: 120 })).toEqual({ total: 120 })
})
