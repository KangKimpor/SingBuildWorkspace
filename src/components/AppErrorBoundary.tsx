import { Component, type ErrorInfo, type ReactNode } from 'react'
import { downloadWorkspaceBackup } from '@/data/backup'
import { isChunkLoadError, resetChunkHeal } from '@/lib/chunkRecovery'
import { captureClientError, formatErrorReport, type ClientErrorRecord } from '@/lib/errorReporting'

interface Props {
  children: ReactNode
}

interface State {
  error: Error | null
  record: ClientErrorRecord | null
  copied: boolean
  backupMessage: string
}

/**
 * Top-level React error boundary: turns any uncaught render error into a calm recovery screen
 * with Reload, Go home, Download workspace backup, and Copy error details instead of a blank page.
 */
export class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null, record: null, copied: false, backupMessage: '' }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const record = captureClientError({
      kind: 'react',
      error,
      componentStack: info.componentStack ?? undefined,
    })
    this.setState({ record })
  }

  private handleReload = () => {
    if (this.state.error && isChunkLoadError(this.state.error)) {
      resetChunkHeal()
    }
    location.reload()
  }

  private handleHome = () => {
    location.assign('/')
  }

  private handleBackup = () => {
    const ok = downloadWorkspaceBackup()
    this.setState({
      backupMessage: ok
        ? 'Workspace backup downloaded.'
        : 'No local workspace data was found on this device.',
    })
  }

  private handleCopy = async () => {
    const text = this.state.record
      ? formatErrorReport(this.state.record)
      : `${this.state.error?.name ?? 'Error'}: ${this.state.error?.message ?? 'Unknown error'}`
    try {
      await navigator.clipboard.writeText(text)
      this.setState({ copied: true })
    } catch {
      this.setState({ copied: false })
    }
  }

  render() {
    if (!this.state.error) return this.props.children

    const isChunk = isChunkLoadError(this.state.error)
    const message = this.state.error.message || 'An unexpected error occurred.'

    return (
      <main
        className="page"
        role="alert"
        style={{
          minHeight: '100dvh',
          display: 'grid',
          placeItems: 'center',
          padding: '24px',
        }}
      >
        <section
          style={{
            width: '100%',
            maxWidth: 460,
            display: 'grid',
            gap: 16,
            padding: 24,
            borderRadius: 16,
            border: '1px solid var(--border-subtle)',
            background: 'var(--bg-raised)',
          }}
        >
          <div style={{ display: 'grid', gap: 6 }}>
            <h1 className="t-h1" style={{ margin: 0 }}>
              {isChunk ? 'Could not load this page' : 'Something went wrong'}
            </h1>
            <p className="muted" style={{ margin: 0 }}>
              {isChunk
                ? 'Part of SingBuild Workspace did not load. Check your connection and reload.'
                : 'SingBuild Workspace hit an unexpected error. Your saved work is safe on this device and in the cloud.'}
            </p>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button type="button" className="btn-accent" onClick={this.handleReload}>
              Reload
            </button>
            <button type="button" className="btn-secondary" onClick={this.handleHome}>
              Go home
            </button>
            {!isChunk && (
              <button type="button" className="btn-secondary" onClick={this.handleBackup}>
                Download backup
              </button>
            )}
            {!isChunk && (
              <button type="button" className="btn-secondary" onClick={() => void this.handleCopy()}>
                {this.state.copied ? 'Details copied' : 'Copy error details'}
              </button>
            )}
          </div>

          {this.state.backupMessage && (
            <p className="small muted" role="status" style={{ margin: 0 }}>
              {this.state.backupMessage}
            </p>
          )}

          {!isChunk && (
            <details style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
              <summary style={{ cursor: 'pointer', fontWeight: 500 }}>Technical details</summary>
              <pre
                style={{
                  margin: '8px 0 0',
                  padding: 10,
                  borderRadius: 8,
                  background: 'var(--bg-hover)',
                  overflowX: 'auto',
                  fontSize: 12,
                  lineHeight: 1.45,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}
              >
                {message}
              </pre>
            </details>
          )}
        </section>
      </main>
    )
  }
}
