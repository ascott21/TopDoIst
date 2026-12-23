// Decides when the background refresh may ask Todoist again. Normally that's
// every time it's asked; after a failure it waits, longer each time, or for as
// long as Todoist says when it's getting too many requests.

const FIRST_WAIT_MS = 15_000
const MAX_WAIT_MS = 5 * 60_000
// When Todoist says "too many requests" without saying for how long. It counts
// them over 15 minutes.
const RATE_LIMIT_WAIT_MS = 2 * 60_000
const MAX_RATE_LIMIT_WAIT_MS = 15 * 60_000
// How many refreshes in a row can fail before it's worth mentioning.
const QUIET_FAILURES = 2

export function createRefreshSchedule(now = Date.now) {
  let failures = 0
  let rateLimited = false
  let waitUntil = 0
  return {
    canRefresh: () => now() >= waitUntil,
    succeeded() {
      failures = 0
      rateLimited = false
      waitUntil = 0
    },
    failed(err) {
      failures++
      rateLimited = err?.name === 'RateLimitedError'
      const wait = rateLimited
        ? Math.min(err.retryAfterMs ?? RATE_LIMIT_WAIT_MS, MAX_RATE_LIMIT_WAIT_MS)
        : Math.min(FIRST_WAIT_MS * 2 ** (failures - 1), MAX_WAIT_MS)
      waitUntil = now() + wait
    },
    // Coming back to the tab or getting the connection back is a good reason
    // to try right away, but not if Todoist asked us to wait.
    wake() {
      if (!rateLimited) waitUntil = 0
    },
    isStruggling: () => rateLimited || failures > QUIET_FAILURES,
  }
}
