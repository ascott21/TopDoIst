import { useMemo, useState } from 'react'
import { orderProjectsLikeTodoist } from '../lib/projectTree'
import {
  createProjectGroup,
  describeGroup,
  groupDisplayName,
  inheritedProjectIds,
  setGroupSubprojects,
  toggleGroupProject,
} from '../lib/projectGroups'

// Create, edit and delete project groups (see src/lib/projectGroups.js).
// Edits apply as you make them, like every other setting.
export default function ProjectGroupSettings({ groups, projects, onChange }) {
  const [newName, setNewName] = useState('')
  const [editingId, setEditingId] = useState(null)
  const orderedProjects = useMemo(() => orderProjectsLikeTodoist(projects), [projects])
  const flatProjects = useMemo(() => orderedProjects.map(({ project }) => project), [orderedProjects])

  function handleAdd(e) {
    e.preventDefault()
    if (!newName.trim()) return
    const group = createProjectGroup(newName)
    onChange([...groups, group])
    setNewName('')
    setEditingId(group.id)
  }

  function updateGroup(next) {
    onChange(groups.map((g) => (g.id === next.id ? next : g)))
  }

  return (
    <div className="project-group-settings">
      {groups.length > 0 && (
        <ul className="project-group-list">
          {groups.map((group) => {
            const name = groupDisplayName(group)
            const editing = group.id === editingId
            return (
              <li key={group.id} className="project-group">
                <div className="project-group-header">
                  {editing ? (
                    <input
                      type="text"
                      value={group.name}
                      onChange={(e) => updateGroup({ ...group, name: e.target.value })}
                      aria-label="Group name"
                    />
                  ) : (
                    <span className="project-group-name">{name}</span>
                  )}
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => setEditingId(editing ? null : group.id)}
                    aria-label={editing ? `Done editing ${name}` : `Edit ${name}`}
                  >
                    {editing ? 'Done' : 'Edit'}
                  </button>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => onChange(groups.filter((g) => g.id !== group.id))}
                    aria-label={`Delete ${name}`}
                  >
                    Delete
                  </button>
                </div>
                {editing ? (
                  <GroupProjects group={group} orderedProjects={orderedProjects} onChange={updateGroup} />
                ) : (
                  <span className="weight-hint">{describeGroup(group, flatProjects) || 'No projects yet'}</span>
                )}
              </li>
            )
          })}
        </ul>
      )}

      <form className="lead-time-add" onSubmit={handleAdd}>
        <input
          type="text"
          placeholder="New group name"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          className="lead-time-add-name"
          aria-label="New group name"
        />
        <button type="submit">Add</button>
      </form>
      <p className="weight-hint">
        Groups show up as buttons above your tasks, so you can switch sets of projects in one tap. A project added
        with its subprojects picks up new ones on its own.
      </p>
    </div>
  )
}

// The project tree for one group. A project covered by one above it shows
// ticked but locked; turn off "subprojects" on the one above to pick by hand.
function GroupProjects({ group, orderedProjects, onChange }) {
  const projects = orderedProjects.map(({ project }) => project)
  const members = new Map(group.projects.map((m) => [m.id, m]))
  const inherited = inheritedProjectIds(group, projects)
  const parentIds = new Set(projects.map((p) => p.parent_id).filter(Boolean))

  return (
    <div className="project-filter-list">
      {orderedProjects.map(({ project: p, depth }) => {
        const isInherited = inherited.has(p.id)
        const member = members.get(p.id)
        return (
          <div
            key={p.id}
            className={`project-group-row${depth > 0 ? ' checkbox-option-nested' : ''}`}
            style={{ '--project-depth': depth }}
          >
            <label className={`checkbox-option${isInherited ? ' is-inherited' : ''}`}>
              <input
                type="checkbox"
                checked={isInherited || Boolean(member)}
                disabled={isInherited}
                onChange={() => onChange(toggleGroupProject(group, p.id))}
              />
              {p.name}
            </label>
            {member && !isInherited && parentIds.has(p.id) && (
              <label className="project-group-subprojects">
                <input
                  type="checkbox"
                  checked={member.subprojects}
                  onChange={(e) => onChange(setGroupSubprojects(group, p.id, e.target.checked))}
                  aria-label={`Include subprojects of ${p.name}`}
                />
                + subprojects
              </label>
            )}
          </div>
        )
      })}
    </div>
  )
}
