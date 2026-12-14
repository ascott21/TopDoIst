import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { proxyIcal, urlFromBody } from './api/_icalProxy.js'

// Serves the same /api/ical endpoint Vercel does, so the Forecast view's
// calendar works under `npm run dev` too (Vite alone doesn't run api/).
function icalDevProxy() {
  return {
    name: 'topdoist-ical-dev-proxy',
    configureServer(server) {
      server.middlewares.use('/api/ical', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405
          res.end('Use POST.')
          return
        }
        const chunks = []
        req.on('data', (c) => chunks.push(c))
        req.on('end', async () => {
          const result = await proxyIcal(urlFromBody(Buffer.concat(chunks)))
          res.statusCode = result.status
          res.setHeader('Cache-Control', 'no-store')
          res.setHeader('Content-Type', result.contentType ?? 'text/plain; charset=utf-8')
          res.end(result.body)
        })
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), icalDevProxy()],
})
