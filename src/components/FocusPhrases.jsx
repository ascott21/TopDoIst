import { useState } from 'react'
import { normalizeFocusPhrases } from '../lib/forecast/settings'

// The words that mark a calendar event as time blocked for tasks. One list,
// edited from Forecast settings or Look back.
export default function FocusPhrases({ phrases, onChange }) {
  const [draft, setDraft] = useState('')

  function handleAdd(e) {
    e.preventDefault()
    if (!draft.trim()) return
    onChange(normalizeFocusPhrases([...phrases, draft]))
    setDraft('')
  }

  return (
    <div>
      {phrases.length > 0 && (
        <ul className="hold-list">
          {phrases.map((phrase) => (
            <li key={phrase} className="hold-chip">
              {phrase}
              <button
                type="button"
                className="hold-remove"
                onClick={() => onChange(phrases.filter((p) => p !== phrase))}
                aria-label={`Remove ${phrase}`}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="lead-time-add" onSubmit={handleAdd}>
        <input
          type="text"
          placeholder="Add a word or phrase"
          aria-label="New focus block phrase"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="lead-time-add-name"
        />
        <button type="submit">Add</button>
      </form>
    </div>
  )
}
