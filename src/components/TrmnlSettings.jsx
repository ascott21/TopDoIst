import { useEffect, useState } from 'react'
import { postToServer } from '../api/session'

const PLUGIN_FILE = '/topdoist-trmnl.zip'
const SETUP_HELP = 'https://github.com/ascott21/TopDoIst#trmnl'

function when(ms) {
  if (!ms) return null
  return new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

// Settings → TRMNL: the key a TRMNL screen uses to show your tasks, and the
// plugin to import there. Only for signed-in devices, since the key works
// through your Todoist sign-in.
export default function TrmnlSettings() {
  const [state, setState] = useState({ loading: true })
  const [newKey, setNewKey] = useState('')
  const [copied, setCopied] = useState(false)

  async function run(action) {
    setState((prev) => ({ ...prev, busy: true, error: '' }))
    try {
      const result = await postToServer('/api/trmnl/key', { action })
      setState(result)
      setNewKey(result.key ?? '')
      setCopied(false)
    } catch (err) {
      setState((prev) => ({ ...prev, loading: false, busy: false, error: err.message }))
    }
  }

  useEffect(() => {
    run('status')
  }, [])

  async function copy() {
    try {
      await navigator.clipboard.writeText(newKey)
      setCopied(true)
    } catch {
      // The key is selectable as a fallback.
    }
  }

  if (state.loading) return <p className="weight-hint">Checking…</p>

  return (
    <div className="trmnl-settings">
      {newKey ? (
        <div className="trmnl-new-key">
          <span className="weight-hint">Your new key. Copy it now: it won't be shown again.</span>
          <div className="trmnl-key-row">
            <input type="text" readOnly value={newKey} aria-label="TRMNL key" onFocus={(e) => e.target.select()} />
            <button type="button" onClick={copy}>
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      ) : (
        state.exists && (
          <p className="weight-hint">
            Key made {when(state.createdAt)}. {state.lastUsedAt ? `Last used ${when(state.lastUsedAt)}.` : 'Not used yet.'}
          </p>
        )
      )}

      <div className="trmnl-actions">
        {!state.exists ? (
          <button type="button" onClick={() => run('create')} disabled={state.busy}>
            Create TRMNL key
          </button>
        ) : (
          <>
            <button type="button" className="link-button" onClick={() => run('create')} disabled={state.busy}>
              Replace key
            </button>
            <button type="button" className="link-button" onClick={() => run('delete')} disabled={state.busy}>
              Delete key
            </button>
          </>
        )}
        <a href={PLUGIN_FILE} download>
          Download TRMNL plugin
        </a>
      </div>

      {state.error && <p className="error">{state.error}</p>}

      <p className="weight-hint">
        On trmnl.com, import the plugin under Plugins → Private Plugin → Import, then paste the key into its settings
        and pick a group. It shows that group's Up Next tasks, or its top three tasks when Up Next is empty. Replacing or
        deleting the key disconnects the screen. <a href={SETUP_HELP}>Setup help</a>
      </p>
    </div>
  )
}
