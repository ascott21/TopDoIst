import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { loadCalendar } from './api/_server/calendar.js'
import { nodeHandler } from './api/_server/http.js'
import { ROUTES, serve } from './api/_server/index.js'

// Calendars under `npm run dev`, where you may only have a pasted API token:
// the same as the live site's /api/ical, minus the sign-in check.
function icalDevProxy() {
  return {
    name: 'topdoist-ical-dev-proxy',
    configureServer(server) {
      server.middlewares.use('/api/ical', nodeHandler(loadCalendar))
    },
  }
}

// The sign-in and settings endpoints, for `npm run dev`. They need the
// variables listed under "Setup" in the README, in a .env.local file.
function serverDevRoutes() {
  return {
    name: 'topdoist-server-dev-routes',
    configureServer(server) {
      const env = loadEnv(server.config.mode, process.cwd(), '')
      for (const [name, value] of Object.entries(env)) process.env[name] ??= value
      for (const path of Object.keys(ROUTES)) server.middlewares.use(path, serve(path))
    },
  }
}

export default defineConfig({
  plugins: [react(), icalDevProxy(), serverDevRoutes()],
})
