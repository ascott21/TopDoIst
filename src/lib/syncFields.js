// The settings that follow you between devices. Names only, so the server
// can check what it's asked to store; how each is validated and applied is
// in syncedSettings.js.
//
// Deliberately not here, because they belong to the device: which project
// group (or one-off selection) is showing, Tasks vs Forecast, which sections
// are open, and opening links in the desktop app.
export const SYNC_FIELDS = [
  'weights',
  'defaultDurationMinutes',
  'leadTimes',
  'holdLabels',
  'assignmentMode',
  'hideSubtasks',
  'projectGroups',
  'upNextOrder',
  'forecast',
  'calendarUrl',
]
