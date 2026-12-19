import { useEffect, useState } from 'react'
import { AlertTriangle, CloudUpload, RefreshCw } from '@/components/icons'
import type { SaveStatus } from './store'

export interface MatSyncBannerProps {
  online: boolean
  pendingCount: number
  saveStatus: SaveStatus
  queueError: string | null
  onRetry: () => Promise<void>
  onDiscard: () => Promise<void>
}

/** Persistent offline / pending-sync status bar for Material List (desktop and phone). */
export function MatSyncBanner({ online, pendingCount, saveStatus, queueError, onRetry, onDiscard }: MatSyncBannerProps) {
  const [confirmDiscard, setConfirmDiscard] = useState(false)

  useEffect(() => {
    if (!queueError || !online || pendingCount === 0) setConfirmDiscard(false)
  }, [queueError, online, pendingCount])

  if (online && pendingCount === 0 && !queueError) return null

  const editsLabel = `${pendingCount} ${pendingCount === 1 ? 'edit' : 'edits'}`
  const syncing = online && saveStatus === 'saving' && pendingCount > 0 && !queueError

  let tone: 'warn' | 'error' | 'syncing' = 'warn'
  let text = ''
  if (queueError && online) {
    tone = 'error'
    text = `Could not sync ${editsLabel}. ${queueError}`
  } else if (!online) {
    tone = 'warn'
    text = pendingCount > 0
      ? `Offline · ${editsLabel} saved on this device — will sync when back online.`
      : 'Offline · Showing saved copy. Edits stay on this device and sync when back online.'
  } else if (syncing) {
    tone = 'syncing'
    text = `Syncing ${editsLabel}…`
  } else {
    tone = 'warn'
    text = `${editsLabel} waiting to sync.`
  }

  return (
    <div className="mat-sync-banner" data-tone={tone} role={tone === 'error' ? 'alert' : 'status'}>
      <span className="mat-sync-banner-msg">
        {tone === 'error'
          ? <AlertTriangle size={15} aria-hidden="true" />
          : tone === 'syncing'
            ? <RefreshCw size={15} className="mat-spin" aria-hidden="true" />
            : <CloudUpload size={15} aria-hidden="true" />}
        <span>{text}</span>
      </span>
      {online && pendingCount > 0 && (
        <span className="mat-sync-banner-actions">
          {!confirmDiscard && (
            <button
              type="button"
              className="text-link small mat-sync-action-btn"
              disabled={syncing}
              onClick={() => void onRetry()}
            >
              {queueError ? 'Try again' : 'Sync now'}
            </button>
          )}
          {queueError && !confirmDiscard && (
            <button
              type="button"
              className="text-link small mat-sync-discard mat-sync-action-btn"
              onClick={() => setConfirmDiscard(true)}
            >
              Discard
            </button>
          )}
          {queueError && confirmDiscard && (
            <>
              <button
                type="button"
                className="text-link small mat-sync-discard mat-sync-action-btn mat-sync-confirm-discard"
                onClick={() => {
                  setConfirmDiscard(false)
                  void onDiscard()
                }}
              >
                Confirm discard
              </button>
              <button
                type="button"
                className="text-link small mat-sync-action-btn mat-sync-cancel"
                onClick={() => setConfirmDiscard(false)}
              >
                Cancel
              </button>
            </>
          )}
        </span>
      )}
    </div>
  )
}
