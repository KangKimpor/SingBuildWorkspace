import './changed-dot.css'

let tipEl: HTMLSpanElement | null = null
let tipValEl: HTMLSpanElement | null = null
let tipMetaEl: HTMLSpanElement | null = null
let activeDot: HTMLElement | null = null
let listenersInstalled = false
let touchTapActive = false
const TIP_ID = 'changed-dot-tip'

function pointerTypeOf(event: Event): string | undefined {
  return 'pointerType' in event && typeof (event as PointerEvent).pointerType === 'string'
    ? (event as PointerEvent).pointerType
    : undefined
}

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
  const nearLeft = rect.left < 96
  const nearRight = !nearLeft && window.innerWidth - rect.right < 96
  const align = nearLeft ? 'start' : nearRight ? 'end' : 'center'
  const left = align === 'start' ? rect.left : align === 'end' ? rect.right : rect.left + rect.width / 2
  const top = place === 'above' ? rect.top - 4 : rect.bottom + 4

  if (!tipEl) {
    tipEl = document.createElement('span')
    tipEl.id = TIP_ID
    tipEl.className = 'changed-tip'
    tipEl.setAttribute('role', 'tooltip')
    const main = document.createElement('span')
    main.className = 'changed-tip-main'
    const label = document.createElement('span')
    label.className = 'changed-tip-label'
    label.textContent = 'Previous'
    tipValEl = document.createElement('span')
    tipValEl.className = 'changed-tip-val'
    main.append(label, tipValEl)
    tipMetaEl = document.createElement('span')
    tipMetaEl.className = 'changed-tip-meta'
    tipEl.append(main, tipMetaEl)
  }

  const meta = [dot.dataset.who, dot.dataset.when].filter(Boolean).join(' · ')
  tipEl.dataset.place = place
  tipEl.dataset.align = align
  tipEl.style.left = `${left}px`
  tipEl.style.top = `${top}px`
  tipValEl!.textContent = previous
  tipMetaEl!.textContent = meta
  tipMetaEl!.hidden = !meta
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

function onPointerOver(event: Event) {
  if (pointerTypeOf(event) !== 'mouse') return
  touchTapActive = false
  onEnter(event)
}

function onMouseOver(event: Event) {
  if (touchTapActive) return
  onEnter(event)
}

function onFocusIn(event: Event) {
  if (touchTapActive) return
  onEnter(event)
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

function onPointerLeave(event: Event) {
  if (pointerTypeOf(event) !== 'mouse') return
  onLeave(event)
}

function onMouseLeave(event: Event) {
  if (touchTapActive) return
  onLeave(event)
}

function onKeyDown(event: KeyboardEvent) {
  touchTapActive = false
  if (event.key === 'Escape' && activeDot) hideTip()
}

function onPointerDown(event: Event) {
  const pt = pointerTypeOf(event)
  if (pt === 'mouse') touchTapActive = false
  else if (pt !== undefined) touchTapActive = true

  if (!activeDot) return
  const target = event.target instanceof Element ? event.target : null
  if (target && (target === activeDot || activeDot.contains(target) || target.closest('.changed-dot') === activeDot)) return
  hideTip()
}

function onTouchStart() {
  touchTapActive = true
}

function onPointerCancel() {
  touchTapActive = false
}

function onDocumentClick() {
  touchTapActive = false
}

function ensureDelegatedListeners() {
  if (listenersInstalled || typeof document === 'undefined') return
  listenersInstalled = true
  document.addEventListener('pointerover', onPointerOver)
  document.addEventListener('pointerenter', onPointerOver, true)
  document.addEventListener('mouseover', onMouseOver)
  document.addEventListener('mouseenter', onMouseOver, true)
  document.addEventListener('focusin', onFocusIn)
  document.addEventListener('pointerout', onPointerLeave)
  document.addEventListener('pointerleave', onPointerLeave, true)
  document.addEventListener('mouseout', onMouseLeave)
  document.addEventListener('mouseleave', onMouseLeave, true)
  document.addEventListener('focusout', onLeave)
  document.addEventListener('keydown', onKeyDown)
  document.addEventListener('pointerdown', onPointerDown, true)
  document.addEventListener('touchstart', onTouchStart, { capture: true, passive: true })
  document.addEventListener('pointercancel', onPointerCancel, true)
  document.addEventListener('click', onDocumentClick)
}

const detachOnUnmount = (el: HTMLElement | null) => {
  if (!el && activeDot && !activeDot.isConnected) {
    touchTapActive = false
    hideTip()
  }
}

export interface ChangedDotProps {
  previous?: string
  who?: string
  when?: string
}

const CHANGED_AT_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Phnom_Penh',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

/** Formats an ISO timestamp for the ChangedDot popover, returning undefined if absent or invalid. */
export function formatChangedWhen(iso: string | null | undefined): string | undefined {
  if (!iso) return undefined
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return undefined
  return CHANGED_AT_FMT.format(new Date(ms))
}

/**
 * Top-left filled Apple blue dot for cells changed this week.
 * Uses one module-level delegated tooltip host instead of per-dot hooks/listeners so 2,000-cell matrices stay fast.
 */
export function ChangedDot({ previous, who, when }: ChangedDotProps) {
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
      data-who={who || undefined}
      data-when={when || undefined}
      aria-label={`Previous value: ${previous}, changed this week`}
      onClick={(event) => {
        event.stopPropagation()
        touchTapActive = false
        if (activeDot === event.currentTarget) hideTip()
        else showTip(event.currentTarget)
      }}
    />
  )
}
