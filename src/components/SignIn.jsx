import { useState } from 'react'
import { SIGN_IN_URL } from '../api/session'

// The signed-out screen. Pasting an API token still works, as a fallback
// and for local development, but its settings stay on this device.
export default function SignIn({ onSubmitToken, error, loading, checking, onRetry }) {
  const [value, setValue] = useState('')

  if (checking) {
    return (
      <div className="token-gate" aria-busy="true">
        <h1>TopDoist</h1>
        <p>Signing in…</p>
      </div>
    )
  }

  function handleSubmit(e) {
    e.preventDefault()
    if (value.trim()) onSubmitToken(value.trim())
  }

  return (
    <div className="token-gate">
      <h1>TopDoist</h1>
      <p>Sign in to rank your Todoist tasks. Your settings follow you to every device you sign in on.</p>
      <a className="sign-in-button" href={SIGN_IN_URL}>
        Sign in with Todoist
      </a>
      {error && (
        <p className="error" role="alert">
          {error}{' '}
          {onRetry && (
            <button type="button" className="link-button" onClick={onRetry}>
              Try again
            </button>
          )}
        </p>
      )}
      <details className="token-fallback">
        <summary>Use an API token instead</summary>
        <p>
          Find it under <strong>Todoist Settings &rarr; Integrations &rarr; Developer</strong>. It's stored only in this
          browser, and settings won't sync.
        </p>
        <form onSubmit={handleSubmit}>
          <input
            type="password"
            placeholder="Todoist API token"
            aria-label="Todoist API token"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <button type="submit" disabled={loading}>
            {loading ? 'Loading…' : 'Load tasks'}
          </button>
        </form>
      </details>
    </div>
  )
}
