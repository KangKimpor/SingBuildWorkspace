import { contentOf, useWorkspace } from './index'

/**
 * Downloads a JSON snapshot of the local workspace.
 * Falls back to the raw localStorage copy if the store cannot be read (e.g. inside an error boundary).
 */
export function downloadWorkspaceBackup(filename = 'singbuild-workspace-backup.json'): boolean {
  let payload: string
  try {
    payload = JSON.stringify(contentOf(useWorkspace.getState()), null, 2)
  } catch {
    try {
      const raw = localStorage.getItem('kw-workspace-v1')
      if (!raw) return false
      payload = raw
    } catch {
      return false
    }
  }
  const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return true
}
