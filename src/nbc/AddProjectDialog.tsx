import '@/pages/workspace-views.css'
import * as Dialog from '@radix-ui/react-dialog'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { X } from '@/components/icons'
import { initializeSupabase } from '@/lib/supabase'
import { refreshCollections } from '@/data/sync'

/** The full project name the sidebar splits on " – ": the project, then the building or client. */
export const companyProjectName = (name: string, subtitle: string) =>
  [name.trim(), subtitle.trim()].filter(Boolean).join(' – ')

/**
 * Adds a company project for every staff account (D-141). It starts with an empty Material List; Project Progress is added
 * later, once the project's BOQ is set up.
 */
export function AddProjectDialog({ onClose }: { onClose: (created?: boolean) => void }) {
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [subtitle, setSubtitle] = useState('')
  const [description, setDescription] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const fullName = companyProjectName(name, subtitle)

  async function create(event: React.FormEvent) {
    event.preventDefault()
    if (!name.trim()) { setError('Enter a project name.'); return }
    setSaving(true)
    setError('')
    try {
      const client = await initializeSupabase()
      if (!client) throw new Error('Sign in to add a project.')
      const { data, error: failed } = await client.rpc('kw_nbc_add_project', { p_name: fullName, p_description: description.trim() })
      if (failed) throw new Error(failed.message === 'Not found' ? 'Your account cannot add company projects.' : failed.message)
      const id = (data as { id?: string } | null)?.id
      if (!id) throw new Error('The project was not created.')
      await refreshCollections(['projects'])
      onClose(true)
      navigate(`/projects-progress/${encodeURIComponent(id)}/materials`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add the project.')
      setSaving(false)
    }
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && !saving && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="scrim" />
        <Dialog.Content className="event-editor project-editor glass" data-material="thick">
          <div className="row-between">
            <Dialog.Title className="t-h3">New project</Dialog.Title>
            <Dialog.Close className="ibtn" aria-label="Close" disabled={saving}><X size={18} /></Dialog.Close>
          </div>
          <Dialog.Description className="small muted">
            Everyone at SingBuild sees the project. It starts with an empty Material List; Project Progress is added once its BOQ is set up.
          </Dialog.Description>
          <form onSubmit={(e) => void create(e)}>
            <label>Project name<input autoFocus required maxLength={60} placeholder="Chamkarmon" value={name} onChange={(e) => setName(e.target.value)} /></label>
            <label>Building or client<input maxLength={58} placeholder="Mixed Use Building" value={subtitle} onChange={(e) => setSubtitle(e.target.value)} /></label>
            <label>Description<input maxLength={200} placeholder="Optional" value={description} onChange={(e) => setDescription(e.target.value)} /></label>
            {fullName && <p className="small muted">Shown as <strong>{fullName}</strong></p>}
            {error && <p className="form-error small" role="alert">{error}</p>}
            <footer>
              <Dialog.Close className="btn-secondary" type="button" disabled={saving}>Cancel</Dialog.Close>
              <button className="btn-accent" type="submit" disabled={saving}>{saving ? 'Adding…' : 'Add project'}</button>
            </footer>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
