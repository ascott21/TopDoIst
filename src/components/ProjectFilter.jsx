import { useMemo } from 'react'
import { orderProjectsLikeTodoist } from '../lib/projectTree'
import {
  includesSubprojects,
  isEverythingSelected,
  selectedIds,
  setSubprojects,
  toggleEverything,
  toggleProject,
} from '../lib/projectSelection'

// The project checklist: used for the Tasks view, the forecast, and each
// project group. A ticked project that has sub-projects gets a
// "+ subprojects" box to take all of them in or out at once.
export default function ProjectFilter({ projects, selection, onChange }) {
  const orderedProjects = useMemo(() => orderProjectsLikeTodoist(projects), [projects])
  const selected = useMemo(() => selectedIds(selection, projects), [selection, projects])
  const parentIds = useMemo(() => new Set(projects.map((p) => p.parent_id).filter(Boolean)), [projects])

  return (
    <div className="project-filter-list">
      <label className="checkbox-option checkbox-option-all">
        <input
          type="checkbox"
          checked={isEverythingSelected(selection, projects)}
          onChange={() => onChange(toggleEverything(selection, projects))}
        />
        All projects
      </label>
      {orderedProjects.map(({ project: p, depth }) => (
        <div
          key={p.id}
          className={`project-filter-row${depth > 0 ? ' checkbox-option-nested' : ''}`}
          style={{ '--project-depth': depth }}
        >
          <label className="checkbox-option">
            <input
              type="checkbox"
              checked={selected.has(p.id)}
              onChange={() => onChange(toggleProject(selection, p.id, projects))}
            />
            {p.name}
          </label>
          {selected.has(p.id) && parentIds.has(p.id) && (
            <label className="project-filter-subprojects">
              <input
                type="checkbox"
                checked={includesSubprojects(selection, p.id, projects)}
                onChange={(e) => onChange(setSubprojects(selection, p.id, e.target.checked, projects))}
                aria-label={`Include subprojects of ${p.name}`}
              />
              + subprojects
            </label>
          )}
        </div>
      ))}
    </div>
  )
}
