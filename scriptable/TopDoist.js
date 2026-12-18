// TopDoist widget for Scriptable (https://scriptable.app).
//
// Shows a TopDoist project group's Up Next tasks, or its top three tasks
// when Up Next is empty: the same list as the TRMNL screen. Works as a
// medium or large Home Screen widget and as a Lock Screen widget.
// Tapping a task opens it in Todoist.
//
// Setup: run this script once in Scriptable and paste your key from
// TopDoist, Settings → TRMNL. Then add a Scriptable widget, choose this
// script, and type a group or project name as its Parameter ("Work",
// "Non-work"). Without one, it uses the choice in Settings → TRMNL.

const API = 'https://topdoist.vercel.app/api/trmnl'
const KEY_NAME = 'topdoist_key'
const REFRESH_MINUTES = 15

const RED = new Color('#d1453b')
const PRIORITY_COLORS = { P1: '#d1453b', P2: '#eb8909', P3: '#246fe0' }
const TEXT = Color.dynamic(new Color('#1a1a1a'), new Color('#f2f2f2'))
const MUTED = Color.dynamic(new Color('#6b6b6b'), new Color('#9a9a9a'))
const BACKGROUND = Color.dynamic(new Color('#ffffff'), new Color('#1c1c1e'))

const parameter = (args.widgetParameter ?? '').trim()

if (config.runsInWidget) {
  Script.setWidget(await buildWidget(config.widgetFamily))
} else {
  await menu()
}
Script.complete()

// Run from the Scriptable app: set the key, or preview the widget.
async function menu() {
  const alert = new Alert()
  alert.title = 'TopDoist widget'
  alert.message = Keychain.contains(KEY_NAME) ? 'Your TopDoist key is saved.' : 'No TopDoist key yet.'
  alert.addAction(Keychain.contains(KEY_NAME) ? 'Replace key' : 'Enter key')
  alert.addAction('Preview medium')
  alert.addAction('Preview large')
  if (Keychain.contains(KEY_NAME)) alert.addDestructiveAction('Remove key')
  alert.addCancelAction('Done')
  const choice = await alert.presentAlert()
  if (choice === 0) await askForKey()
  if (choice === 1) await (await buildWidget('medium')).presentMedium()
  if (choice === 2) await (await buildWidget('large')).presentLarge()
  if (choice === 3) Keychain.remove(KEY_NAME)
}

async function askForKey() {
  const alert = new Alert()
  alert.title = 'TopDoist key'
  alert.message = 'In TopDoist, open Settings → TRMNL and copy the key. It stays in your iPhone\'s Keychain.'
  alert.addSecureTextField('tdk_…', '')
  alert.addAction('Save')
  alert.addCancelAction('Cancel')
  if ((await alert.presentAlert()) !== 0) return
  const key = alert.textFieldValue(0).trim()
  if (key) Keychain.set(KEY_NAME, key)
}

// The list from TopDoist, or the last one that loaded if it can't be reached.
async function loadData() {
  if (!Keychain.contains(KEY_NAME)) {
    return { mode: 'error', error: 'Open Scriptable and run TopDoist to enter your key.', tasks: [] }
  }
  const files = FileManager.local()
  const cache = files.joinPath(files.cacheDirectory(), `topdoist-${encodeURIComponent(parameter || 'default')}.json`)
  try {
    const request = new Request(parameter ? `${API}?show=${encodeURIComponent(parameter)}` : API)
    request.headers = { Authorization: `Bearer ${Keychain.get(KEY_NAME)}` }
    request.timeoutInterval = 20
    const data = await request.loadJSON()
    if (!data || !Array.isArray(data.tasks)) throw new Error('Unexpected answer')
    if (data.mode !== 'error') files.writeString(cache, JSON.stringify(data))
    return data
  } catch {
    if (files.fileExists(cache)) return { ...JSON.parse(files.readString(cache)), stale: true }
    return { mode: 'error', error: "Couldn't reach TopDoist.", tasks: [] }
  }
}

async function buildWidget(family) {
  const data = await loadData()
  const widget = new ListWidget()
  widget.refreshAfterDate = new Date(Date.now() + REFRESH_MINUTES * 60 * 1000)
  if (family === 'accessoryRectangular') return lockScreen(widget, data)
  if (family === 'accessoryInline') return lockScreenInline(widget, data)
  if (family === 'accessoryCircular') return lockScreenCircle(widget, data)

  const large = family === 'large' || family === 'extraLarge'
  widget.backgroundColor = BACKGROUND
  widget.setPadding(14, 16, 12, 16)
  addHeading(widget, data)
  widget.addSpacer(8)

  if (data.mode === 'error' || data.mode === 'empty') {
    widget.addSpacer()
    const message = widget.addText(data.mode === 'empty' ? `All clear in ${data.source}.` : data.error)
    message.font = Font.mediumSystemFont(13)
    message.textColor = MUTED
    message.centerAlignText()
    widget.addSpacer()
    return widget
  }

  const limit = large ? 5 : 3
  const shown = data.tasks.slice(0, limit)
  shown.forEach((task, i) => {
    if (i > 0) widget.addSpacer(large ? 9 : 6)
    addTask(widget, task, i + 1, large)
  })
  widget.addSpacer()
  // The medium widget has no room for a footer unless it's offline; the
  // heading's count says how many there are.
  const more = data.mode === 'up_next' ? data.count - shown.length : 0
  const footer = [
    large && more > 0 ? `+${more} more in Up Next` : '',
    data.stale ? 'Offline' : large ? `Updated ${data.updated}` : '',
  ]
    .filter(Boolean)
    .join(' · ')
  if (footer) {
    const line = widget.addText(footer)
    line.font = Font.systemFont(10)
    line.textColor = MUTED
  }
  return widget
}

