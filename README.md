# TopDoist

A small dashboard that scores and ranks your Todoist tasks so you can see
what to work on next.

It's read-mostly by design: it fetches your active tasks, computes a score
for each one, and shows them ranked. It never writes priorities, due dates,
or content back to Todoist. Three things it does write: checking a task off
directly from here (see below), applying/removing the "Up Next" label
when you drag a task in or out of that section (see [Up Next](#up-next)),
and removing hold labels when you drag a task out of On hold (see
[Lead times](#lead-times-not-yet)) — all because that's the point of using the app for anything beyond looking.

## How scoring works

Each task's score is a weighted combination of four signals, each first
normalized to its own small range and then scaled by its weight × 20. With
the default weights (priority 1, due 2, staleness 0, duration 0), each
signal can contribute up to roughly 20 and 40 points respectively. Staleness and duration default to off (0)
but are there if you want them — turn their sliders in Settings to start
factoring in how long a task has sat idle, or how long it'll take. The exact formula lives in `src/lib/scoring.js`; this
just walks through it.

### Priority

Todoist's P1-P4 flag, weighted so each tier is worth double the one below
it (P4=1, P3=2, P2=4, P1=8), normalized against the top so P1 still maxes
out at 1.0:

```
priorityScore = 2^(todoistPriority - 1) / 8
```

(Todoist's API represents P1 as `4` and P4 as `1` internally, hence the
`- 1` to get a 0-indexed rank first.) That gives P4=0.125, P3=0.25, P2=0.5,
P1=1.0 — P4 no longer scores exactly zero, since "zero" isn't expressible
in a pure doubling ratio, but it's a small share (1/8th of P1's).

### Due date urgency

This is the only signal that can exceed 1, so overdue tasks can genuinely
dominate the ranking. It's driven by precise **hours** until due — using
the task's actual due time when it has one, or 23:59:59 local time on the
due date when it doesn't — not by which whole day it falls on. That's what
makes "due today" reliably outscore "due tomorrow," and an earlier time
outscore a later time on the same day, at any distance out:

- **Overdue**: starts at 1.0 the moment it's overdue and climbs toward 2.0
  as more hours pass — `1 + hoursOverdue / (14 × 24)`, capped at 2.0. So a
  task 14+ days overdue is maxed out.
- **Due within the next week**: one continuous line from 1.0 (due right
  now) down to 0.3 (due in exactly 7 days) — so, for example, something
  due in 6 hours scores higher than something due in 30 hours, which
  scores higher than something due in 50 hours, and so on continuously
  rather than in whole-day steps.
- **Due more than a week out**: keeps decaying slowly, floored at 0.1 so it
  never hits zero.
- **No due date at all**: a true zero — no due date means no due-date
  urgency, full stop. Staleness (below) is what surfaces these instead.

### Staleness

How long ago the task was created, so an old task with no due date doesn't
sit buried forever just because it never got scored on urgency:

```
stalenessScore = min(daysSinceCreated / 30, 1)
```

It grows linearly and caps out at 1.0 once a task is 30+ days old. A
brand-new task contributes essentially nothing here; a month-old (or older)
one contributes its full share.

### Duration

How long the task is estimated to take, from Todoist's own duration field.
Longer always means a higher raw score, on a log curve so each doubling
adds about the same amount instead of every extra minute counting
equally:

```
durationScore = log2(1 + min(minutes, 240) / 15) / log2(17)
```

That's 0 for no time at all, about 0.25 at 15m, 0.39 at 30m, 0.57 at 1h,
0.78 at 2h, and a full 1.0 from 4 hours up. A duration set in days counts
as one 8-hour workday per day, so it's always at the cap.

This is the one weight that can go **negative** (its slider runs -3 to
3). Positive pushes long tasks up the list; negative pushes them down, so
quick tasks float to the top instead.

A task with no duration scores 0 here, whichever way the weight points —
unless you set a **default duration** in Settings, in which case it's
scored as if it had that duration. The score tooltip says when a default
was used.

### Putting it together

```
total = (priorityScore  × priorityWeight  × 20)
      + (dueScore       × dueWeight       × 20)
      + (stalenessScore × stalenessWeight × 20)
      + (durationScore  × durationWeight  × 20)
```

Hovering a row in the task table shows a tooltip with that task's actual
per-component numbers, so you can see exactly why it landed where it did.

## Lead times (Not yet)

Todoist has no start date, so TopDoist uses **lead-time labels** instead: a
label that says how far ahead of its due date a task can be started. Until
then, the task sits in a collapsed **Not yet** section under the ranked list
(with a count, e.g. "Not yet · 5"), sorted by when each one opens. Once a
task opens, it moves into the ranked list and scores exactly like any other
task — a lead time only decides *whether* a task shows, never its score.

Defaults (editable in Settings):

| Label | Opens |
|---|---|
| `SameDay` | at midnight on the due date |
| `AtTime` | 1 hour before the due time (midnight of the due day if it has no time) |
| `Lead3` | 3 days before the due date, at midnight |
| `Lead7` | 7 days before |
| `Lead30` | 30 days before |

- Label matching ignores case.
- A task with **no lead-time label, or no due date**, always shows, as before.
- **Overdue** tasks are always past their opening, so they always show.
- **Up Next overrides it**: a task you've put in Up Next stays there even if
  it hasn't opened yet. You can also drag a task straight out of Not yet
  into Up Next.
- **Hold labels** (default: `waiting`) take a task out of the ranked list
  *regardless* of its due date or lead time — even if it's overdue, or has
  no due date — until you take the label off. Held tasks get their own
  collapsed **On hold** section between Tasks and Not yet (e.g.
  "On hold · 3"), ranked by score like the main list and showing their due
  date as usual. Up Next still overrides a hold.
- **Dragging a task out of On hold releases it**: drop it on Tasks and its
  hold label(s) are removed in Todoist, so it ranks like any other task (or
  moves to Not yet, if a lead time still hasn't opened). Drop it on Up Next
  instead and it gets the Up Next label and loses its hold label(s) in the
  same write, so it won't fall back into On hold if you later send it down
  from Up Next.
- **Two or more lead-time labels** on one task is always a tagging mistake.
  The *longest* lead wins (so the mistake errs toward visible-and-fixable,
  not hidden), and the task gets a small orange **⚠ 2 leads** flag.
- Recurring tasks work naturally: Todoist advances the due date to the next
  occurrence, so the opening moves with it.
- Whether a task has opened is re-checked every minute, not just on each
  Todoist poll.
- Hovering a row shows which lead label is in effect and when it opens.

## Up Next

Drag a task into the **Up Next** section to pull it out of the ranking and
line it up manually instead.

Dragging a task in (or hitting the ↓ next to it, to send it back down to
the ranked list) actually applies (or removes) an **"Up Next" label** on
the task in Todoist — this is the one place besides marking a task
complete where the app writes back. That means which tasks are in Up Next
is the same everywhere you sign in, not just this browser: label a task
from your phone's Todoist app directly and it'll show up here too. Just
before writing, the task's current labels are read back from Todoist, so a
label added elsewhere in the meantime (by an automation, say) is kept.

Positions are relative to the tasks you can see. While a
[project group](#project-groups) or filter is hiding part of Up Next, dragging
only rearranges the visible tasks; the hidden ones keep their order.

Each item also shows its due date, same formatting as the ranked table
(including overdue styling) — a task with no due date just shows nothing
there. Besides matching the ranked table, this is what makes it obvious
when a recurring task has looped back around with a new due date (see
below) instead of it just quietly showing back up unexplained.

Manual **order** within Up Next is different — Todoist has no concept of a
custom order within a label, so drag-to-reorder is a TopDoist setting. It
[syncs](#sign-in-and-syncing) when you're signed in and is never written to
Todoist. A task that's in Up Next because of its label but has no saved position yet
(e.g. it was labeled on another device) gets appended in score order until
you drag it somewhere specific.

On a mouse or trackpad, click-drag anywhere on the row. On touch, the drag
zone is deliberately confined to the small leading circle instead of the
whole row — otherwise your finger swiping down the middle of a task to
scroll the page would get mistaken for a drag. That circle doubles as a
"mark complete" checkbox on both: a plain tap/click checks the task off in
Todoist and removes it from the list; a press-and-hold-then-move picks it
up to drag. The brief hold before a drag starts is what lets a tap still
reach the checkbox instead of always starting a drag.

Completing a **recurring** task that's in Up Next also strips the Up Next
label. Todoist doesn't actually remove a recurring task when you close it
— it just advances the same task to its next occurrence, labels and all —
so without this it would silently reappear in Up Next with a new due date
right after you finished it. This is best-effort: the completion itself
never fails because of it, so on the rare chance the label write fails,
the task just falls back to reappearing in Up Next like it would have
before.

### Time queued

The Up Next header adds up the durations of everything in it, e.g.
"≈ 2h 45m queued", so you can tell when you've lined up more than fits in
your day. Tasks without a duration of their own are counted at the
default duration when one is set ("· 2 at default 30m"), or left out and
counted as "unestimated" when it isn't. The total doesn't show until at
least one task in Up Next has a duration (its own or the default).

## Project groups

A project group is a saved set of projects, like "Work" or "Home". Once you've
made one (Settings → Project groups), a row of buttons appears above Up Next,
one per group. One tap switches the Tasks view, Up Next included.

- A project can be in as many groups as you like. For a button that shows
  everything, make a group and tick "All projects"; projects you create later
  are included too.
- A task whose project isn't in the showing group is out of sight. Inbox is
  the usual one to remember.
- Until you pick a group, everything shows and no button is highlighted.
- Changing the checklist under Settings → Project while a group is showing
  makes a one-off copy and leaves the group alone. A **Custom** button says
  that's what you're looking at; pick a group and it's gone.
- Which group is showing is remembered per device, so one computer can stay
  on Work while your phone stays on Home. That part is meant to stay per
  device. The groups themselves [sync](#sign-in-and-syncing).
- The Forecast isn't affected: it has its own project setting.

### Picking projects

Groups, the Tasks checklist and the Forecast's all use the same picker.
Ticking a project brings its subprojects along, and a **+ subprojects** box
next to it takes them all in or out at once. While it's on, subprojects are
looked up fresh each time, so one you create later is included on its own.
Unticking a single subproject turns the box off and keeps the others ticked.

## Sign-in and syncing

Signing in with Todoist makes your settings the same on every device you sign
in on.

- **Synced:** weights, default duration, lead times, hold labels, the
  shared-project rule, hiding subtasks, project groups, the Up Next order, and
  everything in Forecast settings, including the calendar address.
- **Per device:** which project group (or one-off selection) is showing, Tasks
  or Forecast, which sections are open, and opening links in the desktop app.

A change is sent about a second after you make it. Other devices check once a
minute and whenever you come back to the tab. Each setting is kept separately
and the latest change to it wins, going by when it was made rather than when
it arrived. Without a connection, changes are kept and sent later.

The first device to sign in supplies the synced settings. Another device that
already has its own, different settings asks which to keep.

**How it works.** Todoist hands the server (`api/_server/auth.js`) an access
token that lasts an hour and a refresh token for getting the next. The refresh
token never leaves the server. The browser gets only the current access token,
which it uses to call Todoist directly, so your tasks don't pass through the
server. A random, HttpOnly cookie identifies the browser and lasts 180 days
from last use. Everything stored about you is encrypted with a key that isn't
in the database. Signing out of your last device deletes the stored Todoist
access, unless a [TRMNL key](#trmnl) is using it; synced settings are kept
for next time.

If the database is down, a device keeps working until its current token runs
out (up to an hour).

## TRMNL

TopDoist can show your tasks on a [TRMNL](https://trmnl.com) e-ink screen,
in any size: full, half (either way) or a quarter.

**What it shows.** Pick a project group or a project in TopDoist, under
Settings → TRMNL → **Show on the screen**. If any of its tasks are in Up Next, the screen shows those, in your
Up Next order, under a solid black **UP NEXT** heading. If none are, it shows
the top three tasks from the ranked list under an outlined **TOP TASKS**
heading. Each task shows its name, project, due date and priority (P4, Todoist's
default, is left out). The full and half screens show up to 5 Up Next tasks
and the quarter screen 3; the heading gives the total. On hold and Not yet
tasks never appear in Top tasks, and your synced weights, lead times, hold
labels and shared-project rule all apply, as in the app.

**Setting it up**

1. In TopDoist (signed in with Todoist), open Settings → TRMNL, choose
   **Create TRMNL key** and copy it. It's shown only once.
2. Choose **Download TRMNL plugin** there.
3. On trmnl.com, go to Plugins → Private Plugin → **Import new**, and pick the
   downloaded file.
4. In the new plugin's settings, paste the key into **TopDoist key** and save.
5. Back in TopDoist, pick a group or project under **Show on the screen**.
6. Add the plugin to a playlist, or to a mashup for a half or quarter screen.

TRMNL fetches every 15 minutes, so changes show up at the next refresh.
Replacing or deleting the key in TopDoist disconnects the screen. Problems
(a deleted key, Todoist being down) are shown on the screen itself.

**How it works.** TRMNL fetches `GET /api/trmnl` with the key. (Adding
`?show=` with `group:<id>`, `project:<id>` or a group or project name
overrides the choice in Settings.) The server ranks your tasks with the
same code as the app (`src/lib/taskLists.js`), in your Todoist time zone. Only
a hash of the key is stored, and a key keeps the server's Todoist access alive
even when no device is signed in.

The plugin's layouts are in `trmnl/`. Edit `_layout.liquid` and `_row.liquid`
(or the sizes in `build.mjs`), then run `node trmnl/build.mjs` to rebuild
the four layouts and `public/topdoist-trmnl.zip`.

## iPhone widget

`scriptable/TopDoist.js` is a widget for [Scriptable](https://scriptable.app)
(free) showing the same list as the TRMNL screen: a group's Up Next tasks, or
its top three when Up Next is empty. It comes in medium (3 tasks), large (5)
and Lock Screen sizes (the top task's name, styled like the built-in widgets), in
light and dark. Tapping a task opens it in Todoist.

1. In Scriptable, make a new script named **TopDoist** and paste in the file.
2. Run it once and choose **Enter key**. Paste the key from TopDoist,
   Settings → TRMNL. It's kept in the iPhone's Keychain.
3. Add a Scriptable widget, edit it, choose **TopDoist** as the script, and
   type a project group or project name as the **Parameter** (for example
   `Work`). Leave it empty to use the choice in Settings → TRMNL.

Each widget can have its own Parameter, so you can have a Work widget on a
Home Screen page or Lock Screen tied to a Focus and a Non-work one elsewhere.
iOS decides when widgets refresh, usually every 15 to 60 minutes. Without a
connection, the widget shows the last list it loaded, marked "Offline".

The widget shares the TRMNL key, so replacing that key means entering the new
one in Scriptable too.

## Live updates

The app quietly re-fetches from Todoist every 15 seconds, so a task added
or changed elsewhere — the Todoist app on your phone, say — shows up here
on its own, no manual Refresh needed. A few things keep this cheap and
out of your way:

- It's paused whenever the tab isn't visible, and catches up immediately
  the moment you switch back rather than waiting out the rest of the
  interval.
- It's paused while a drag, a completion, or an Up Next label write is in
  progress, so a poll landing mid-action can't step on it.
- Only one runs at a time.
- A failed background poll fails quietly rather than flashing an error, and
  the next ones wait longer: up to 5 minutes, or as long as Todoist asks when
  it's getting too many requests. If they keep failing, a line at the top
  says how old the list is.

Each refresh takes four requests, plus one for every further 200 tasks. Who
you are is asked only once per sign-in: that's a "full sync" request, which
Todoist limits to 100 per 15 minutes for your whole account, and every open
tab and device adds to it.

## Settings

The gear icon opens a settings panel. Each section has the same
collapsible header as the main page (all start open; collapsed sections
are remembered in this browser), and sections with a "Reset to defaults"
keep it in the header so it works even while collapsed. The sections:

- **Shared project tasks** — how to handle tasks in projects you share with
  other people: include everyone's, include only unassigned tasks plus
  your own, or only tasks assigned to you. This has no effect on tasks in
  your own (non-shared) projects — those always show.
- **Project groups** — create, edit and delete the sets of projects you can
  switch between above your tasks. See [Project groups](#project-groups).
- **Project** — a checklist to show only the projects you check; there's
  an "All projects" master checkbox too, and "+ subprojects" boxes (see
  [Picking projects](#picking-projects)). This applies to Up Next as well
  as the ranked table — a task in an unchecked project stays hidden even
  if it's labeled Up Next.
- **Subtasks** — "Hide subtasks" keeps every subtask (anything with a
  parent task in Todoist) out of the ranked table, On hold and Not yet, so only
  top-level tasks get ranked. Off by default. A subtask you've already put
  in Up Next stays there, the same way Up Next overrides lead times and
  holds.
- **Weights** — sliders for the four scoring signals described above
  (Duration runs negative to positive; the rest start at zero). Changes
  re-rank instantly using the tasks already loaded (no need to refetch).
- **Default duration** — minutes to assume for any task with no duration
  set in Todoist, used by the Duration weight and the Up Next total.
  Blank (the default) means none. It never shows up as a task's own
  duration and never gets written back to Todoist.
- **Lead times** — which labels hold a task in Not yet, and for how long
  (a number plus days or hours). Edit in place, remove, or add your own
  (your Todoist labels are offered as suggestions). "Reset to defaults"
  restores the five above. (This replaced the old label bonuses, which
  added flat points to a task's score.)
- **Hold labels** — labels (default `waiting`) that put a task in On hold
  until the label is removed. Add or remove them; "Reset to defaults"
  restores `waiting`.
- **Links** — "Open tasks in the Todoist desktop app" switches every task
  title from a `https://todoist.com/...` link to a `todoist://task?id=...`
  one, which the desktop (and mobile) app registers itself as the handler
  for, so it opens straight into the native app instead of a browser tab.
  Off by default and **not** synced anywhere: it's stored in this
  browser's `localStorage`, so it's a per-device choice on purpose. Turn it on only on a machine that actually has the
  Todoist desktop app installed — anywhere else, clicking a task will do
  nothing, since there's no page to fall back to and no way for this app
  to detect whether a handler is registered before you click.

Each task's project (and section, if it's in one) shows in small type
under its title, followed by its duration with a small clock icon (e.g. "30m", or "2d" for one
set in days) when it has one in Todoist. A small document icon there means the task has a
description; a speech-bubble icon means it has comments; a small branch
icon means it has at least one open subtask (shown whether or not
subtasks are hidden) — no counts, just a nudge that there's more worth a
look before you start it. The subtask icon is as current as the task list,
since it's worked out from the tasks themselves. The
description icon is always current (it comes free with every task); the
comments icon is refreshed only on a full load or manual Refresh, not on
every 15-second background poll — see [Live updates](#live-updates) for
why (Todoist's task data doesn't include a comment count, so checking
means one extra request per project, too much to do every 15 seconds).

The Due column reads relative to today ("Today," "Tomorrow," "in 3 days,"
"3 days ago") within a week either direction, and a calendar date beyond
that — see [How scoring works](#how-scoring-works) for the exact
breakpoints. When a task has an actual time set (not just a date), it's
appended, e.g. "Today at 3:00 PM" — never fabricated for a task that's only
due on a date.

## Collapsible sections

Up Next, Tasks (the ranked list), On hold, and Not yet each have the same
header — a chevron, the section name, and a count — and click/tap to
collapse or expand. Each remembers its state in this browser; by default Up
Next and Tasks start open and On hold and Not yet start closed. On hold and
Not yet only appear when they have something in them. A few details:

- Up Next's queued-time total stays in its header while collapsed.
- A collapsed Up Next is still a drop target: drop a task on its header and
  it's added at the end.
- While searching, any section with matches opens on its own, so a match is
  never hidden behind a collapsed header (Up Next isn't searched).

## Search

The search box above the ranked table filters it as you type, matching a
task's title, description, or labels (case-insensitive, substring match —
no need for exact wording). It searches the ranked list, On hold, and Not yet
— On hold and Not yet open automatically while a search has matches there. Up Next is short and
manually curated, so there's nothing there worth searching.
Clearing the box (or the × next to it) brings everything back.

## Forecast

The **Forecast** tab (switch between Tasks and Forecast under the header)
shows how booked each work day is for the next few weeks, combining your
calendar with your Todoist tasks, so you can see a crunch coming. Like the
rest of the app it only reads: it never moves or reschedules anything.

### How a day's task time is worked out

```
work hours (per weekday; today starts from now)
− meetings          busy calendar events, overlaps merged
− short gaps        free stretches shorter than the minimum gap (default 30 min)
− reserved time     lunch etc., taken wherever it fits
= task time
```

Which events count:

| Event | Takes time? |
|---|---|
| Accepted, or you're the organizer | yes |
| Tentative, or not answered yet | yes |
| Declined | no |
| Shown as "Free" (TRANSP:TRANSPARENT) — most all-day events | no |
| Focus block: the title contains one of your phrases (default `[task]`) | no — that's time you've blocked *for* tasks, which the tasks already count |
| All-day and "Busy" (e.g. out of office) | the whole day |

Declined/tentative is read from your attendee response, matched by your
address (set it in Forecast settings; Google primary calendars name
themselves after your address, so it's often found automatically).

### How tasks claim time

Tasks in the forecast's projects (by default a project named **Work** and
everything nested under it) each need their Todoist **duration**, or the
forecast's default (30 min) when they have none. Each task can only be worked between its start and
its due date:

- **Start**: its lead-time label (`Lead3` etc., same labels and settings as
  the Tasks view). With no lead label, a one-off task can start today; a
  repeat of a recurring task can start the day after the previous one is due.
- **Due**: its due date. When it's due at a time, it can only use the task
  time *before* that time on its due day (a 3h task due Tuesday at 10am
  gets only the free time before 10 on Tuesday; the rest has to happen
  earlier). If there's none — an 8am agenda, or a morning of meetings — it
  has to be done the day before. A lead time in hours (e.g. `AtTime`)
  likewise only gets the time *after* it opens on its first day. Reserved
  time (lunch) has no clock time, so it's taken proportionally out of each
  part of the day.
- **No time at all** between its start and due (a `Lead3` task due first
  thing Monday, with Friday a holiday): it starts early instead, on the last
  work day before its start, marked with an amber **early** tag ("start
  early · no work time Fri – Sun" in its details). Tasks waiting on a
  blocker don't move earlier.
- **Recurring tasks** are projected forward by reading their repeat pattern
  ("every other monday at 12pm", "every 2nd thursday", "every 25th", "every
  dec 31", …). Patterns that can't be read are listed at the bottom of the
  forecast, and only their next occurrence counts.
- **Overdue** tasks go first, as soon as possible: today's free time, then
  tomorrow's, until they're done.
- **After hours**: once today's work day is over, tasks still due today move
  to the next work day (right after anything overdue), and on to the day
  after if that one is full. They still read "due today", and their due date
  in Todoist doesn't change.
- **Dependencies** (`Blocked by:` links in the description, as written by the
  dependency automation): a blocked task starts no earlier than its
  blocker's planned finish. A chain is balanced as a whole — the chain's
  combined window is split between its tasks in proportion to their hours.
  A blocker outside the forecast's projects (or on hold) holds the blocked
  task until the blocker's due date. A recurring blocker only blocks when
  it's due on or before the blocked task (same rule as the automation).
- **Subtasks** count on their own; a parent with open subtasks only adds
  whatever its duration (or the default) has beyond theirs. A subtask with
  no due date uses its parent's, repeat pattern included, along with the
  parent's lead-time label (unless it has its own), hold label and blockers.
  When the parent repeats, a one-off subtask with its own date only comes
  off the current repeat. An on-hold subtask still comes off its parent's
  time: that part of the work is waiting too.
- **On hold** (hold labels, e.g. `waiting`): left out by default. Turn on
  *Count on-hold tasks* in Forecast settings to include them back-loaded:
  each is assumed to free up for its last few work days before it's due
  (default 2), and only uses those.
- **Not counted**: tasks with no due date (and on-hold tasks, unless
  counted) — both are listed at the bottom of the forecast.

Then the work is **leveled**: each task goes on the least booked days in its
window, so that days end up as evenly booked (as a % of their task time) as
the deadlines and the minimum block allow. Under the hood it repeatedly
re-places one task at a time against everyone else's load until nothing
improves (every move lowers Σ load² ÷ task time, so peaks get pushed down
wherever any task has room to move).

- **Minimum time block** (default 20 min): a task is never split into pieces
  shorter than this. So anything under twice the minimum stays whole on one
  day — with the default, a 30-minute task does — and longer ones can split. It only limits splitting: a 5-minute
  task still counts as 5 minutes. (A task too long for any single day in its
  window is split anyway.) Overdue work follows the same rule. Set it to 0 to
  spread tasks like liquid: perfectly even days, but made of slivers.
- **Earliest day wins** when several are about even (within 5% of a day's
  task time), unless that would overbook it.
- **Tasks stay put**: the forecast is recalculated every minute as today's
  time runs down, so each task keeps the day it was last shown on unless
  another is clearly less booked (by 10% of a day's task time), its day is
  overbooked, or it no longer fits there. The last plan is remembered in
  this browser (task ids, dates and hours only), so two devices can show a
  task on different days. The day is a suggestion either way — nothing is
  written to Todoist.

Crunches are worked out from hours and due dates, not from where
leveling put each task, so the minimum block barely touches them.

#### Buffer for unplanned work

The **buffer** (Forecast settings → Tasks, default 0%) keeps room for work
that isn't on the list yet: at 25%, every 2h of planned tasks takes another
30 min of that day's task time. It's a property of the day, not of any task,
so it's shown on its own everywhere and tasks always show their own length.
It does count toward free time, the day colors and Crunches, and
planning leaves room for it on each day. (It replaces the older *estimate
factor*; a saved factor of 1.25 becomes a 25% buffer.)

### What it shows

- **Headline**: hours of task work due in the weeks shown (overdue
  included), with any early work on tasks due later listed separately. Only
  the second depends on how work is planned, so settings like the minimum
  time block can move it but not the first. Together they're the weeks'
  Tasks totals. With a buffer, its total is listed below them.
- **Each day**: a bar of the work day (meetings, short gaps, reserved,
  tasks, buffer, free) and the numbers that add up to the work day:
  **Busy** (meetings + reserved time + gaps too short to use), **Tasks**
  (planned task work), **Buffer** (when there is one; a lighter shade of
  the task color in the bar) and **Free** (task time left over — negative when
  the day is overbooked). Free turns yellow under 2 hours and red under 0
  (both adjustable). Week headers show the same totals. Click a day
  to see which tasks are claiming its time and which events count (ignored
  events are struck through with the reason). Today's list drops each event
  once it's over. A day's tasks show just their names, each marked when
  that day is its due day (a ringed amber dot), the last work day before
  it's due when the due day itself has no time for it (a hollow amber ring
  — due 8am Monday, planned Friday), or after it (a red "!" — overdue, or
  rolled over from a day that's over). Tap the space to the
  right of a name (or its arrow) for the details: priority, start date (only
  when it's after today), due date, total time
  ("30m total (default)" when it's using the default duration) and a small
  bar for a task split over several days — one segment per session, as wide
  as its share of the hours, this session dark, earlier ones light and later
  ones outlined — with "part 2 of 3 · next Thu, Dec 24" or "final block".
- **Search** ("When will I work on…?"): find any task by its title or
  project. A card shows the task with its project, duration and due date,
  and a list of its sessions; every day it's planned on opens, with its
  rows highlighted and its share of each bar outlined, and the other days
  fade. Tasks the forecast doesn't have say why (no due date, on hold, not
  in its projects). A parent's card also lists its open subtasks, each
  with its own sessions or why it has none, and all of their days are
  highlighted; the parent's own sessions show only when it has time beyond
  its subtasks. On the Tasks view, the small
  calendar icon after a task's duration opens the Forecast with that task
  searched for; hovering it says when it was planned the last time the
  Forecast was open.
- **Crunches**: date ranges where the work that has to start *and* finish
  inside the range is more than the task time in it — or a single task
  that can't fit its own window (usually a mid-day due time). No amount of
  shuffling fixes these, so they're listed with how many hours short they
  are and the biggest tasks involved.

Crunches and each week are collapsible, like the Tasks view's
sections (everything starts open; remembered in this browser). A
collapsed week keeps its totals in view, plus a count
of red and yellow days.

### Look back

**Look back**, a link at the foot of the Forecast, compares past work days with
the tasks you checked off: how much of your open time went to tasks, and how
much is unaccounted for. Pick last month, the last 3 or 12 months, or any dates
up to yesterday, and show the results by week or month.

```
open time      work time − meetings − reserved time, as on the Forecast
− tasks        checked off in that week or month
= unaccounted
```

- **Focus blocks** are open time. The phrases that mark them are the
  Forecast's own list. Each report shows the events that matched, so you can
  untick a wrong one, and other busy events of 2 hours or more, so you can tick
  one that was missed. Those corrections stay in this browser.
- **Short gaps** (under the Forecast's minimum gap) are shown on their own line
  by default, or count as open or busy time.
- **Days off** are work days taken up by a single busy event. They're left out,
  and so are tasks checked off in a week with no work days at all. All-day
  "Work from …" events don't count as days off here. A holiday that isn't on
  the calendar counts as a work day.
- **Tasks** come from Todoist's activity log, since its list of completed tasks
  leaves out each repeat of a recurring one. Only tasks you checked off count,
  in the Forecast's projects, in the week you checked them off. Repeats count
  once a day, a task checked off twice counts once, and a parent only adds what
  it has beyond its subtasks. On Todoist's free plan the log covers only the
  last week.
- **Durations** are the ones the log has. It doesn't have them for older
  completions; those use the task's current duration if it's recurring and
  still active, otherwise the default. Time that comes from the default is
  shown separately, along with what a default 15 minutes longer would give.
- **Archived projects**: Todoist takes a project out from under its parent when
  it's archived, so "Work and its sub-projects" can't find it. Archived projects
  with tasks in the dates shown are listed for you to tick.

**Suggested buffer** is unaccounted time as a percentage of task time, to the
nearest 5%: the same thing the Forecast's [buffer](#buffer-for-unplanned-work)
means. Short gaps never count toward it, since the Forecast never plans tasks
into them. It needs at least 10 work days. It's likely on the high side, because
unaccounted time also includes breaks and tasks that ran long, and it depends a
lot on the default duration while many tasks don't have their own.

The calculations are in `src/lib/forecast/lookBack.js`.

### Calendar connection

The calendar comes in through its **secret iCal address** (Google
Calendar: Settings → your calendar → Integrate calendar → *Secret address
in iCal format*; Outlook and iCloud addresses work too). Browsers can't
read those feeds directly (no CORS), so a small Vercel function,
`api/ical.js`, fetches it on the page's behalf. It only answers people
signed in with Todoist, only fetches from Google, Outlook and iCloud
calendar hosts over HTTPS (so it can't be used as an open proxy), stops at
10 MB, takes the address in a POST body rather than the URL (so it stays out
of request logs), and never caches. `npm run dev` serves the same endpoint
without the sign-in check. If you're signed in, the address
[syncs](#sign-in-and-syncing), encrypted; otherwise it stays in this browser. The feed is refreshed every 10 minutes
while the Forecast is open, and with the Refresh button.

The iCal reader (`src/lib/forecast/ical.js`) handles time zones (including
Outlook's Windows zone names), all-day events, repeating events
(daily/weekly/monthly/yearly with intervals, counts, end dates, "2nd
Tuesday", "last weekday of the month"), skipped occurrences, and single
occurrences that were moved or cancelled.

### Forecast settings

The gear opens Forecast settings while the Forecast is showing: calendar
address and your email, focus block phrases, work hours per weekday, the
minimum usable gap, reserved time, default duration, buffer,
minimum time block, whether on-hold tasks count (and for how many work
days), how many weeks to look ahead (default 4), the
yellow/red free-time thresholds, and which projects count. Lead-time labels, hold
labels and the shared-project rule are shared with the Tasks view.

## Setup

```bash
npm install
npm run dev
```

The quickest way in locally is "Use an API token instead" on the sign-in
screen (Todoist → Settings → Integrations → Developer). The token is stored
only in your browser's `localStorage`, and settings don't sync. To run
sign-in locally too, put the variables below in `.env.local` and add
`http://localhost:5173/api/auth/callback` to the Todoist app's redirect URLs.

`npm test` runs the automated tests (Node's built-in test runner, nothing
extra to install). They cover sign-in, settings sync, TRMNL, calendars, choosing projects, project groups, the Up
Next order, requests to Todoist, how the Forecast splits tasks into blocks, and Look back. GitHub runs them, and a build,
on every pull request (`.github/workflows/test.yml`).

## Deploying

This is a Vite app deployed on Vercel (config included). The page is static;
the functions in `api/` handle sign-in, synced settings, TRMNL and fetching the
Forecast's calendar. Sign-in needs:

1. **A Todoist app**, from Todoist's App Management Console. Its OAuth
   redirect URL is `https://<your site>/api/auth/callback`.
2. **An Upstash Redis database**, from the Vercel project's Storage tab.
   Vercel adds its `KV_REST_API_URL` and `KV_REST_API_TOKEN` itself.
3. **These environment variables** in Vercel:

| Name | Value |
|---|---|
| `TODOIST_CLIENT_ID` | From the Todoist app |
| `TODOIST_CLIENT_SECRET` | From the Todoist app (secret) |
| `APP_SECRET` | At least 32 random characters (secret). Encrypts what's stored. Changing it signs everyone out, and each device then sends its settings again |
| `ALLOWED_EMAILS` | Todoist emails allowed to sign in, comma-separated. Taking one off also cuts off devices already signed in |

If something's missing, signing in says which. Changes to these only apply
to deployments made afterwards.

`vercel.json` sets the site's security headers. Its `Content-Security-Policy`
lists everywhere the page may connect to (TopDoist itself and
`api.todoist.com`), so calling another service from the browser means adding it
there.

Preview deployments share the database but keep their own data. Signing in on
a preview goes by way of the live site: Todoist sends you back to the live
site's callback (the one registered redirect URL), which passes you straight
on to the preview you started from. It passes you on only when the preview's
address carries a signature made with `TODOIST_CLIENT_SECRET`, so previews
need the same Todoist app variables as the live site, and the live site can't
be used to send people anywhere else. Open a preview at its branch address
(`…-git-<branch>-….vercel.app`); sign-in moves you there if you're not.

## Branding

The app icon lives at `public/icon.svg` — Vite copies anything in
`public/` to the build output root as-is, so it's referenced from both
`index.html` (the favicon) and the header logo in `src/App.jsx` by the
same root-relative path, `/icon.svg`. It's a plain SVG reconstruction of
a design made in Claude Design (three stacked bars, widest-to-narrowest,
in a rounded badge) — vector rather than a fixed-resolution export, so it
stays crisp at both favicon and logo size. There's also a dark-background
variant of the same design that isn't wired in anywhere currently; swap
`public/icon.svg` for it (or add it alongside and reference it from a
`prefers-color-scheme` media query in `index.html`) if the light version
ever stops being the right call for the tab-bar/OS chrome it was chosen
for.

`public/apple-touch-icon.png` is a separate 180×180 PNG for the same
design — iOS's "Add to Home Screen" doesn't look at the SVG favicon at
all, only at an `apple-touch-icon` link, and only accepts a raster image.
Without it iOS quietly falls back to a generated letter tile instead of
erroring, which is why this is easy to miss. It's a flattened render of
the same artwork with the background as a plain full-bleed square rather
than the SVG's pre-rounded corners — iOS applies its own corner mask to
home screen icons, so a source image with transparent corners (from the
rounded rect) risks iOS's transparency-becomes-black behavior showing
through where the two roundings don't quite line up. Regenerate it with
`node` + Playwright (rendering the same three-bar artwork at 180×180) if
the design ever changes; there's no build-time step that keeps it in sync
with `icon.svg` automatically.
