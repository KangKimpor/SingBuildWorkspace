import { Navigate, useParams } from 'react-router-dom'
import { AccountSettings } from '@/components/AccountSettings'
import './settings.css'

export default function Settings() {
  const { section } = useParams()

  if (section !== 'account') return <Navigate to="/settings/account" replace />

  // One reading column of grouped lists, in the order of System Settings: who you are, then sync, data and sign out.
  return (
    <div className="page settings-page">
      <header className="page-heading">
        <h1 className="t-title">Settings</h1>
      </header>
      <div className="settings-content">
        <header className="settings-content-heading sr-only">
          <h2>Account & sync</h2>
        </header>
        <AccountSettings />
      </div>
    </div>
  )
}
