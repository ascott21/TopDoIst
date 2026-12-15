import { groupDisplayName } from '../lib/projectGroups'

// One-tap switching between project groups, at the top of the Tasks view.
// Only appears once there's a group to switch to. "Custom" shows while a
// one-off selection from Settings is in effect, to say that's what you're
// looking at; picking a group ends it.
export default function ProjectSwitcher({ groups, activeGroupId, customActive, onSelect }) {
  if (groups.length === 0) return null

  return (
    <div className="project-switcher" role="group" aria-label="Project group">
      {groups.map((g) => (
        <button
          key={g.id}
          type="button"
          aria-pressed={g.id === activeGroupId}
          className={g.id === activeGroupId ? 'is-active' : ''}
          onClick={() => onSelect(g.id)}
        >
          {groupDisplayName(g)}
        </button>
      ))}
      {customActive && (
        <button type="button" aria-pressed="true" className="is-active">
          Custom
        </button>
      )}
    </div>
  )
}
