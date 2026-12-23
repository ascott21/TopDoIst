import { useEffect, useState } from 'react'

// A number box that saves as you type (whenever the text is a valid number
// in range), so the results update live and nothing depends on the box
// losing focus — Safari doesn't move focus when you click a button like
// Close, so a save-on-blur box could close without saving. A half-typed
// value ("", "-", "1.") just waits; on blur it's clamped into range, or put
// back if it isn't a number.
export default function NumberField({ value, onCommit, min, max, step = 1, suffix, label, width = '4.5rem' }) {
  const [draft, setDraft] = useState(String(value))
  // Follow outside changes (e.g. Reset), but not while the draft already
  // means the same number — that would eat a trailing "." mid-typing.
  useEffect(() => {
    setDraft((d) => (d.trim() !== '' && Number(d) === value ? d : String(value)))
  }, [value])
  const parse = (text) => {
    const n = Number(text)
    return text.trim() === '' || !Number.isFinite(n) ? null : n
  }
  const handleChange = (text) => {
    setDraft(text)
    const n = parse(text)
    if (n !== null && n >= min && n <= max && n !== value) onCommit(n)
  }
  const commit = () => {
    const n = parse(draft)
    if (n === null) setDraft(String(value))
    else {
      const clamped = Math.min(max, Math.max(min, n))
      if (clamped !== value) onCommit(clamped)
      setDraft(String(clamped))
    }
  }
  return (
    <label className="fc-field">
      <span>{label}</span>
      <span className="fc-field-input">
        <input
          type="number"
          inputMode="decimal"
          min={min}
          max={max}
          step={step}
          value={draft}
          style={{ width }}
          onChange={(e) => handleChange(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
        {suffix && <span className="fc-muted">{suffix}</span>}
      </span>
    </label>
  )
}
