import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Trash2 } from '@/components/icons'

/** Asks before a material is deleted (D-113): what goes, and a red button that says so. Stays open if the delete fails. */
export function DeleteDialog({ open, title, name, children, action, onClose, onConfirm }: {
  open: boolean; title: string; name: string; children: ReactNode; action: string; onClose: () => void; onConfirm: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { if (open) { setBusy(false); setError(null) } }, [open])
  const confirm = async () => {
    setBusy(true)
    setError(null)
    try {
      await onConfirm()
      onClose()
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'Could not delete. Try again.')
    } finally {
      setBusy(false)
    }
  }
  return <Dialog.Root open={open} onOpenChange={(o) => { if (!o && !busy) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="mi-confirm-scrim"/>
      <Dialog.Content className="mi-confirm" aria-describedby="mi-delete-d">
        <Dialog.Title className="mi-confirm-t">{title}</Dialog.Title>
        <div id="mi-delete-d">
          <p className="mi-confirm-item">{name}</p>
          <p className="mi-confirm-what">{children}</p>
          {error && <p className="mat-source-error" role="alert">{error}</p>}
        </div>
        <div className="mi-confirm-actions">
          <Dialog.Close className="mi-btn" disabled={busy}>Cancel</Dialog.Close>
          <button type="button" className="mi-btn mi-delete-go" disabled={busy} onClick={() => void confirm()}>
            <Trash2 size={13} aria-hidden="true"/>{busy ? 'Deleting…' : action}
          </button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
