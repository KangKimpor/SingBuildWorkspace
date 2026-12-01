import { useState } from 'react'
import { MAX_SHORT_TEXT } from './formulas'
import { ownerKey } from './owners'

const OTHER = '\u0000other'

/**
 * Person In Charge as a dropdown of the sheet's people (D-105), not a text box whose suggestions only appear while typing.
 * A name typed another way ("LyChhinh") selects its person. "Someone else…" switches to a text box for a new name.
 */
export function PicField({ label, value, options, onChange }: { label: string; value: string; options: string[]; onChange: (v: string) => void }) {
  const match = options.find((o) => ownerKey(o) === ownerKey(value))
  const [typing, setTyping] = useState(() => !!value.trim() && !match)
  if (typing) {
    return <div className="mat-pic-other">
      <label className="mat-field">
        <span>{label}</span>
        {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- Chosen from the dropdown just now: the name is what comes next. */}
        <input autoFocus value={value} placeholder="Name" maxLength={MAX_SHORT_TEXT} onChange={(e) => onChange(e.target.value)}/>
      </label>
      {options.length > 0 && <button type="button" className="mat-pic-back" onClick={() => { setTyping(false); onChange(match ?? '') }}>Choose from list</button>}
    </div>
  }
  return <label className="mat-field">
    <span>{label}</span>
    <select value={match ?? ''} onChange={(e) => {
      if (e.target.value === OTHER) { setTyping(true); onChange(''); return }
      onChange(e.target.value)
    }}>
      <option value="">Unassigned</option>
      {options.map((o) => <option key={o} value={o}>{o}</option>)}
      <option value={OTHER}>Someone else…</option>
    </select>
  </label>
}
