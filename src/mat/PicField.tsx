import { useId, useState } from 'react'
import { GlassSelect } from '@/components/glass/GlassSelect'
import { Plus } from '@/components/icons'
import { Avatar } from '@/nbc/ui/Avatar'
import { MAX_SHORT_TEXT } from './formulas'
import { ownerKey } from './owners'

const OTHER = '\u0000other'

function renderPicMark(value: string) {
  if (value === OTHER) {
    return (
      <span className="nbc-pick">
        <span className="nbc-av" aria-hidden="true" data-other>
          <Plus size={12} strokeWidth={2.4}/>
        </span>
      </span>
    )
  }
  if (!value) {
    return (
      <span className="nbc-pick">
        <span className="nbc-av" aria-hidden="true" data-all>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
            <circle cx="12" cy="8" r="4"/>
            <path d="M5 20c0-3.5 3.1-5.5 7-5.5s7 2 7 5.5"/>
          </svg>
        </span>
      </span>
    )
  }
  return <span className="nbc-pick"><Avatar name={value}/></span>
}

/**
 * Person In Charge as a custom popup menu of the sheet's people (D-105), matching the toolbar's handler picker.
 * A name typed another way ("LyChhinh") selects its person. "Someone else…" switches to a text box for a new name.
 */
export function PicField({
  label,
  value,
  options,
  onChange,
  portalContainer,
  disabled,
}: {
  label: string
  value: string
  options: string[]
  onChange: (v: string) => void
  portalContainer?: HTMLElement | null
  disabled?: boolean
}) {
  const id = useId()
  const match = options.find((o) => ownerKey(o) === ownerKey(value))
  const [typing, setTyping] = useState(() => !!value.trim() && !match)
  if (typing) {
    return <div className="mat-pic-other">
      <label className="mat-field">
        <span>{label}</span>
        {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- Chosen from the dropdown just now: the name is what comes next. */}
        <input autoFocus value={value} placeholder="Name" maxLength={MAX_SHORT_TEXT} disabled={disabled} onChange={(e) => onChange(e.target.value)}/>
      </label>
      {options.length > 0 && <button type="button" className="mat-pic-back" disabled={disabled} onClick={() => { setTyping(false); onChange(match ?? '') }}>Choose from list</button>}
    </div>
  }
  return <div className="mat-field">
    <label htmlFor={id}>{label}</label>
    <GlassSelect
      id={id}
      aria-label={label}
      value={match ?? ''}
      disabled={disabled}
      portalContainer={portalContainer}
      adornment={renderPicMark}
      onChange={(e) => {
        if (e.target.value === OTHER) { setTyping(true); onChange(''); return }
        onChange(e.target.value)
      }}
    >
      <option value="">Unassigned</option>
      {options.map((o) => <option key={o} value={o}>{o}</option>)}
      <option value={OTHER}>Someone else…</option>
    </GlassSelect>
  </div>
}
