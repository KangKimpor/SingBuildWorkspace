import './siteWeekDial.css'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { Plus, Trash2 } from '@/components/icons'
import { percent } from '@/nbc/format'
import { weekLabel } from '@/nbc/submissions'
import { calcManpower, calcOverall } from './calc'
import { prefersReducedMotion, project, rubber, Spring } from './liquidSpring'
import type { SiteTracker, SiteWeek } from './types'

const BW = 104
const GAP = 14
const PITCH = BW + GAP
const LENS_W = BW + 22
const LENS_H = 172
const LENS_R = 28

interface LensMapData {
  dataUrl: string
  width: number
  height: number
}

let cachedLensMap: LensMapData | null | undefined

type NavigatorWithUAData = Navigator & {
  userAgentData?: { brands?: Array<{ brand: string }> }
}

/** Generates the convex droplet displacement map once on Chromium (skipped elsewhere & in jsdom). */
function getLensDisplacementMap(): LensMapData | null {
  if (cachedLensMap !== undefined) return cachedLensMap
  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof navigator === 'undefined') {
    cachedLensMap = null
    return null
  }
  const chromium = Boolean(
    (navigator as NavigatorWithUAData).userAgentData?.brands?.some((b) => /Chromium/.test(b.brand)),
  )
  if (!chromium || prefersReducedMotion()) {
    cachedLensMap = null
    return null
  }
  try {
    const c = document.createElement('canvas')
    c.width = LENS_W
    c.height = LENS_H
    const ctx = c.getContext('2d')
    if (!ctx) {
      cachedLensMap = null
      return null
    }
    const img = ctx.createImageData(LENS_W, LENS_H)
    for (let y = 0; y < LENS_H; y++) {
      for (let x = 0; x < LENS_W; x++) {
        // Distance to the rounded-rect edge -> bend rises steeply only in the outer rim (squircle bezel)
        const qx = Math.max(Math.abs(x - LENS_W / 2) - (LENS_W / 2 - LENS_R), 0)
        const qy = Math.max(Math.abs(y - LENS_H / 2) - (LENS_H / 2 - LENS_R), 0)
        const inside = Math.min(LENS_W / 2 - Math.abs(x - LENS_W / 2), LENS_H / 2 - Math.abs(y - LENS_H / 2))
        const edge = Math.max(0, 1 - Math.min(inside, LENS_R - Math.hypot(qx, qy) + LENS_R) / 16)
        const k = edge ** 2.2
        const nx = (x - LENS_W / 2) / (LENS_W / 2)
        const ny = (y - LENS_H / 2) / (LENS_H / 2)
        const idx = (y * LENS_W + x) * 4
        img.data[idx] = 128 - nx * k * 127
        img.data[idx + 1] = 128 - ny * k * 127
        img.data[idx + 2] = 128
        img.data[idx + 3] = 255
      }
    }
    ctx.putImageData(img, 0, 0)
    cachedLensMap = { dataUrl: c.toDataURL(), width: LENS_W, height: LENS_H }
  } catch {
    cachedLensMap = null
  }
  return cachedLensMap
}

export interface WeekDialStat {
  label: string
  value: string
}

export interface WeekDialItem {
  weekStart: string
  reportNo: string
  actual: number
  stats?: readonly WeekDialStat[]
}

export interface WeekDialStartNext {
  weekStart: string
  reportNo: string
  starting: boolean
  hasNewerCalendarWeek: boolean
  latestReportNo: string
  onStart: () => void
}

export interface WeekDialProps {
  /** Reporting weeks sorted oldest -> newest. */
  weeks: readonly WeekDialItem[]
  activeWeekStart: string
  /** Overrides the active week's ring % so callers can skip computing every week while closed. */
  activeActual?: number
  /** Lazy detail lookup called only when the dial is open / mounted. */
  getWeekDetail?: (weekStart: string, index: number) => { actual?: number; stats?: readonly WeekDialStat[] } | undefined
  phone: boolean
  onChoose: (weekStart: string) => void
  /** Optional trailing dashed "Start next week" bead (Chamkarmon only). */
  startNext?: WeekDialStartNext
  /** Optional delete button in the focus strip (Chamkarmon only). */
  onDelete?: (weekStart: string) => void
  /** Screen-reader label prefix inside the capsule button. */
  srPrefix?: string
  /** Short explanation under the dial title. */
  description?: string
  /** Pill text on the active bead. */
  activeTag?: string
  /** Disabled commit button label when the active bead is focused. */
  activeButtonLabel?: string
  /** Verb before the report number on the commit button (e.g. "Edit" or "View"). */
  chooseVerb?: string
  /** Flag shown on the capsule when viewing a past week. */
  pastFlag?: string
}

type DialItem =
  | {
      kind: 'week'
      id: string
      weekStart: string
      reportNo: string
      range: string
      actual: number
      stats: readonly WeekDialStat[]
      isLatest: boolean
      isActive: boolean
    }
  | {
      kind: 'ghost'
      id: 'next'
      weekStart: string
      reportNo: string
      range: string
    }

