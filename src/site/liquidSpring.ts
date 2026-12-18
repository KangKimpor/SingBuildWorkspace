/**
 * Interruptible Apple-style spring physics, UIScrollView deceleration projection,
 * and rubber-band edge resistance — ported from the D-161 Liquid Glass Week Dial prototype.
 */

export interface SpringOptions {
  /** Damping ratio (1 = critically damped, <1 = bouncy). Default: 1. */
  damping?: number
  /** Approximate response time in seconds. Default: 0.4. */
  response?: number
}

export class Spring {
  x: number
  v: number
  target: number
  k: number
  c: number

  constructor(value: number, { damping = 1, response = 0.4 }: SpringOptions = {}) {
    this.x = value
    this.v = 0
    this.target = value
    this.k = 0
    this.c = 0
    this.set(damping, response)
  }

  set(damping: number, response: number): void {
    const safeResponse = Math.max(0.01, response)
    this.k = (2 * Math.PI / safeResponse) ** 2
    this.c = (4 * Math.PI * damping) / safeResponse
  }

  /** Semi-implicit Euler, sub-stepped at >= 240 Hz for numerical stability. */
  step(dt: number): void {
    if (dt <= 0) return
    const n = Math.max(1, Math.ceil(dt / (1 / 240)))
    const h = dt / n
    for (let i = 0; i < n; i++) {
      const a = -this.k * (this.x - this.target) - this.c * this.v
      this.v += a * h
      this.x += this.v * h
    }
  }

  /** True when position and velocity are within custom tolerances. */
  isSettled(positionEpsilon = 0.05, velocityEpsilon = 0.5): boolean {
    return Math.abs(this.x - this.target) < positionEpsilon && Math.abs(this.v) < velocityEpsilon
  }

  get settled(): boolean {
    return this.isSettled(0.05, 0.5)
  }
}

/** Apple UIScrollView deceleration projection (velocity in px/s -> travel distance in px). */
export function project(velocity: number, decelerationRate = 0.998): number {
  return ((velocity / 1000) * decelerationRate) / (1 - decelerationRate)
}

/** Rubber-band resistance past a boundary (offset px, container dimension px, coefficient). */
export function rubber(offset: number, dimension: number, coefficient = 0.55): number {
  const safeDim = Math.max(1, dimension)
  return (offset * safeDim * coefficient) / (safeDim + coefficient * Math.abs(offset))
}

/** SSR/jsdom-safe prefers-reduced-motion check. */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}
