import { useMemo, useState } from 'react'
import { orderProjectsLikeTodoist } from '../lib/projectTree'
import { createProjectGroup, groupDisplayName } from '../lib/projectGroups'
import { describeSelection } from '../lib/projectSelection'
import ProjectFilter from './ProjectFilter'

// Create, edit and delete project groups (see src/lib/projectGroups.js).
// Edits apply as you make them, like every other setting.
export default function ProjectGroupSettings({ groups, projects, onChange }) {
  const [newName, setNewName] = useState('')
  const [editingId, setEditingId] = useState(null)
  const orderedProjects = useMemo(() => orderProjectsLikeTodoist(projects).map(({ project }) => project), [projects])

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
                  <ProjectFilter
                    projects={projects}
                    selection={group.projects}
                    onChange={(selection) => updateGroup({ ...group, projects: selection })}
                  />
                ) : (
                  <span className="weight-hint">{describeSelection(group.projects, orderedProjects) || 'No projects yet'}</span>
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
