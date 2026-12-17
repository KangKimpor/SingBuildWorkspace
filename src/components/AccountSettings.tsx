import { useEffect, useState } from 'react'
import { AlertCircle, Check, ChevronRight, Cloud, Download, LockKeyhole, RefreshCw, Trash2 } from '@/components/icons'
import { supabase } from '@/lib/supabase'
import { useAccount } from '@/data/account'
import { useWorkspace } from '@/data'
import { downloadWorkspaceBackup } from '@/data/backup'
import { clearClientErrors, downloadErrorLog, getClientErrors, subscribeClientErrors } from '@/lib/errorReporting'
import './account-settings.css'
import { ALLOWED_EMAIL_DOMAIN } from '@/lib/emailDomain'

// The sign-in card is the first screen a signed-out visitor sees, so its motion is plain CSS
// (account-settings.css): the animation library then loads with the app instead of before the first paint (D-59).

function GoogleMark() {
  return (
    <svg className="google-mark-svg" width={18} height={18} viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#4285f4" d="M43.6 20.5H42V20H24v8h11.3A12 12 0 0 1 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8.1 3.1l5.7-5.7A20 20 0 0 0 4 24a20 20 0 0 0 40 0c0-1.2-.1-2.4-.4-3.5Z"/>
      <path fill="#34a853" d="m6.3 33.8 6.6-5.1A12 12 0 0 0 24 36c3.1 0 5.9-1.2 8-3l6.2 5.2A20 20 0 0 1 6.3 33.8Z"/>
      <path fill="#fbbc05" d="m4 24 2.3 9.8 6.6-5.1A12 12 0 0 1 12 24c0-1.8.4-3.5 1.1-5L6.5 14A20 20 0 0 0 4 24Z"/>
      <path fill="#ea4335" d="M24 4A20 20 0 0 0 6.5 14l6.6 5A12 12 0 0 1 24 12c3.1 0 5.9 1.2 8.1 3.1l5.7-5.7A20 20 0 0 0 24 4Z"/>
    </svg>
  )
}
function backupWorkspace() {
  downloadWorkspaceBackup()
}
type SyncState = ReturnType<typeof useWorkspace.getState>['sync']
/** One line for the sync row, with the tone of its status dot. */
function syncStatus(sync: SyncState): { text: string; tone: 'ok' | 'busy' | 'warn' | 'error' } {
  if (sync.kind === 'saved') return { text: 'All changes saved', tone: 'ok' }
  if (sync.kind === 'saving') return { text: 'Saving your changes…', tone: 'busy' }
  if (sync.kind === 'offline') return { text: `Offline · ${sync.pending} ${sync.pending === 1 ? 'change' : 'changes'} waiting`, tone: 'warn' }
  return { text: sync.reason, tone: 'error' }
}
export function AccountSettings({ standalone = false, loading = false }: { standalone?: boolean; loading?: boolean }) {
  const { session, recovering, error: accountError } = useAccount()
  const sync = useWorkspace((s) => s.sync)
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [errorCount, setErrorCount] = useState(() => getClientErrors().length)
  useEffect(() => subscribeClientErrors(() => setErrorCount(getClientErrors().length)), [])
  async function run(action: string, work: () => Promise<void>) {
    setBusy(action)
    setError('')
    setMessage('')
    try {
      await work()
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'Something went wrong. Please try again.',
      )
    } finally {
      setBusy('')
    }
  }
  async function google() {
    if (!supabase)
      throw new Error('Account services are unavailable. Try again shortly.')
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${location.origin}/settings/account`,
        // `hd` makes Google offer only singbuild.com accounts; the app and the server still check the address.
        queryParams: { prompt: 'select_account', hd: ALLOWED_EMAIL_DOMAIN },
      },
    })
    if (error) throw error
  }
  const activeError = error || accountError || (!loading && !supabase ? 'Account services are unavailable. Please try again shortly.' : '')
  const notice = (
    <>
      {activeError && (
        <p key="auth-error" className="account-notice account-error" role="alert">
          <AlertCircle size={16} aria-hidden="true" />
          <span>{activeError}</span>
        </p>
      )}
      {message && (
        <p key="auth-status" className="account-notice" role="status">
          <Check size={16} aria-hidden="true" />
          <span>{message}</span>
        </p>
      )}
    </>
  )
  if (session && !recovering && !standalone) {
    const name: string | undefined = session.user.user_metadata.full_name
    const status = syncStatus(sync)
    return (
      <div className="account-dashboard">
        <section className="account-profile" aria-label="Your workspace account">
          <div className="account-avatar" aria-hidden="true">
            {(name || session.user.email || 'K').slice(0, 1).toUpperCase()}
          </div>
          <div className="account-profile-text">
            <h3>{name || 'You’re signed in'}</h3>
            <p>{session.user.email}</p>
            <p className="account-profile-via">SingBuild workspace · Google account</p>
          </div>
        </section>
        {notice}
        <section className="account-group" aria-labelledby="account-sync-heading">
          <h3 id="account-sync-heading" className="account-group-label">Sync</h3>
          <div className="account-list">
            <div className="account-item">
              <span className="account-item-icon" data-tone="blue" aria-hidden="true"><Cloud size={16} strokeWidth={2.25}/></span>
              <span className="account-item-label">Status</span>
              <span className="account-item-value account-sync-status" role="status" data-tone={status.tone}>
                <span className="account-sync-dot" aria-hidden="true"/>{status.text}
              </span>
            </div>
            <button
              type="button"
              className="account-item account-item-action"
              disabled={!!busy}
              onClick={() => void run('sync', () => import('@/data/sync').then((m) => m.syncWorkspace(true, true)))}
            >
              <span className="account-item-icon" data-tone="indigo" aria-hidden="true"><RefreshCw size={15} strokeWidth={2.25}/></span>
              <span className="account-item-label">{busy === 'sync' ? 'Reconnecting…' : 'Reconnect now'}</span>
              <ChevronRight className="account-item-chevron" size={16} aria-hidden="true"/>
            </button>
          </div>
          <p className="account-group-footer">Changes sync live across signed-in devices. Pending edits are kept for recovery.</p>
        </section>
        <section className="account-group" aria-labelledby="account-data-heading">
          <h3 id="account-data-heading" className="account-group-label">Data</h3>
          <div className="account-list">
            <button type="button" className="account-item account-item-action" onClick={backupWorkspace}>
              <span className="account-item-icon" data-tone="green" aria-hidden="true"><Download size={15} strokeWidth={2.25}/></span>
              <span className="account-item-label">Download workspace backup</span>
              <ChevronRight className="account-item-chevron" size={16} aria-hidden="true"/>
            </button>
            <button
              type="button"
              className="account-item account-item-action"
              onClick={() => {
                downloadErrorLog()
                setMessage(errorCount ? 'Error log downloaded.' : 'Downloaded empty error log.')
              }}
            >
              <span className="account-item-icon" data-tone="orange" aria-hidden="true"><AlertCircle size={15} strokeWidth={2.25}/></span>
              <span className="account-item-label">Download error log</span>
              <span className="account-item-value">
                {errorCount === 0 ? 'None' : `${errorCount} ${errorCount === 1 ? 'error' : 'errors'}`}
              </span>
              <ChevronRight className="account-item-chevron" size={16} aria-hidden="true"/>
            </button>
            {errorCount > 0 && (
              <button
                type="button"
                className="account-item account-item-action"
                onClick={() => {
                  clearClientErrors()
                  setMessage('Cleared local error log.')
                }}
              >
                <span className="account-item-icon" data-tone="red" aria-hidden="true"><Trash2 size={15} strokeWidth={2.25}/></span>
                <span className="account-item-label">Clear error log</span>
                <ChevronRight className="account-item-chevron" size={16} aria-hidden="true"/>
              </button>
            )}
          </div>
          <p className="account-group-footer">Saves a JSON copy of your workspace or recent errors to this device.</p>
        </section>
        <section className="account-group" aria-label="Session">
          <div className="account-list">
            <button
              type="button"
              className="account-item account-item-destructive"
              disabled={!!busy}
              onClick={() =>
                void run('signout', async () => {
                  const result = await supabase!.auth.signOut()
                  if (result.error) throw result.error
                })
              }
            >
              {busy === 'signout' ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        </section>
      </div>
    )
  }
  const Heading = standalone ? 'h1' : 'h2'
  const isPending = loading || busy === 'google'
  const isDisabled = loading || !!busy || !supabase
  const googleLabel = busy === 'google'
    ? 'Opening Google…'
    : loading
      ? 'Connecting…'
      : 'Continue with Google'
  return (
    <div className="account-auth-layout">
      <section
        className={standalone ? 'account-auth-card' : 'account-auth-card flat-card'}
        data-enter={standalone || undefined}
        aria-label="Workspace authentication"
      >
        <header className="account-form-heading">
          <Heading>Welcome</Heading>
          <p className="account-form-sub">
            {standalone
              ? 'Sign in to SingBuild Workspace with your Google account.'
              : `Sign in with your @${ALLOWED_EMAIL_DOMAIN} Google account to sync your projects, tasks, and workbooks across devices.`}
          </p>
        </header>
        {notice}
        <button
          type="button"
          className="account-google"
          data-pending={isPending ? 'true' : undefined}
          disabled={isDisabled}
          onClick={() => void run('google', google)}
        >
          <span className="account-google-badge" aria-hidden="true">
            {isPending ? <span className="account-google-spinner" /> : <GoogleMark />}
          </span>
          <span className="account-google-label">{googleLabel}</span>
        </button>
        <footer className="account-form-footer">
          <LockKeyhole size={13} aria-hidden="true" />
          <span>
            {standalone
              ? `Restricted to @${ALLOWED_EMAIL_DOMAIN} Google accounts`
              : 'Your work is private to your account and syncs across your devices.'}
          </span>
        </footer>
      </section>
    </div>
  )
}
