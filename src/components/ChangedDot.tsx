import './changed-dot.css'

let tipEl: HTMLSpanElement | null = null
let tipValEl: HTMLSpanElement | null = null
let activeDot: HTMLElement | null = null
let listenersInstalled = false

function hideTip() {
  if (tipEl?.parentNode) tipEl.parentNode.removeChild(tipEl)
  if (activeDot) {
    activeDot = null
    window.removeEventListener('scroll', hideTip, { capture: true })
  }
}

function showTip(dot: HTMLElement) {
  const previous = dot.dataset.prev
  if (!previous) return
  const rect = dot.getBoundingClientRect()
  const place = rect.top < 44 ? 'below' : 'above'
  const nearRight = window.innerWidth - rect.right < 96
  const left = nearRight ? rect.right : rect.left + rect.width / 2
  const top = place === 'above' ? rect.top - 4 : rect.bottom + 4

  if (!tipEl) {
    tipEl = document.createElement('span')
    tipEl.className = 'changed-tip'
    tipEl.setAttribute('role', 'tooltip')
    const label = document.createElement('span')
    label.className = 'changed-tip-label'
    label.textContent = 'Previous'
    tipValEl = document.createElement('span')
    tipValEl.className = 'changed-tip-val'
    tipEl.append(label, tipValEl)
  }

  tipEl.dataset.place = place
  tipEl.dataset.align = nearRight ? 'end' : 'center'
  tipEl.style.left = `${left}px`
  tipEl.style.top = `${top}px`
  tipValEl!.textContent = previous
  if (!tipEl.parentNode) document.body.appendChild(tipEl)

  if (!activeDot) {
    window.addEventListener('scroll', hideTip, { capture: true, passive: true })
  }
  activeDot = dot
}

function onEnter(event: Event) {
  const target = event.target instanceof Element ? event.target : null
  const dot = target?.closest<HTMLElement>('.changed-dot') ?? null
  if (dot && dot.dataset.prev && activeDot !== dot) {
    showTip(dot)
  }
}

function onLeave(event: Event) {
  if (!activeDot) return
  const target = event.target instanceof Element ? event.target : null
  if (target === activeDot || target?.closest('.changed-dot') === activeDot) {
    const related = (event as MouseEvent | FocusEvent).relatedTarget
    if (related instanceof Node && activeDot.contains(related)) return
    hideTip()
  }
}

function ensureDelegatedListeners() {
  if (listenersInstalled || typeof document === 'undefined') return
  listenersInstalled = true
  document.addEventListener('mouseover', onEnter)
  document.addEventListener('mouseenter', onEnter, true)
  document.addEventListener('focusin', onEnter)
  document.addEventListener('mouseout', onLeave)
  document.addEventListener('mouseleave', onLeave, true)
  document.addEventListener('focusout', onLeave)
}

const detachOnUnmount = (el: HTMLSpanElement | null) => {
  if (!el && activeDot && !activeDot.isConnected) hideTip()
}

/**
 * Corner indicator for cells changed this week.
 * Uses one module-level delegated tooltip host instead of per-dot hooks/listeners so 2,000-cell matrices stay fast.
 */
export function ChangedDot({ previous }: { previous?: string }) {
  if (previous) ensureDelegatedListeners()
  return (
    <span
      ref={previous ? detachOnUnmount : undefined}
      className="changed-dot"
      role="img"
      data-prev={previous}
      aria-label={previous ? `Changed this week, previous: ${previous}` : 'Changed this week'}
    />
  )
}
