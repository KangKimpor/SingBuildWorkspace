import './changed-chip.css'
import { useId } from 'react'

/**
 * The "Changed this week" filter, one look on Project Progress and both Material list views (D-132): a blue dot,
 * the label and how many changed, dark while it is on.
 */
export function ChangedChip({ pressed, count, disabled, onToggle }: { pressed: boolean; count: number; disabled?: boolean; onToggle: () => void }) {
  const countId = useId()
  return <button type="button" className="chg-chip" aria-pressed={pressed} aria-describedby={countId} disabled={disabled} onClick={onToggle}>
    <span className="chg-chip-dot" aria-hidden="true"/>Changed this week<span className="chg-chip-n" id={countId} aria-hidden="true">{count}</span>
  </button>
}
