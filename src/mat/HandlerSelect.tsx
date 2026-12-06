import { useMemo } from 'react'
import { GlassSelect } from '@/components/glass/GlassSelect'
import { HandlerMark } from '@/nbc/ui/Avatar'
import { effectiveCol, formatCol } from './formulas'
import { ownerKey } from './owners'
import type { MatItem } from './types'

/**
 * The material list's handler filter, drawn like Project Progress's (D-131). While `changed` is given (the "Changed this
 * week" filter is on), a handler with at least one changed material carries the blue dot.
 */
export function HandlerSelect({ value, handlers, items, changed, onChange }: {
  value: string; handlers: string[]; items: MatItem[]; changed: ReadonlyMap<string, unknown> | null; onChange: (name: string) => void
}) {
  const moved = useMemo(() => new Set(changed
    ? items.filter((i) => changed.has(i.id)).map((i) => ownerKey(formatCol(effectiveCol(i, 'pic'))))
    : []), [items, changed])
  // The chosen handler stays listed after their last material is reassigned, so the control never goes blank.
  const names = value && !handlers.includes(value) ? [...handlers, value] : handlers
  return <GlassSelect aria-label="Assigned handler" className={value ? 'is-on' : ''} value={value} onChange={(e) => onChange(e.target.value)}
    adornment={(name) => <HandlerMark name={name}/>}
    suffix={(name) => name && moved.has(ownerKey(name))
      ? <span className="mat-handler-chg"><span className="sr-only">, changed this week</span></span> : null}>
    <option value="">All handlers</option>{names.map((h) => <option key={h} value={h}>{h}</option>)}
  </GlassSelect>
}