export function WeekDial({
  weeks,
  activeWeekStart,
  activeActual: activeActualProp,
  getWeekDetail,
  phone,
  onChoose,
  startNext,
  onDelete,
  srPrefix = 'Editing week',
  description = 'Every change you make saves to the week you choose here.',
  activeTag = 'Editing',
  activeButtonLabel = 'Editing this week',
  chooseVerb = 'Edit',
  pastFlag = 'Past week',
}: WeekDialProps) {
  const uid = useId()
  const listboxId = `swd-rail-${uid}`

  const [open, setOpen] = useState(false)
  const [mounted, setMounted] = useState(false)
  const [refractReady, setRefractReady] = useState(false)

  const activeIndex = useMemo(
    () => Math.max(0, weeks.findIndex((w) => w.weekStart === activeWeekStart)),
    [weeks, activeWeekStart],
  )
  const activeWeek = weeks[activeIndex] ?? weeks[0]!
  const latestIndex = weeks.length - 1
  const isPastWeek = latestIndex >= 0 && activeIndex !== latestIndex
  const activeRange = useMemo(() => weekLabel(activeWeek.weekStart), [activeWeek.weekStart])
  const activeActual = activeActualProp ?? activeWeek.actual

  // Per-week details are computed ONLY while the dial is open / mounted.
  const items = useMemo<DialItem[]>(() => {
    if (!mounted) return []
    const list: DialItem[] = weeks.map((w, i) => {
      const detail = getWeekDetail?.(w.weekStart, i)
      const actual = detail?.actual ?? w.actual
      const stats = detail?.stats ?? w.stats ?? []
      return {
        kind: 'week',
        id: w.weekStart,
        weekStart: w.weekStart,
        reportNo: w.reportNo,
        range: weekLabel(w.weekStart),
        actual,
        stats,
        isLatest: i === latestIndex,
        isActive: i === activeIndex,
      }
    })
    if (startNext) {
      list.push({
        kind: 'ghost',
        id: 'next',
        weekStart: startNext.weekStart,
        reportNo: startNext.reportNo,
        range: weekLabel(startNext.weekStart),
      })
    }
    return list
  }, [mounted, weeks, getWeekDetail, latestIndex, activeIndex, startNext])

  const [focusIdx, setFocusIdx] = useState(activeIndex)
  const focusIdxRef = useRef(activeIndex)
  const itemsRef = useRef(items)
  useLayoutEffect(() => {
    itemsRef.current = items
  }, [items])

  // DOM refs
  const capsuleRef = useRef<HTMLButtonElement | null>(null)
  const dialRef = useRef<HTMLElement | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const railRef = useRef<HTMLDivElement | null>(null)
  const lensRef = useRef<HTMLDivElement | null>(null)
  const scrubRef = useRef<HTMLDivElement | null>(null)
  const scrubFillRef = useRef<HTMLDivElement | null>(null)
  const knobRef = useRef<HTMLDivElement | null>(null)
  const feImageRef = useRef<SVGFEImageElement | null>(null)

  // Cached layout measurements (avoid per-frame clientWidth / getBoundingClientRect reads).
  const wrapWidthRef = useRef(0)
  const scrubWidthRef = useRef(0)
  const scrubLeftRef = useRef(0)
  const lastToneRef = useRef('')
  const beadStateRef = useRef<Array<{ s: string; o: string }>>([])

  // Physics refs — shorter, stiffer Apple springs for crisp, fast response.
  const railXRef = useRef(new Spring(0, { damping: 1, response: 0.24 }))
  const lensSXRef = useRef(new Spring(1, { damping: 0.78, response: 0.16 }))
  const openSRef = useRef(new Spring(0, { damping: 1, response: 0.18 }))
  const railRafRef = useRef(0)
  const railLastRef = useRef(0)
  const openRafRef = useRef(0)
  const railMovingRef = useRef(false)
  const openAnimatingRef = useRef(false)
  const glowRafMapRef = useRef(new WeakMap<HTMLElement, number>())

  // Drag / scrub state refs
  const pointerDownRef = useRef(false)
  const draggingRef = useRef(false)
  const movedRef = useRef(false)
  const suppressClickRef = useRef(false)
  const activePointerIdRef = useRef<number | null>(null)
  const grabXRef = useRef(0)
  const startXRef = useRef(0)
  const histRef = useRef<Array<{ x: number; t: number }>>([])
  const scrubbingRef = useRef(false)
  const keyboardLockedRef = useRef(false)

  const syncMovingAttr = useCallback(() => {
    const dial = dialRef.current
    if (!dial) return
    if (railMovingRef.current || openAnimatingRef.current) {
      if (dial.dataset.moving !== 'true') dial.dataset.moving = 'true'
    } else if (dial.dataset.moving) {
      delete dial.dataset.moving
    }
    if (openAnimatingRef.current) {
      if (dial.dataset.animating !== 'true') dial.dataset.animating = 'true'
    } else if (dial.dataset.animating) {
      delete dial.dataset.animating
    }
  }, [])

  const measureGeometry = useCallback(() => {
    wrapWidthRef.current = wrapRef.current?.clientWidth ?? 0
    if (scrubRef.current) {
      scrubWidthRef.current = scrubRef.current.clientWidth
    }
  }, [])

  // Geometry helpers reading cached width (all zero-width safe for jsdom).
  const getCenter = useCallback(() => wrapWidthRef.current / 2, [])

  const xFor = useCallback(
    (index: number) => getCenter() - (index * PITCH + BW / 2),
    [getCenter],
  )

  const getBounds = useCallback(() => {
    const count = itemsRef.current.length
    const maxX = xFor(0)
    const minX = xFor(Math.max(0, count - 1))
    return { minX, maxX }
  }, [xFor])

  const indexAt = useCallback(
    (x: number) => {
      const count = itemsRef.current.length
      if (count <= 1) return 0
      const raw = Math.round((getCenter() - BW / 2 - x) / PITCH)
      return Math.max(0, Math.min(count - 1, raw))
    },
    [getCenter],
  )

  const renderRail = useCallback(() => {
    const rail = railRef.current
    const lens = lensRef.current
    const dial = dialRef.current
    if (!rail) return

    const railX = railXRef.current
    const lensSX = lensSXRef.current
    const x = railX.x
    rail.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0)`

    const c = getCenter()
    const children = rail.children
    const cache = beadStateRef.current
    for (let i = 0; i < children.length; i++) {
      const b = children[i] as HTMLElement
      const d = Math.abs(i * PITCH + BW / 2 + x - c) / PITCH
      const t = Math.max(0, 1 - d)
      const s = (0.86 + 0.2 * t).toFixed(3)
      const o = (0.55 + 0.45 * Math.max(t, 1 - Math.min(d, 2) / 2)).toFixed(3)
      const prev = cache[i]
      if (!prev || prev.s !== s) b.style.setProperty('--s', s)
      if (!prev || prev.o !== o) b.style.setProperty('--o', o)
      if (prev) {
        prev.s = s
        prev.o = o
      } else {
        cache[i] = { s, o }
      }
    }

    const stretch = Math.min(Math.abs(railX.v) / 6000, 0.12)
    lensSX.target = 1 + stretch
    if (lens) {
      const sx = lensSX.x
      lens.style.transform = `scaleX(${sx.toFixed(4)}) scaleY(${(1 - (sx - 1) * 0.45).toFixed(4)})`
    }

    const currentItems = itemsRef.current
    const visualIdx = keyboardLockedRef.current ? focusIdxRef.current : indexAt(x)
    const focused = currentItems[visualIdx]
    const tone = focused && focused.kind === 'week' && !focused.isLatest ? 'past' : ''
    if (tone !== lastToneRef.current) {
      lastToneRef.current = tone
      if (lens) {
        if (tone) lens.dataset.tone = tone
        else delete lens.dataset.tone
      }
      if (dial) {
        if (tone) dial.dataset.tone = tone
        else delete dial.dataset.tone
      }
    }

    const { minX, maxX } = getBounds()
    const span = maxX - minX
    const frac = span > 0 ? Math.max(0, Math.min(1, (maxX - x) / span)) : 0
    if (knobRef.current) {
      knobRef.current.style.transform = `translate3d(${(frac * scrubWidthRef.current).toFixed(2)}px, 0, 0)`
    }
    if (scrubFillRef.current) {
      scrubFillRef.current.style.transform = `scaleX(${frac.toFixed(4)})`
    }

    if (!keyboardLockedRef.current) {
      const idx = indexAt(x)
      if (idx !== focusIdxRef.current) {
        focusIdxRef.current = idx
        setFocusIdx(idx)
        if (draggingRef.current && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(4)
        }
      }
    }
  }, [getBounds, getCenter, indexAt])

  const kickRail = useCallback(() => {
    if (railRafRef.current) return
    railMovingRef.current = true
    syncMovingAttr()
    const loop = (t: number) => {
      const dt = Math.min(0.05, (t - (railLastRef.current || t)) / 1000)
      railLastRef.current = t
      if (!draggingRef.current) railXRef.current.step(dt)
      lensSXRef.current.step(dt)
      renderRail()
      const railDone = railXRef.current.isSettled(0.15, 1.5)
      const lensDone = lensSXRef.current.isSettled(0.002, 0.02)
      if (draggingRef.current || scrubbingRef.current || !railDone || !lensDone) {
        railRafRef.current = requestAnimationFrame(loop)
      } else {
        railXRef.current.x = railXRef.current.target
        railXRef.current.v = 0
        lensSXRef.current.x = lensSXRef.current.target
        lensSXRef.current.v = 0
        renderRail()
        railRafRef.current = 0
        railLastRef.current = 0
        railMovingRef.current = false
        syncMovingAttr()
      }
    }
    railRafRef.current = requestAnimationFrame(loop)
  }, [renderRail, syncMovingAttr])

  const glideTo = useCallback(
    (index: number, velocity = railXRef.current.v) => {
      const count = itemsRef.current.length
      if (count === 0) return
      const clamped = Math.max(0, Math.min(count - 1, index))
      const target = xFor(clamped)
      railXRef.current.target = target
      railXRef.current.v = velocity
      if (prefersReducedMotion()) {
        railXRef.current.x = target
        railXRef.current.v = 0
        renderRail()
        return
      }
      kickRail()
    },
    [kickRail, renderRail, xFor],
  )

  const positionDesktopDial = useCallback(() => {
    const dial = dialRef.current
    const cap = capsuleRef.current
    if (!dial || !cap || phone) return
    const capRect = cap.getBoundingClientRect()
    const vw = typeof window !== 'undefined' ? window.innerWidth : 0
    if (capRect.width <= 0 || vw <= 0) return
    const dialW = Math.min(760, vw - 32)
    // Align right edge to capsule by default, shifting right only if needed to avoid clipping left viewport edge.
    let shiftRight = 0
    const defaultLeft = capRect.right - dialW
    if (defaultLeft < 16) {
      shiftRight = Math.min(16 - defaultLeft, Math.max(0, vw - 16 - capRect.right))
    }
    dial.style.right = `${-Math.round(shiftRight)}px`
    const dialLeft = capRect.right + shiftRight - dialW
    const originX = Math.max(24, Math.min(dialW - 24, capRect.left + capRect.width / 2 - dialLeft))
    dial.style.transformOrigin = `${Math.round(originX)}px -12px`
  }, [phone])

  const openDial = useCallback(() => {
    if (open) return
    keyboardLockedRef.current = false
    focusIdxRef.current = activeIndex
    setFocusIdx(activeIndex)
    beadStateRef.current = []
    lastToneRef.current = ''
    setMounted(true)
    setOpen(true)
  }, [activeIndex, open])

  const closeDial = useCallback((refocus = true) => {
    setOpen(false)
    if (refocus) {
      capsuleRef.current?.focus({ preventScroll: true })
    }
    if (prefersReducedMotion()) {
      openSRef.current.x = 0
      openSRef.current.target = 0
      openSRef.current.v = 0
      openAnimatingRef.current = false
      setMounted(false)
    }
  }, [])

  // Materialize spring (transform + opacity ONLY — no per-frame blur filter).
  useLayoutEffect(() => {
    if (!mounted) return
    const dial = dialRef.current
    if (!dial) return

    const to = open ? 1 : 0
    const reduced = prefersReducedMotion()
    const openS = openSRef.current
    openS.set(1, open ? 0.18 : 0.14)
    openS.target = to

    if (open) {
      positionDesktopDial()
      measureGeometry()
      // Snap rail to active week cleanly when opening from closed.
      const startX = xFor(activeIndex)
      railXRef.current.x = startX
      railXRef.current.target = startX
      railXRef.current.v = 0
      lensSXRef.current.x = 1
      lensSXRef.current.target = 1
      lensSXRef.current.v = 0
      focusIdxRef.current = activeIndex
      setFocusIdx(activeIndex)
      beadStateRef.current = []
      lastToneRef.current = ''
      renderRail()
      railRef.current?.focus({ preventScroll: true })
    }

    cancelAnimationFrame(openRafRef.current)
    openRafRef.current = 0

    if (reduced) {
      openS.x = to
      openS.v = 0
      openAnimatingRef.current = false
      syncMovingAttr()
      dial.style.opacity = String(to)
      dial.style.transform = ''
      if (to === 0) setMounted(false)
      return
    }

    openAnimatingRef.current = true
    syncMovingAttr()

    let lastT = 0
    const applyFrame = () => {
      const p = Math.max(0, Math.min(1.01, openS.x))
      dial.style.opacity = String(Math.min(1, p * 1.35))
      const yOffset = phone ? (1 - p) * 18 : (1 - p) * -8
      const scale = phone ? 0.97 + 0.03 * p : 0.95 + 0.05 * p
      dial.style.transform = `translate3d(0, ${yOffset.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`
    }

    applyFrame()
    const tick = (t: number) => {
      const dt = Math.min(0.05, (t - (lastT || t)) / 1000)
      lastT = t
      openS.step(dt)
      applyFrame()
      if (!openS.isSettled(0.004, 0.04)) {
        openRafRef.current = requestAnimationFrame(tick)
      } else {
        openRafRef.current = 0
        openS.x = to
        openS.v = 0
        openAnimatingRef.current = false
        syncMovingAttr()
        if (to === 1) {
          dial.style.opacity = '1'
          dial.style.transform = ''
        } else {
          setMounted(false)
        }
      }
    }
    openRafRef.current = requestAnimationFrame(tick)

    return () => {
      cancelAnimationFrame(openRafRef.current)
      openRafRef.current = 0
    }
  }, [activeIndex, measureGeometry, mounted, open, phone, positionDesktopDial, renderRail, syncMovingAttr, xFor])

  // Populate Chromium SVG lens displacement map when mounted (desktop only; phone uses crisp frosted surface).
  useEffect(() => {
    if (!mounted || phone) {
      setRefractReady(false)
      return
    }
    const map = getLensDisplacementMap()
    const feImage = feImageRef.current
    if (!map || !feImage) {
      setRefractReady(false)
      return
    }
    feImage.setAttribute('href', map.dataUrl)
    feImage.setAttribute('width', String(map.width))
    feImage.setAttribute('height', String(map.height))
    setRefractReady(true)
  }, [mounted, phone])

  // Outside pointer-down, Escape, and resize while open
  useEffect(() => {
    if (!open) return
    const onDocPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null
      if (!target) return
      if (dialRef.current?.contains(target) || capsuleRef.current?.contains(target)) return
      closeDial(false)
    }
    const onDocKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        closeDial(true)
      }
    }
    const onResize = () => {
      positionDesktopDial()
      measureGeometry()
      glideTo(focusIdxRef.current, 0)
    }
    document.addEventListener('pointerdown', onDocPointerDown)
    document.addEventListener('keydown', onDocKeyDown)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('pointerdown', onDocPointerDown)
      document.removeEventListener('keydown', onDocKeyDown)
      window.removeEventListener('resize', onResize)
    }
  }, [closeDial, glideTo, measureGeometry, open, positionDesktopDial])

  // Keep cached dimensions in sync if dial resizes without a window resize event.
  useEffect(() => {
    if (!mounted || typeof ResizeObserver === 'undefined') return
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      measureGeometry()
      renderRail()
    })
    ro.observe(el)
    if (scrubRef.current) ro.observe(scrubRef.current)
    return () => ro.disconnect()
  }, [measureGeometry, mounted, renderRail])

  // Cancel animation frames on unmount
  useEffect(() => () => {
    cancelAnimationFrame(railRafRef.current)
    cancelAnimationFrame(openRafRef.current)
  }, [])

  // Pointer-reactive aurora + sheen (fine mouse pointers only, rAF-throttled)
  const handleGlassPointerMove = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    if (e.pointerType !== 'mouse' || prefersReducedMotion()) return
    const el = e.currentTarget
    const clientX = e.clientX
    const clientY = e.clientY
    const prev = glowRafMapRef.current.get(el)
    if (prev) cancelAnimationFrame(prev)
    const id = requestAnimationFrame(() => {
      const r = el.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) return
      const x = clientX - r.left
      const y = clientY - r.top
      el.style.setProperty('--mx', `${x}px`)
      el.style.setProperty('--my', `${y}px`)
      el.style.setProperty('--mx-ax', `${40 + (x / r.width) * 40}%`)
      el.style.setProperty('--mx-ay', `${40 + (y / r.height) * 40}%`)
    })
    glowRafMapRef.current.set(el, id)
  }, [])

  // Synchronous commit: calls parent's onChoose or startNext.onStart immediately
  const chooseItem = useCallback(
    (index: number) => {
      const item = itemsRef.current[index]
      if (!item) return
      if (item.kind === 'ghost') {
        if (!startNext || startNext.starting) return
        closeDial(true)
        startNext.onStart()
        return
      }
      closeDial(true)
      if (!item.isActive) {
        onChoose(item.weekStart)
      }
    },
    [closeDial, onChoose, startNext],
  )

  // Rail drag + flick with 6px hysteresis and velocity handoff
  const handleRailPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return
    pointerDownRef.current = true
    draggingRef.current = false
    movedRef.current = false
    activePointerIdRef.current = e.pointerId
    grabXRef.current = e.clientX
    startXRef.current = railXRef.current.x
    railXRef.current.v = 0
    histRef.current = [{ x: e.clientX, t: e.timeStamp }]
    keyboardLockedRef.current = false
  }

  const handleRailPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointerDownRef.current || activePointerIdRef.current !== e.pointerId) return
    const dx = e.clientX - grabXRef.current
    if (!movedRef.current && Math.abs(dx) > 6) {
      movedRef.current = true
      draggingRef.current = true
      wrapRef.current?.classList.add('is-dragging')
      try {
        wrapRef.current?.setPointerCapture?.(e.pointerId)
      } catch {
        // Ignore capture errors in synthetic/test environments.
      }
      kickRail()
    }
    if (!draggingRef.current) return

    const { minX, maxX } = getBounds()
    const dim = Math.max(1, wrapWidthRef.current || 760)
    let x = startXRef.current + dx
    if (x > maxX) x = maxX + rubber(x - maxX, dim)
    if (x < minX) x = minX - rubber(minX - x, dim)
    railXRef.current.x = x
    railXRef.current.target = x

    const hist = histRef.current
    hist.push({ x: e.clientX, t: e.timeStamp })
    if (hist.length > 6) hist.shift()
    const first = hist[0]
    const last = hist[hist.length - 1]
    railXRef.current.v = first && last && last.t > first.t ? ((last.x - first.x) / (last.t - first.t)) * 1000 : 0
    renderRail()
  }

  const finishRailPointer = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointerDownRef.current || activePointerIdRef.current !== e.pointerId) return
    pointerDownRef.current = false
    activePointerIdRef.current = null
    const wasDragging = draggingRef.current
    draggingRef.current = false
    wrapRef.current?.classList.remove('is-dragging')

    if (!wasDragging) {
      const target = e.target as HTMLElement | null
      if (!target?.closest('.swd-bead')) {
        glideTo(indexAt(railXRef.current.x), 0)
      }
      return
    }

    // Suppress any stray click event synthesized after a drag release.
    suppressClickRef.current = true
    window.setTimeout(() => {
      suppressClickRef.current = false
    }, 0)

    const v = railXRef.current.v
    const projectedIdx = indexAt(railXRef.current.x + project(v))
    glideTo(projectedIdx, v)
  }

  // Scrubber 1:1 interaction using cached rect from pointerdown (no per-move layout read).
  const scrubToClientX = (clientX: number) => {
    const w = scrubWidthRef.current
    if (w <= 0) return
    const f = Math.max(0, Math.min(1, (clientX - scrubLeftRef.current) / w))
    const { minX, maxX } = getBounds()
    keyboardLockedRef.current = false
    railXRef.current.target = maxX - f * (maxX - minX)
    railXRef.current.v = 0
    kickRail()
  }

  const handleScrubPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    scrubbingRef.current = true
    const r = e.currentTarget.getBoundingClientRect()
    scrubLeftRef.current = r.left
    scrubWidthRef.current = r.width
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId)
    } catch {
      // Ignore synthetic environments.
    }
    scrubToClientX(e.clientX)
  }

  const handleScrubPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return
    scrubToClientX(e.clientX)
  }

  const handleScrubPointerUp = () => {
    if (!scrubbingRef.current) return
    scrubbingRef.current = false
    glideTo(indexAt(railXRef.current.x), 0)
  }

  // Keyboard navigation on capsule & listbox
  const handleCapsuleKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      if (!open) openDial()
      else railRef.current?.focus({ preventScroll: true })
    } else if (e.key === 'Escape' && open) {
      e.preventDefault()
      closeDial(true)
    }
  }

  const moveFocusByKeyboard = (nextIdx: number) => {
    const count = itemsRef.current.length
    if (count === 0) return
    const clamped = Math.max(0, Math.min(count - 1, nextIdx))
    keyboardLockedRef.current = true
    focusIdxRef.current = clamped
    setFocusIdx(clamped)
    glideTo(clamped, 0)
  }

  const handleRailKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const k = e.key
    if (k === 'ArrowRight' || k === 'ArrowDown') {
      e.preventDefault()
      moveFocusByKeyboard(focusIdxRef.current + 1)
    } else if (k === 'ArrowLeft' || k === 'ArrowUp') {
      e.preventDefault()
      moveFocusByKeyboard(focusIdxRef.current - 1)
    } else if (k === 'Home') {
      e.preventDefault()
      moveFocusByKeyboard(0)
    } else if (k === 'End') {
      e.preventDefault()
      moveFocusByKeyboard(itemsRef.current.length - 1)
    } else if (k === 'Enter' || k === ' ') {
      e.preventDefault()
      chooseItem(focusIdxRef.current)
    } else if (k === 'Escape') {
      e.preventDefault()
      closeDial(true)
    }
  }

  const focusedItem = items[focusIdx] ?? items[activeIndex] ?? items[0]
  const canDeleteWeek = Boolean(onDelete) && weeks.length > 1
  const dialTone = focusedItem && focusedItem.kind === 'week' && !focusedItem.isLatest ? 'past' : undefined

  return (
    <div className="swd-root" data-phone={phone ? 'true' : undefined}>
      {/* Hidden SVG filter for Chromium convex droplet refraction (desktop only) */}
      {mounted && !phone && (
        <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true">
          <filter id="swd-lg-lens" x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
            <feImage ref={feImageRef} result="map" preserveAspectRatio="none" />
            <feDisplacementMap in="SourceGraphic" in2="map" scale={38} xChannelSelector="R" yChannelSelector="G" />
          </filter>
        </svg>
      )}

      {/* Trigger: single-line Liquid Glass Week Capsule */}
      <button
        ref={capsuleRef}
        type="button"
        className="swd-lg swd-capsule"
        data-tone={isPastWeek ? 'past' : undefined}
        role="combobox"
        aria-label="Select reporting week"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        title={`${activeWeek.reportNo} · ${activeRange} · ${percent(activeActual)} actual`}
        onClick={() => (open ? closeDial(true) : openDial())}
        onKeyDown={handleCapsuleKeyDown}
        onPointerMove={handleGlassPointerMove}
      >
        <span className="swd-aurora" aria-hidden="true" />
        <span className="sr-only">{srPrefix}</span>
        <span className="swd-ring-wrap" aria-hidden="true">
          <span
            className="swd-ring"
            style={{ '--p': (activeActual * 100).toFixed(1), '--size': '22px', '--w': '2.5px' } as CSSProperties}
          />
        </span>
        <span className="swd-value">
          <span className="swd-wk-code">{activeWeek.reportNo}</span>
          <span className="swd-range">
            <span className="swd-sep"> · </span>
            {activeRange}
          </span>
        </span>
        {isPastWeek && <span className="swd-flag">{pastFlag}</span>}
        {startNext?.hasNewerCalendarWeek && (
          <span className="swd-new-dot" title="A newer calendar week can be started" />
        )}
        <span className="swd-chev" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 16 16">
            <path
              d="M4 6l4 4 4-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      </button>

      {/* Phone backdrop scrim */}
      {mounted && phone && (
        <div
          className="swd-scrim"
          data-open={open ? 'true' : 'false'}
          aria-hidden="true"
          onClick={() => closeDial(false)}
        />
      )}

      {/* Dial popover (desktop) / bottom sheet (phone) */}
      {mounted && (
        <section
          ref={dialRef}
          className="swd-lg swd-dial"
          data-phone={phone ? 'true' : undefined}
          data-tone={dialTone}
          data-refract={refractReady ? 'true' : undefined}
          data-closing={!open ? 'true' : undefined}
          aria-label="Choose reporting week"
          aria-hidden={!open || undefined}
          onPointerMove={handleGlassPointerMove}
        >
          <span className="swd-aurora" aria-hidden="true" />
          {phone && <span className="swd-grabber" aria-hidden="true" />}

          <div className="swd-dial-head">
            <div>
              <h2>Reporting weeks</h2>
              <p>{description}</p>
            </div>
            <div className="swd-legend" aria-hidden="true">
              <span>
                <i style={{ background: '#0a84ff' }} />
                Latest
              </span>
              <span>
                <i style={{ background: '#ff9f0a' }} />
                Past
              </span>
              {startNext && (
                <span>
                  <i style={{ background: '#34c759' }} />
                  Start next
                </span>
              )}
            </div>
          </div>

          <div
            ref={wrapRef}
            className="swd-rail-wrap"
            onPointerDown={handleRailPointerDown}
            onPointerMove={handleRailPointerMove}
            onPointerUp={finishRailPointer}
            onPointerCancel={finishRailPointer}
          >
            <div
              ref={railRef}
              id={listboxId}
              className="swd-rail"
              role="listbox"
              aria-label="Reporting weeks"
              aria-activedescendant={items.length > 0 ? `${listboxId}-opt-${focusIdx}` : undefined}
              tabIndex={0}
              onKeyDown={handleRailKeyDown}
            >
              {items.map((item, i) =>
                item.kind === 'ghost' ? (
                  <button
                    key={item.id}
                    id={`${listboxId}-opt-${i}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={false}
                    aria-label={`Start ${item.reportNo} · ${item.range}`}
                    disabled={startNext?.starting}
                    className="swd-bead swd-bead-ghost"
                    onClick={() => {
                      if (suppressClickRef.current) return
                      chooseItem(i)
                    }}
                  >
                    <span className="swd-plus" aria-hidden="true">
                      <Plus size={18} strokeWidth={2.25} aria-hidden="true" />
                    </span>
                    <span className="swd-wk">Start {item.reportNo}</span>
                    <span className="swd-dates">{item.range}</span>
                  </button>
                ) : (
                  <button
                    key={item.id}
                    id={`${listboxId}-opt-${i}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={item.isActive}
                    aria-label={`${item.reportNo} · ${item.range} · ${percent(item.actual)} actual`}
                    data-tone={item.isLatest ? undefined : 'past'}
                    className="swd-lg swd-bead"
                    onPointerMove={handleGlassPointerMove}
                    onClick={() => {
                      if (suppressClickRef.current) return
                      chooseItem(i)
                    }}
                  >
                    <span className="swd-aurora" aria-hidden="true" />
                    <span className="swd-wk">{item.reportNo}</span>
                    <span className="swd-dates">{item.range}</span>
                    <span className="swd-ring-wrap" aria-hidden="true">
                      <span
                        className="swd-ring"
                        style={{ '--p': (item.actual * 100).toFixed(1) } as CSSProperties}
                      />
                      <b>{(item.actual * 100).toFixed(1)}</b>
                    </span>
                    <span className="swd-tag">
                      {item.isActive ? activeTag : item.isLatest ? 'Latest' : 'Past'}
                    </span>
                  </button>
                ),
              )}
            </div>
            <div ref={lensRef} className="swd-lens" data-tone={dialTone} aria-hidden="true" />
          </div>

          <div
            ref={scrubRef}
            className="swd-scrub"
            aria-hidden="true"
            onPointerDown={handleScrubPointerDown}
            onPointerMove={handleScrubPointerMove}
            onPointerUp={handleScrubPointerUp}
            onPointerCancel={handleScrubPointerUp}
          >
            <div className="swd-scrub-track" />
            <div ref={scrubFillRef} className="swd-scrub-fill" />
            {items.map((item, i) => (
              <span
                key={item.id}
                className="swd-scrub-tick"
                style={{ left: items.length > 1 ? `${(i / (items.length - 1)) * 100}%` : '0%' }}
              />
            ))}
            <div ref={knobRef} className="swd-scrub-knob" />
          </div>

          {focusedItem && (
            <div className="swd-focus" aria-live="polite">
              <div className="swd-focus-info">
                <h3>
                  {focusedItem.kind === 'ghost'
                    ? `Start ${focusedItem.reportNo} · ${focusedItem.range}`
                    : `${focusedItem.reportNo} · ${focusedItem.range}`}
                </h3>
                <div className="swd-stats">
                  {focusedItem.kind === 'ghost' && startNext ? (
                    <span>
                      Carries forward every percentage from <b>{startNext.latestReportNo}</b>
                    </span>
                  ) : focusedItem.kind === 'week' ? (
                    focusedItem.stats.map((st) => (
                      <span key={st.label}>
                        {st.label} <b>{st.value}</b>
                      </span>
                    ))
                  ) : null}
                </div>
              </div>
              <div className="swd-focus-actions">
                {focusedItem.kind === 'week' && onDelete && (
                  <button
                    type="button"
                    className="swd-del"
                    disabled={!canDeleteWeek}
                    title={canDeleteWeek ? undefined : 'At least one reporting week must remain'}
                    onClick={() => {
                      closeDial(true)
                      onDelete(focusedItem.weekStart)
                    }}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    Delete {focusedItem.reportNo}
                  </button>
                )}
                <button
                  type="button"
                  className="swd-go"
                  disabled={focusedItem.kind === 'ghost' ? startNext?.starting : focusedItem.isActive}
                  onClick={() => chooseItem(focusIdx)}
                >
                  {focusedItem.kind === 'ghost'
                    ? `Start ${focusedItem.reportNo}`
                    : focusedItem.isActive
                      ? activeButtonLabel
                      : `${chooseVerb} ${focusedItem.reportNo}`}
                </button>
              </div>
            </div>
          )}

          <div className="swd-hint" aria-hidden="true">
            <span>
              <kbd>←</kbd> <kbd>→</kbd> move
            </span>
            <span>
              <kbd>Enter</kbd> choose
            </span>
            <span>
              <kbd>Esc</kbd> close
            </span>
            <span>Drag or flick the rail</span>
          </div>
        </section>
      )}
    </div>
  )
}

export interface SiteWeekDialProps {
  tracker: SiteTracker
  /** Reporting weeks sorted oldest -> newest. */
  weeks: readonly SiteWeek[]
  activeWeek: SiteWeek
  nextWeekStart: string
  nextWeekNo: number
  startingWeek: boolean
  hasNewerCalendarWeek: boolean
  phone: boolean
  onChoose: (weekStart: string) => void
  onStartNextWeek: () => void
  onDelete: (weekStart: string) => void
}

export function SiteWeekDial({
  tracker,
  weeks,
  activeWeek,
  nextWeekStart,
  nextWeekNo,
  startingWeek,
  hasNewerCalendarWeek,
  phone,
  onChoose,
  onStartNextWeek,
  onDelete,
}: SiteWeekDialProps) {
  const activeIndex = useMemo(
    () => Math.max(0, weeks.findIndex((w) => w.weekStart === activeWeek.weekStart)),
    [weeks, activeWeek.weekStart],
  )
  const latestReportNo = weeks.at(-1)?.reportNo ?? activeWeek.reportNo

  const dialWeeks = useMemo<WeekDialItem[]>(
    () => weeks.map((w) => ({ weekStart: w.weekStart, reportNo: w.reportNo, actual: w.actualPct ?? 0 })),
    [weeks],
  )

  // Capsule shows ONLY the active week's overall actual % (stored figure first).
  const activeActual = useMemo(() => {
    const prev = activeIndex > 0 ? weeks[activeIndex - 1] : undefined
    return activeWeek.actualPct ?? calcOverall(tracker.structure, tracker.info, activeWeek, prev).overall
  }, [tracker.structure, tracker.info, activeWeek, activeIndex, weeks])

  const getWeekDetail = useCallback(
    (_weekStart: string, i: number) => {
      const w = weeks[i]
      if (!w) return undefined
      const prev = i > 0 ? weeks[i - 1] : undefined
      // Prefer the stored weekly actual (what S-curve/Weekly Record show); fall back to computed.
      const actual = w.actualPct ?? calcOverall(tracker.structure, tracker.info, w, prev).overall
      const manDays = calcManpower(w.manpower, w.weekStart).totalManDays
      return {
        actual,
        stats: [
          { label: 'Actual', value: percent(actual) },
          { label: 'Plan', value: w.plannedPct !== null ? percent(w.plannedPct) : 'TBC' },
          { label: 'Manpower', value: `${manDays} man-days` },
        ],
      }
    },
    [tracker.structure, tracker.info, weeks],
  )

  const startNext = useMemo<WeekDialStartNext>(
    () => ({
      weekStart: nextWeekStart,
      reportNo: `WK-${String(nextWeekNo).padStart(2, '0')}`,
      starting: startingWeek,
      hasNewerCalendarWeek,
      latestReportNo,
      onStart: onStartNextWeek,
    }),
    [nextWeekStart, nextWeekNo, startingWeek, hasNewerCalendarWeek, latestReportNo, onStartNextWeek],
  )

  return (
    <WeekDial
      weeks={dialWeeks}
      activeWeekStart={activeWeek.weekStart}
      activeActual={activeActual}
      getWeekDetail={getWeekDetail}
      phone={phone}
      onChoose={onChoose}
      startNext={startNext}
      onDelete={onDelete}
    />
  )
}