// "UP NEXT  3 tasks ··· Work". Up Next is bold red in an outline; Top tasks
// is plain grey. No filled shapes: tinted and clear Home Screens paint
// everything in one color, which would hide text on a filled pill.
function addHeading(widget, data) {
  const row = widget.addStack()
  row.layoutHorizontally()
  row.centerAlignContent()
  const upNext = data.mode === 'up_next'
  if (data.mode === 'up_next' || data.mode === 'top') {
    const pill = row.addStack()
    if (upNext) {
      pill.setPadding(1, 5, 1, 5)
      pill.cornerRadius = 4
      pill.borderWidth = 2
      pill.borderColor = RED
    }
    const label = pill.addText(upNext ? 'UP NEXT' : 'TOP TASKS')
    label.font = upNext ? Font.heavySystemFont(11) : Font.semiboldSystemFont(10)
    label.textColor = upNext ? RED : MUTED
    row.addSpacer(6)
    const count = row.addText(upNext ? `${data.count} ${data.count === 1 ? 'task' : 'tasks'}` : 'Nothing in Up Next')
    count.font = Font.mediumSystemFont(11)
    count.textColor = MUTED
  } else {
    const title = row.addText('TopDoist')
    title.font = Font.boldSystemFont(12)
    title.textColor = TEXT
  }
  row.addSpacer()
  if (data.source) {
    const source = row.addText(data.source)
    source.font = Font.semiboldSystemFont(11)
    source.textColor = MUTED
    source.lineLimit = 1
  }
}

function addTask(widget, task, number, large) {
  const row = widget.addStack()
  row.layoutHorizontally()
  row.topAlignContent()
  row.url = task.url

  const index = row.addText(String(number))
  index.font = Font.mediumSystemFont(11)
  index.textColor = MUTED
  row.addSpacer(8)

  const body = row.addStack()
  body.layoutVertically()
  const title = body.addText(task.title)
  title.font = Font.semiboldSystemFont(large ? 14 : 13)
  title.textColor = TEXT
  title.lineLimit = large ? 2 : 1

  const meta = body.addStack()
  meta.layoutHorizontally()
  meta.centerAlignContent()
  if (task.has_priority) {
    const priority = meta.addText(task.priority)
    priority.font = Font.boldSystemFont(10)
    priority.textColor = new Color(PRIORITY_COLORS[task.priority] ?? '#808080')
    meta.addSpacer(5)
  }
  const project = meta.addText(task.project)
  project.font = Font.systemFont(11)
  project.textColor = MUTED
  project.lineLimit = 1
  if (task.due) {
    meta.addSpacer(4)
    const due = meta.addText(`· ${task.due}`)
    due.font = task.overdue ? Font.semiboldSystemFont(11) : Font.systemFont(11)
    due.textColor = task.overdue ? RED : MUTED
    due.lineLimit = 1
  }
  row.addSpacer()
}

// Lock Screen widgets follow the built-in ones (Calendar's, say): a smaller,
// dimmer first line saying what this is, the top task's name, then when and
// where. iOS tints them, so they use plain text and no colors.
function lockScreen(widget, data) {
  widget.setPadding(0, 0, 0, 0)
  const first = data.tasks[0]
  const heading = widget.addText(lockHeading(data))
  heading.font = Font.semiboldSystemFont(14)
  heading.textOpacity = 0.7
  heading.lineLimit = 1
  const title = widget.addText(first ? first.title : data.mode === 'empty' ? 'All clear' : data.error)
  title.font = Font.semiboldSystemFont(17)
  title.lineLimit = first ? 1 : 2
  if (first) {
    const details = [first.has_priority ? first.priority : '', first.due || first.project].filter(Boolean).join(' · ')
    if (details) {
      const line = widget.addText(details)
      line.font = Font.systemFont(14)
      line.lineLimit = 1
    }
  }
  widget.url = first?.url
  return widget
}

// "Up Next · 3", "Top task", or the group when there's nothing to show.
function lockHeading(data) {
  if (data.mode === 'up_next') return `Up Next · ${data.count}`
  if (data.mode === 'top') return 'Top task'
  return data.source || 'TopDoist'
}

function lockScreenInline(widget, data) {
  const first = data.tasks[0]
  const symbol = widget.addImage(SFSymbol.named(data.mode === 'up_next' ? 'list.number' : 'checklist').image)
  symbol.tintColor = Color.white()
  const prefix = data.mode === 'up_next' ? `${data.count} · ` : ''
  widget.addText(first ? `${prefix}${first.title}` : data.mode === 'empty' ? 'All clear' : 'TopDoist')
  widget.url = first?.url
  return widget
}

function lockScreenCircle(widget, data) {
  widget.addAccessoryWidgetBackground = true
  widget.setPadding(0, 0, 0, 0)
  widget.addSpacer()
  const symbol = widget.addImage(SFSymbol.named('list.number').image)
  symbol.imageSize = new Size(14, 14)
  symbol.centerAlignImage()
  const count = widget.addText(String(data.mode === 'up_next' ? data.count : 0))
  count.font = Font.semiboldRoundedSystemFont(22)
  count.centerAlignText()
  widget.addSpacer()
  widget.url = data.tasks[0]?.url
  return widget
}
