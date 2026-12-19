import { useDraggable } from '@dnd-kit/core'
import PriorityDot from './PriorityDot'
import CompleteCheckbox from './CompleteCheckbox'
import TaskIndicators from './TaskIndicators'
import DurationChip from './DurationChip'
import LeadConflictFlag from './LeadConflictFlag'
import { formatMinutes } from '../lib/duration'
import { taskUrl, formatProjectMeta, formatDue, formatOpens, isOverdue } from '../lib/taskDisplay'

function TaskRow({ task, breakdown, lead, showOpens, projectsById, sectionsById, isCompleting, onComplete, hasComments, hasSubtasks, openInDesktopApp, onWhen, whenTip }) {
  // Deliberately not sortable — this list is algorithmically ranked, not
  // manually reorderable. Dragging one out just needs a source; where it's
  // dropped (Up Next) is what makes it sortable.
  // A held task carries its hold label along, so the drop logic knows it
  // can also be dropped on Tasks to release the hold.
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: task.id,
    data: { heldBy: lead?.heldBy ?? null },
  })
  const dragProps = { ...attributes, ...listeners }

  const { minutes: durationMinutes, isDefault: durationIsDefault } = breakdown.duration
  const durationNote =
    durationMinutes === null ? ' (no duration)' : ` (${formatMinutes(durationMinutes)}${durationIsDefault ? ', default' : ''})`
  const title = [
    `priority: ${breakdown.priority.weighted}`,
    `due: ${breakdown.due.weighted}`,
    `staleness: ${breakdown.staleness.weighted}`,
    `duration: ${breakdown.duration.weighted}${durationNote}`,
    lead?.heldBy && `on hold: ${lead.heldBy} (drag to Tasks or Up Next to release)`,
    lead?.activeLabel && `lead: ${lead.activeLabel} → opens ${formatOpens(lead.opensAt)}`,
  ]
    .filter(Boolean)
    .join('\n')

  return (
    <tr
      ref={setNodeRef}
      className={`row-draggable${isDragging ? ' is-dragging' : ''}`}
      title={title}
      // The whole row starts a drag, with a mouse or a finger. A quick
      // click/tap still reaches the link or checkbox, and on touch a swipe
      // that moves before the hold completes scrolls the page as usual
      // (see the sensors in App.jsx).
      {...dragProps}
    >
      <td className="col-check">
        <CompleteCheckbox checked={isCompleting} onComplete={() => onComplete(task.id)} />
      </td>
      <td className="col-task">
        {/* A todoist:// link isn't a real page to load in a new tab — just
            a handoff to the desktop app — so target/rel only apply to the
            normal web link. */}
        <a href={taskUrl(task, { desktopApp: openInDesktopApp })} {...(openInDesktopApp ? {} : { target: '_blank', rel: 'noreferrer' })}>
          {task.content}
        </a>
        {task.labels?.length > 0 && (
          <span className="labels">
            {task.labels.map((l) => (
              <span key={l} className="label-chip">
                {l}
              </span>
            ))}
          </span>
        )}
        <div className="task-meta">
          <PriorityDot priority={task.priority} />
          <span className="task-meta-project">{formatProjectMeta(task, projectsById, sectionsById)}</span>
          <DurationChip task={task} />
          {onWhen && <WhenButton task={task} onWhen={onWhen} tip={whenTip?.(task.id)} />}
          <TaskIndicators hasDescription={!!task.description?.trim()} hasComments={hasComments} hasSubtasks={hasSubtasks} />
          <LeadConflictFlag lead={lead} />
        </div>
      </td>
      {showOpens ? (
        // "Not yet" rows: when it opens is the headline, due date beneath —
        // one column rather than two, so it still fits on a phone.
        <td className="col-opens">
          {formatOpens(lead?.opensAt)}
          <span className="opens-due">{task.due ? `due ${formatDue(task.due)}` : 'no due date'}</span>
        </td>
      ) : (
        <td className={isOverdue(task.due) ? 'due-overdue' : undefined}>{formatDue(task.due)}</td>
      )}
    </tr>
  )
}

// A small calendar after the duration: opens the Forecast with this task
// searched for. Its tip says when it was planned the last time the
// Forecast was open.
function WhenButton({ task, onWhen, tip }) {
  const label = tip ? `${tip} — open in the Forecast` : 'When will I work on this? Open in the Forecast'
  return (
    <button
      type="button"
      className="task-when"
      title={label}
      aria-label={`When will I work on ${task.content}? ${tip ? `${tip}. ` : ''}Opens the Forecast`}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onWhen(task.id)
      }}
    >
      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
        <rect x="2.5" y="3.5" width="11" height="10" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <path d="M2.5 6.6h11M5.5 2v3M10.5 2v3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    </button>
  )
}

export default function TaskTable({
  ranked,
  projectsById,
  sectionsById,
  completingIds,
  onComplete,
  taskIdsWithComments,
  taskIdsWithSubtasks,
  emptyMessage,
  openInDesktopApp,
  leadById,
  showOpens = false,
  onWhen,
  whenTip,
}) {
  if (ranked.length === 0) {
    if (emptyMessage === null) return null
    return <p className="empty">{emptyMessage ?? "No tasks left in the list — everything's either done or in Up Next."}</p>
  }

  return (
    <table className="task-table">
      <thead>
        <tr>
          <th className="col-check" aria-hidden="true"></th>
          <th className="col-task">Task</th>
          <th>{showOpens ? 'Opens' : 'Due'}</th>
        </tr>
      </thead>
      <tbody>
        {ranked.map(({ task, breakdown }) => (
          <TaskRow
            key={task.id}
            task={task}
            breakdown={breakdown}
            lead={leadById?.[task.id]}
            showOpens={showOpens}
            projectsById={projectsById}
            sectionsById={sectionsById}
            isCompleting={completingIds.has(task.id)}
            onComplete={onComplete}
            hasComments={taskIdsWithComments.has(task.id)}
            hasSubtasks={taskIdsWithSubtasks.has(task.id)}
            openInDesktopApp={openInDesktopApp}
            onWhen={onWhen}
            whenTip={whenTip}
          />
        ))}
      </tbody>
    </table>
  )
}
