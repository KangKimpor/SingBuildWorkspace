import type { CellKey, ColKey } from './types'

/**
 * The material sheets' columns, found by their header text rather than by letter, with the same patterns as
 * `scripts/mat-import.py` (TOP and GROUPS there), so the export writes to the columns the import read from. The BP workbooks
 * head their sheets in rows 6 and 7; the Chamkarmon "Material Master" sheet in rows 7 and 8, with its own wording ("Size",
 * "Plan PO", "Quantity" › "PO Qty"), which the alternatives below accept (`scripts/chamkarmon-master.py` reads the same).
 */
export type Role = ColKey | CellKey | 'image' | 'sample' | 'pmRemarks' | 'ssStatus' | 'procStatus'

const TOP: [RegExp, Role | null][] = [
  [/^no$/, 'no'], [/^person in charge$/, 'pic'], [/^bp02 mat approval$/, 'bp02'], [/^material code$/, 'code'],
  [/^description$/, 'description'], [/^location( \(.*\))?$/, 'location'], [/^image$/, 'image'], [/^approved sample$/, 'sample'],
  [/^(specification|size)$/, 'spec'], [/^brand$/, 'brand'], [/^(source location|supplier ?\/ ?source)$/, 'source'], [/^last updated$/, 'lastUpdated'],
  [/^pm team remarks$/, 'pmRemarks'], [/^remarks$/, 'procRemarks'], [/^updated on .*$/, null], [/^clarification .*$/, null],
]
const GROUPS: [RegExp, [RegExp, Role][]][] = [
  [/^material submi?ss?ion.*$/, [[/^plan submit( date)?$/, 'msPlan'], [/^actual submit( date)?$/, 'msActual'], [/^approved date$/, 'msApproved'], [/^status$/, 'msStatus']]],
  [/^sample submi?ss?ion$/, [[/^plan submit( date)?$/, 'ssPlan'], [/^actual submit( date)?$/, 'ssActual'], [/^approved date$/, 'ssApproved'], [/^status$/, 'ssStatus']]],
  [/^procu?re?ment$/, [[/^plan (place order|po)$/, 'poPlan'], [/^actual (place order( date)?|po)$/, 'poActual'], [/^plan arrived? site$/, 'arrPlan'],
    [/^act(ua|au)l arrived? site$/, 'arrActual'], [/^remarks$/, 'procRemarks'], [/^procurement status$/, 'procStatus']]],
  [/^(total )?quantity$/, [[/^unit$/, 'unit'], [/^total (quantity ?\(by qs\)|qty\b.*)$/, 'total'], [/^po (quantity ?\(by purchase\)|qty)$/, 'po'],
    [/^approved shd quantity$/, 'shd'], [/^on[- ]?site (quantity|qty)$/, 'onsite'], [/^remaining (quantity|qty)$/, 'remaining']]],
  [/^percentage \(%\)$/, [[/^not yet po$/, 'notYetPo'], [/^placed order$/, 'placed'], [/^production in progress?$/, 'production'],
    [/^waiting for shipment$/, 'waiting'], [/^shipping on the way$/, 'shipping'], [/^arrived? (wh|wharehourse|warehouse) ?(&|and) site$/, 'arrived']]],
]
const norm = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase()
const letter = (n: number) => { let s = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s }

/**
 * {role: column letter}. A sub header (row 7 in the BP workbooks) belongs to the group merged above it (row 6); a group header
 * left blank (BP04 MEP "Total Quantity") is accepted when the sub header names one role only. Headers this tracker does not
 * keep are skipped.
 */
export function findColumns(
  text: (column: number, row: number) => string, maxColumn: number,
  merges: { c1: number; r1: number; c2: number; r2: number }[], sheet: string, groupRow = 6,
): Map<Role, string> {
  const GROUP_ROW = groupRow, SUB_ROW = groupRow + 1
  const groupOf = (c: number): [string, boolean] => {
    const m = merges.find((x) => x.r1 <= GROUP_ROW && GROUP_ROW <= x.r2 && x.c2 > x.c1 && x.c1 <= c && c <= x.c2)
    return m ? [text(m.c1, m.r1), c === m.c1] : [text(c, GROUP_ROW), true]
  }
  const out = new Map<Role, string>()
  for (let c = 1; c <= maxColumn; c++) {
    const [groupText, first] = groupOf(c)
    const top = norm(groupText), sub = norm(text(c, SUB_ROW))
    let role: Role | null | undefined
    if (sub) {
      let subs = GROUPS.find(([g]) => g.test(top))?.[1]
      if (!subs && !top) {
        const all = GROUPS.flatMap(([, s]) => s).filter(([p]) => p.test(sub))
        subs = all.length === 1 ? all : undefined
      }
      role = subs?.find(([p]) => p.test(sub))?.[1]
    } else if (top && first) {
      role = TOP.find(([p]) => p.test(top))?.[1]
    }
    if (role && !out.has(role)) out.set(role, letter(c))
  }
  for (const need of ['code', 'description'] as const) if (!out.has(need)) throw new Error(`The "${sheet}" sheet has no "${need === 'code' ? 'Material Code' : 'Description'}" column in rows ${GROUP_ROW} and ${SUB_ROW}. Choose the material list workbook.`)
  return out
}
