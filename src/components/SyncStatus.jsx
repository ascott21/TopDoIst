import { SIGN_IN_URL } from '../api/session'

// One line at the top of both settings panels: are these synced?
export default function SyncStatus({ user, status, lastSyncedAt }) {
  if (!user) {
    return (
      <p className="sync-status">
        These settings are only on this device. <a href={SIGN_IN_URL}>Sign in with Todoist</a> to sync them.
      </p>
    )
  }
  const time = lastSyncedAt?.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const message =
    status === 'offline'
      ? `Can't sync right now. Changes are saved on this device and will sync later.`
      : time
        ? `Synced across your devices at ${time}.`
        : 'Syncing…'
  return (
    <p className={`sync-status${status === 'offline' ? ' is-offline' : ''}`} role="status">
      {message} Signed in as {user.email}.
    </p>
  )
}
