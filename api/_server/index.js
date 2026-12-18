import { callback, login, logout, token } from './auth.js'
import { loadConfig } from './config.js'
import { json, nodeHandler } from './http.js'
import { settings } from './settings.js'
import { createStore } from './store.js'
import { trmnlData, trmnlKey, trmnlOptions } from './trmnl.js'

export const ROUTES = {
  '/api/auth/login': { method: 'GET', run: login },
  '/api/auth/callback': { method: 'GET', run: callback },
  '/api/auth/token': { method: 'POST', run: token },
  '/api/auth/logout': { method: 'POST', run: logout },
  '/api/settings': { method: 'POST', run: settings },
  '/api/trmnl': { method: 'GET', run: trmnlData },
  '/api/trmnl/key': { method: 'POST', run: trmnlKey },
  '/api/trmnl/options': { method: ['GET', 'POST', 'OPTIONS'], run: trmnlOptions },
}

export async function handle(path, request, { env = process.env, fetch = globalThis.fetch, now = Date.now } = {}) {
  const route = ROUTES[path]
  if (![route.method].flat().includes(request.method)) return json(405, { error: 'method-not-allowed' })
  const config = loadConfig(env)
  return route.run(request, { config, store: createStore(config, fetch), fetch, now })
}

export const serve = (path) => nodeHandler((request) => handle(path, request))
