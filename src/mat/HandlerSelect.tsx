import { memo, useCallback, useMemo } from 'react'
import { GlassSelect } from '@/components/glass/GlassSelect'
import { HandlerChanged, HandlerMark } from '@/nbc/ui/Avatar'
import { effectiveCol, formatCol } from './formulas'
import { ownerKey } from './owners'
import type { MatItem } from './types'

const renderHandlerMark = (name: string) => <HandlerMark name={name}/>

/**
 * The material list's handler filter, drawn like Project Progress's (D-131). While `changed` is given (the "Changed this
 * week" filter is on), a handler with at least one changed material carries the blue dot.
 */
export const HandlerSelect = memo(function HandlerSelect({ value, handlers, items, byId, changed, onChange }: {
  value: string
  handlers: string[]
  items: MatItem[]
  byId?: ReadonlyMap<string, MatItem>
  changed: ReadonlyMap<string, unknown> | null
  onChange: (name: string) => void
}) {
  const moved = useMemo(() => {
    const out = new Set<string>()
    if (!changed || changed.size === 0) return out
    if (byId) {
      for (const id of changed.keys()) {
        const item = byId.get(id)
        if (item) out.add(ownerKey(formatCol(effectiveCol(item, 'pic'))))
      }
      return out
    }
    for (const item of items) {
      if (changed.has(item.id)) out.add(ownerKey(formatCol(effectiveCol(item, 'pic'))))
    }
    return out
  }, [items, byId, changed])
  // The chosen handler stays listed after their last material is reassigned, so the control never goes blank.
  const names = useMemo(() => (value && !handlers.includes(value) ? [...handlers, value] : handlers), [value, handlers])
  const suffix = useCallback((name: string) => (name && moved.has(ownerKey(name)) ? <HandlerChanged/> : null), [moved])
  return <GlassSelect aria-label="Assigned handler" className={value ? 'is-on' : ''} value={value} onChange={(e) => onChange(e.target.value)}
    adornment={renderHandlerMark}
    suffix={suffix}>
    <option value="">All handlers</option>{names.map((h) => <option key={h} value={h}>{h}</option>)}
  </GlassSelect>
})
