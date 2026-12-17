import { useEffect, useRef } from 'react'

// Shown once, when a device that already has its own settings signs in and
// they differ from the synced ones. There's no "cancel": nothing syncs until
// one is picked, so it stays up.
export default function SyncChoice({ onChoose }) {
  const ref = useRef(null)
  useEffect(() => ref.current?.focus(), [])

  return (
    <div className="settings-overlay sync-choice-overlay">
      <div
        className="sync-choice"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sync-choice-title"
        tabIndex={-1}
        ref={ref}
      >
        <h2 id="sync-choice-title">Which settings do you want to keep?</h2>
        <p>The settings on this device are different from your synced ones. The ones you don't pick are replaced.</p>
        <button type="button" className="is-primary" onClick={() => onChoose(false)}>
          Use my synced settings
          <span>Replaces the settings on this device</span>
        </button>
        <button type="button" onClick={() => onChoose(true)}>
          Use this device's settings
          <span>Replaces them on all your devices</span>
        </button>
      </div>
    </div>
  )
}
