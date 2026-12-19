import { useEffect, useState } from 'react'
import { openWeek } from './submissions'

/**
 * The open reporting week (see `openWeek`), re-checked once a minute so a page left open across the
 * Saturday 00:00 rollover moves to the new week without a reload. Only re-renders when the week changes.
 */
export function useCurrentWeek(): string {
  const [current, setCurrent] = useState(() => openWeek(new Date()))
  useEffect(() => {
    const timer = setInterval(() => {
      const next = openWeek(new Date())
      setCurrent((old) => (old === next ? old : next))
    }, 60_000)
    return () => clearInterval(timer)
  }, [])
  return current
}
