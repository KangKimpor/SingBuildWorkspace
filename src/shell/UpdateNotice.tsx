import { ActivityIndicator } from '@/components/ActivityIndicator'
import { AlertCircle } from '@/components/icons'
import { useInstall } from '@/lib/install'
import type { UpdateStatus } from '@/lib/install'

const COPY: Record<UpdateStatus, { title: string; detail: string }> = {
  pending: { title: 'Update ready', detail: 'Reloading automatically…' },
  installing: { title: 'Updating to the latest version…', detail: 'This page will reload in a moment.' },
  failed: { title: 'Update didn’t finish', detail: 'Check your connection and try again.' },
}

export function UpdateNotice() {
  const update = useInstall((state) => state.update)
  if (!update) return null
  const failed = update.status === 'failed'
  const { title, detail } = COPY[update.status]
  return (
    <div className="update-notice" role="status" aria-live="polite" data-status={update.status}>
      <span className="update-notice-icon" key={failed ? 'failed' : 'busy'}>
        {failed ? <AlertCircle size={20} /> : <ActivityIndicator />}
      </span>
      <span className="update-notice-text" key={update.status}>
        <span className="update-notice-title">{title}</span>
        <span className="update-notice-detail">{detail}</span>
      </span>
      {failed && (
        <button type="button" className="btn-accent update-notice-action" onClick={() => void update.apply()}>
          Try again
        </button>
      )}
    </div>
  )
}
