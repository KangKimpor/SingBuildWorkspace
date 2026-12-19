import { confirmationTime } from '../format'

export type UpdateStatus = 'Updated' | 'Updated late' | 'Not yet' | 'Overdue' | 'Needs review' | 'Complete'

/** Soft tinted pill; the text label always accompanies the colour. */
export function StatusPill({ status, time }: { status: UpdateStatus; time?: string | null }) {
  const shown = status === 'Updated late' ? 'Updated' : status === 'Overdue' ? 'Not yet' : status
  return <span className="nbc-pill" data-status={shown}>{shown}{time && <span className="nbc-pill-time">{confirmationTime(time)}</span>}</span>
}
