import { useEffect, useState } from 'react'
import { weekDeadline } from '../submissions'

export type DeadlineTone = 'calm' | 'soon' | 'late'
const HOUR = 3_600_000, DAY = 24 * HOUR

/** The weekday of a week's deadline in Phnom Penh: Friday, unless the week was extended. */
export const deadlineDay = (week: string, weekday: 'short' | 'long' = 'short') => new Intl.DateTimeFormat('en-GB', { weekday, timeZone: 'Asia/Phnom_Penh' }).format(weekDeadline(week) - 1)

/** What the header says about a week's 11:59 PM deadline, relative to now. */
export function deadlineNote(week: string, now = Date.now()): { text: string; tone: DeadlineTone; late: boolean } {
  const left = weekDeadline(week) - now
  if (left <= 0) return { text: `Deadline passed ${deadlineDay(week, 'long')} 11:59 PM · updates are marked Late`, tone: 'late', late: true }
  const rest = left < HOUR ? '<1h left' : left < DAY ? `${Math.ceil(left / HOUR)}h left` : `${Math.floor(left / DAY)}d left`
  return { text: `Due ${deadlineDay(week)} 11:59 PM · ${rest}`, tone: left < DAY ? 'soon' : 'calm', late: false }
}

/** Current time, refreshed every minute so the deadline note moves through the deadline night without a reload. */
export function useNow(every = 60_000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), every); return () => clearInterval(timer) }, [every])
  return now
}
