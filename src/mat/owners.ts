/**
 * One person can be typed several ways in the workbook ("Lychhinh", "LyChhinh", "Ly Chhinh "). Owners are matched on a key
 * that ignores case and spacing, and each person is shown under the spelling used most often (D-104).
 */
export const ownerKey = (name: string) => name.trim().replace(/\s+/g, '').toLowerCase()

/** People whose name the team writes one way, whatever spelling the workbook uses most: shown as given here. */
const PREFERRED: ReadonlyMap<string, string> = new Map([['hongsrun', 'Hongsrun'], ['eangkheng', 'Eangkheng']])

/** Maps every spelling's key to its person's display name: the preferred spelling, else the most used, then the first alphabetically. */
export function canonicalOwners(names: Iterable<string>): Map<string, string> {
  const counts = new Map<string, Map<string, number>>()
  for (const raw of names) {
    const name = raw.trim().replace(/\s+/g, ' ')
    if (!name) continue
    const key = ownerKey(name)
    const spellings = counts.get(key) ?? new Map<string, number>()
    spellings.set(name, (spellings.get(name) ?? 0) + 1)
    counts.set(key, spellings)
  }
  const out = new Map<string, string>()
  for (const [key, spellings] of counts) {
    const best = [...spellings].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]!
    out.set(key, PREFERRED.get(key) ?? best[0])
  }
  return out
}

/** The display name for a typed owner, or the typed name itself when it is not in the map. */
export const ownerName = (canon: ReadonlyMap<string, string>, name: string) => name.trim() ? canon.get(ownerKey(name)) ?? name.trim() : ''

/** The people on a sheet, one entry each, sorted. */
export const ownerList = (canon: ReadonlyMap<string, string>) => [...new Set(canon.values())].sort((a, b) => a.localeCompare(b))
