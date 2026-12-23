// Stand-ins for Todoist and the database, for tests. Not used by the app.
import { DELETE_IF_SAME, HSET_IF_VERSION, SET_IF_SAME } from './store.js'

const ok = (body, status = 200) => Response.json(body, { status })

// The handful of Redis commands the server uses, over Upstash's REST shape.
export function fakeRedis() {
  const data = new Map()
  const commands = {
    GET: (k) => data.get(k) ?? null,
    SET: (k, v, ...opts) => {
      if (opts.includes('NX') && data.has(k)) return null
      data.set(k, String(v))
      return 'OK'
    },
    DEL: (k) => Number(data.delete(k)),
    EXPIRE: (k) => Number(data.has(k)),
    HGET: (k, f) => data.get(k)?.[f] ?? null,
    HGETALL: (k) => Object.entries(data.get(k) ?? {}).flat(),
    HSET: (k, ...pairs) => {
      const hash = { ...data.get(k) }
      for (let i = 0; i < pairs.length; i += 2) hash[pairs[i]] = String(pairs[i + 1])
      data.set(k, hash)
      return pairs.length / 2
    },
    HINCRBY: (k, f, by) => {
      const next = Number(data.get(k)?.[f] ?? 0) + by
      commands.HSET(k, f, next)
      return next
    },
    ZADD: (k, score, member) => {
      data.set(k, { ...data.get(k), [member]: score })
      return 1
    },
    ZREM: (k, member) => {
      const { [member]: gone, ...rest } = data.get(k) ?? {}
      data.set(k, rest)
      return gone === undefined ? 0 : 1
    },
    ZREMRANGEBYSCORE: (k, _min, max) => {
      const entries = Object.entries(data.get(k) ?? {})
      data.set(k, Object.fromEntries(entries.filter(([, score]) => score > max)))
      return entries.length
    },
    ZCARD: (k) => Object.keys(data.get(k) ?? {}).length,
    EVAL: (script, _n, ...args) => scripts[script](...args),
  }
  const scripts = {
    [DELETE_IF_SAME]: (k, was) => (data.get(k) === was ? commands.DEL(k) : 0),
    [SET_IF_SAME]: (k, was, next) => (data.get(k) === was ? (commands.SET(k, next), 1) : 0),
    [HSET_IF_VERSION]: (k, version, ...pairs) => {
      if ((commands.HGET(k, 'version') ?? '0') !== version) return null
      commands.HSET(k, ...pairs)
      commands.HINCRBY(k, 'version', 1)
      return commands.HGETALL(k)
    },
  }
  const run = ([name, ...args]) => ({ result: commands[name](...args) })
  return {
    data,
    down: false,
    // Set to run something right after a command, as if another device got in
    // before our next one.
    afterCommand: null,
    async handle(url, init) {
      if (this.down) return ok({ error: 'down' }, 500)
      const body = JSON.parse(init.body)
      const answer = url.pathname.endsWith('/multi-exec') ? body.map(run) : run(body)
      await this.afterCommand?.(body)
      return ok(answer)
    },
  }
}

// Todoist's sign-in, with refresh tokens that work once (and for a minute
// after, without handing out a new one).
export function fakeTodoist({
  user = { id: 'u1', email: 'Me@Example.com', tz_info: { timezone: 'America/New_York' } },
  now = Date.now,
  tasks = [],
  projects = [],
} = {}) {
  let count = 0
  const refreshTokens = new Map()
  const accessTokens = new Map()
  function grant(refreshToken) {
    const pair = { access: `access-${++count}`, refresh: `refresh-${count}` }
    accessTokens.set(pair.access, now() + 3600_000)
    refreshTokens.set(pair.refresh, { usedAt: null, access: null })
    if (refreshToken) Object.assign(refreshTokens.get(refreshToken), { usedAt: now(), access: pair.access })
    return { access_token: pair.access, refresh_token: pair.refresh, token_type: 'Bearer', expires_in: 3600 }
  }
  return {
    user,
    tasks,
    projects,
    accessTokens,
    refreshTokens,
    renewals: 0,
    down: false,
    revokeAll() {
      refreshTokens.clear()
      accessTokens.clear()
    },
    isValid: (token) => (accessTokens.get(token) ?? 0) > now(),
    async handle(url, init) {
      if (this.down) return ok({}, 503)
      if (url.pathname === '/oauth/access_token') {
        const p = new URLSearchParams(init.body)
        if (p.get('client_secret') !== 'shh') return ok({ error: 'incorrect_application_credentials' }, 400)
        if (p.get('grant_type') === 'authorization_code') {
          return p.get('code') === 'good' ? ok(grant()) : ok({ error: 'bad_authorization_code' }, 400)
        }
        this.renewals++
        const old = refreshTokens.get(p.get('refresh_token'))
        if (!old) return ok({ error: 'invalid_grant' }, 400)
        if (old.usedAt === null) return ok(grant(p.get('refresh_token')))
        if (now() - old.usedAt <= 60_000) return ok({ access_token: old.access, token_type: 'Bearer', expires_in: 3600 })
        this.revokeAll()
        return ok({ error: 'invalid_grant' }, 400)
      }
      const token = init.headers.Authorization.replace('Bearer ', '')
      if (!this.isValid(token)) return ok({ error: 'unauthorized' }, 401)
      if (url.pathname.endsWith('/tasks')) return ok({ results: this.tasks, next_cursor: null })
      if (url.pathname.endsWith('/projects')) return ok({ results: this.projects, next_cursor: null })
      return ok({ user: this.user })
    },
  }
}

export const FAKE_ENV = {
  TODOIST_CLIENT_ID: 'client',
  TODOIST_CLIENT_SECRET: 'shh',
  APP_SECRET: 'a'.repeat(40),
  ALLOWED_EMAILS: 'me@example.com',
  KV_REST_API_URL: 'https://redis.test',
  KV_REST_API_TOKEN: 'redis-token',
}

export const fakeFetch = (redis, todoist) => (url, init) => {
  const parsed = new URL(url)
  return parsed.hostname === 'redis.test' ? redis.handle(parsed, init) : todoist.handle(parsed, init)
}
