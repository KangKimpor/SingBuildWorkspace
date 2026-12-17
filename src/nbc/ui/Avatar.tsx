import './ui.css'
import { handlerColor } from '../handlers'

/** The avatar beside a choice in a handler filter; an empty name is "All handlers" and gets a neutral group mark. */
export function HandlerMark({ name }: { name: string }) {
  return <span className="nbc-pick">{name ? <Avatar name={name}/> : <span className="nbc-av" aria-hidden="true" data-all>
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><circle cx="9" cy="8" r="3.5"/><path d="M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M16 4.8a3.5 3.5 0 010 6.4M18 14.8c1.8.8 3 2.5 3 5.2"/></svg>
  </span>}</span>
}

/** The blue dot for a handler who changed something this week (D-132); the words are for screen readers.
 *  `badge` pins the dot to the top-right corner of an avatar (the handler picker); otherwise it sits inline after a name. */
export function HandlerChanged({ badge = false }: { badge?: boolean }) {
  return <span className="nbc-handler-chg" data-badge={badge || undefined}><span className="sr-only">, changed this week</span></span>
}

/** The handler's initial on their own color. A shared label such as "Kheng, Sitha" shows the first handler. */
export function Avatar({ name, size }: { name: string; size?: 'md' | 'lg' }) {
  const first = name.split(',')[0]!.trim()
  return <span className="nbc-av" aria-hidden="true" data-size={size} data-initials={first.charAt(0).toUpperCase()} style={{ background: handlerColor(first) }}/>
}
