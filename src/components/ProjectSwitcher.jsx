import { ALL_PROJECTS, CUSTOM_PROJECTS, groupDisplayName } from '../lib/projectGroups'

// One-tap switching between project groups, at the top of the Tasks view.
// Only appears once there's a group to switch to. "Custom" is the selection
// ticked by hand in Settings, so it's only offered when there is one.
export default function ProjectSwitcher({ groups, activeView, hasCustomSelection, onSelect }) {
  if (groups.length === 0) return null

  const options = [
    { id: ALL_PROJECTS, name: 'All' },
    ...groups.map((g) => ({ id: g.id, name: groupDisplayName(g) })),
    ...(hasCustomSelection ? [{ id: CUSTOM_PROJECTS, name: 'Custom' }] : []),
  ]

  return (
    <div className="project-switcher" role="group" aria-label="Project group">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={o.id === activeView}
          className={o.id === activeView ? 'is-active' : ''}
          onClick={() => onSelect(o.id)}
        >
          {o.name}
        </button>
      ))}
    </div>
  )
}
