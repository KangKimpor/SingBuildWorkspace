import './changed-dot.css'

let tipEl: HTMLSpanElement | null = null
let tipValEl: HTMLSpanElement | null = null
let activeDot: HTMLElement | null = null
let listenersInstalled = false
const TIP_ID = 'changed-dot-tip'

function hideTip() {
  if (tipEl?.parentNode) tipEl.parentNode.removeChild(tipEl)
  if (activeDot) {
    activeDot.removeAttribute('aria-describedby')
    activeDot = null
    window.removeEventListener('scroll', hideTip, { capture: true })
  }
}

function showTip(dot: HTMLElement) {
  const previous = dot.dataset.prev
  if (!previous) return
  if (activeDot && activeDot !== dot) activeDot.removeAttribute('aria-describedby')
  const rect = dot.getBoundingClientRect()
  const place = rect.top < 44 ? 'below' : 'above'
  const nearRight = window.innerWidth - rect.right < 96
  const left = nearRight ? rect.right : rect.left + rect.width / 2
  const top = place === 'above' ? rect.top - 4 : rect.bottom + 4

  if (!tipEl) {
    tipEl = document.createElement('span')
    tipEl.id = TIP_ID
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
  dot.setAttribute('aria-describedby', TIP_ID)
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

function onKeyDown(event: KeyboardEvent) {
  if (event.key === 'Escape' && activeDot) hideTip()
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
  document.addEventListener('keydown', onKeyDown)
}

const detachOnUnmount = (el: HTMLElement | null) => {
  if (!el && activeDot && !activeDot.isConnected) hideTip()
}

/**
 * Corner indicator for cells changed this week.
 * Uses one module-level delegated tooltip host instead of per-dot hooks/listeners so 2,000-cell matrices stay fast.
 */
export function ChangedDot({ previous }: { previous?: string }) {
  if (!previous) {
    return <span className="changed-dot" role="img" aria-label="Changed this week" />
  }
  ensureDelegatedListeners()
  return (
    <button
      type="button"
      ref={detachOnUnmount}
      className="changed-dot"
      data-prev={previous}
      aria-label={`Previous value: ${previous}, changed this week`}
      onClick={(event) => {
        event.stopPropagation()
        if (activeDot === event.currentTarget) hideTip()
        else showTip(event.currentTarget)
      }}
    />
  )
}
