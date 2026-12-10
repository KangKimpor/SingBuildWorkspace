import { PanelLeft, Search } from '@/components/icons'
import { useEffect, useState } from 'react'
import { Glass } from '@/components/glass/Glass'
import { useSyncStatus, useWorkspace } from '@/data'
import { modKey, useShell } from './store'
import type { Breakpoint } from './store'
import { useWorkspaceUI } from './workspace'
import { SyncGlyph } from './SyncGlyph'
import type { SyncVisualState } from './SyncGlyph'

const ic = { size: 18, strokeWidth: 1.75 } as const

function useOnline() {
  const [online, setOnline] = useState(() => navigator.onLine)
  useEffect(() => {
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    addEventListener('online', on)
    addEventListener('offline', off)
    return () => {
      removeEventListener('online', on)
      removeEventListener('offline', off)
    }
  }, [])
  return online
}

export interface Crumb {
  label: string
  parent?: string
}

/** Save state shared by the desktop pill and the phone sync button. */
export function useSyncView() {
  const online = useOnline()
  const sync = useSyncStatus()
  const guest = useWorkspace((s) => s.scope === 'guest')
  const offline = !online || sync.kind === 'offline'
  const state: SyncVisualState = offline
    ? 'offline'
    : sync.kind === 'saving'
      ? 'saving'
      : sync.kind === 'error'
        ? 'error'
        : guest
          ? 'local'
          : 'saved'
  const tone = offline ? 'warn' : sync.kind === 'saving' ? 'busy' : sync.kind === 'error' ? 'error' : 'success'
  const pending = sync.kind === 'offline' ? sync.pending : 0
  const text = offline
    ? pending > 0 ? `Offline · ${pending} pending` : 'Offline'
    : sync.kind === 'saved'
      ? guest ? 'Demo · local' : 'Saved to cloud'
      : sync.kind === 'saving' ? 'Saving…' : 'Sync failed'
  const icon = <SyncGlyph state={state} size={17} />
  const retry = sync.kind === 'error' ? () => void import('@/data/sync').then(({ syncWorkspace }) => syncWorkspace(false)) : undefined
  return { online, sync, offline, state, tone, text, icon, retry }
}

function retrySync() {
  void import('@/data/sync').then(({ syncWorkspace }) => syncWorkspace(false))
}

export function shouldShowTopBar(crumb: Crumb, bp: Breakpoint, syncFailed: boolean): boolean {
  const persistent = bp === 'expanded' || bp === 'large'
  if (!persistent || syncFailed) return true
  const hideSearch = crumb.parent === 'Projects Progress' || (!crumb.parent && crumb.label === 'Settings')
  return !hideSearch
}

export function TopBar({ crumb, bp }: { crumb: Crumb; bp: Breakpoint }) {
  // Project Progress (with its Material List tab) and Settings keep search on the keyboard shortcut and omit the bar on desktop
  // unless sync fails: a bar holding only a search icon left an empty band above their headings.
  const hideSearch = crumb.parent === 'Projects Progress' || (!crumb.parent && crumb.label === 'Settings')
  const errorReason = useWorkspace((s) => (s.sync.kind === 'error' ? s.sync.reason : null))
  const syncFailed = errorReason !== null
  const setDrawerOpen = useShell((s) => s.setDrawerOpen)
  const persistent = bp === 'expanded' || bp === 'large'
  const showSidebarToggle = !persistent
  const showSearch = !hideSearch
  const showActions = syncFailed || showSearch

  if (!showSidebarToggle && !showActions) return null

  return (
    <Glass as="header" material="thin" className="topbar">
      {showSidebarToggle && (
        <button
          type="button"
          className="ibtn sidebar-toggle"
          aria-label="Open sidebar"
          title={`Sidebar (${modKey()} \\)`}
          onClick={() => setDrawerOpen(true)}
        >
          <PanelLeft {...ic} />
        </button>
      )}

      {showActions && (
        <div className="actions">
          {syncFailed && (
            <span
              className="sync-pill"
              role="status"
              data-tone="error"
              data-state="error"
              title={errorReason}
              aria-label={`Sync failed: ${errorReason}`}
              data-testid="sync-pill"
            >
              <span className="sync-pill-icon" aria-hidden="true">
                <SyncGlyph state="error" size={17} />
              </span>
              <button type="button" className="sync-retry" onClick={retrySync}>
                Retry
              </button>
            </span>
          )}
          {showSearch && (
            <button
              type="button"
              className="ibtn"
              aria-label="Open command palette"
              onClick={() => useWorkspaceUI.getState().setCommandOpen(true)}
            >
              <Search {...ic} />
            </button>
          )}
        </div>
      )}
    </Glass>
  )
}
