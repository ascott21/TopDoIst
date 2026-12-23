// The database (Redis, over Upstash's REST API) and encryption. Everything
// stored about a person is encrypted with APP_SECRET first, so the database
// on its own reveals neither their Todoist access nor their calendar.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto'

const TIMEOUT_MS = 8000

// Check-then-write steps the database runs as one, so nothing can change the
// value in between. Each does nothing if it's no longer what we last read.
export const DELETE_IF_SAME = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0"
export const SET_IF_SAME =
  "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('set', KEYS[1], ARGV[2]) return 1 end return 0"
// For a hash with a 'version' field: writes the fields and moves the version
// on, and returns the whole hash. Nil if the version has already moved.
export const HSET_IF_VERSION =
  "if (redis.call('hget', KEYS[1], 'version') or '0') ~= ARGV[1] then return false end " +
  "redis.call('hset', KEYS[1], unpack(ARGV, 2)) redis.call('hincrby', KEYS[1], 'version', 1) " +
  "return redis.call('hgetall', KEYS[1])"

export function createStore(config, fetchImpl = fetch) {
  async function post(path, body) {
    const res = await fetchImpl(`${config.redisUrl.replace(/\/$/, '')}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.redisToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const data = await res.json().catch(() => null)
    if (!res.ok || !data || data.error) throw new Error(`Database error (${res.status})`)
    return data
  }

  const key = Buffer.from(hkdfSync('sha256', config.appSecret, '', 'topdoist storage v1', 32))

  const run = async (...command) => (await post('', command)).result

  return {
    key: (name) => `${config.keyPrefix}${name}`,
    run,
    deleteIfSame: (name, was) => run('EVAL', DELETE_IF_SAME, 1, name, was),
    setIfSame: async (name, was, next) => (await run('EVAL', SET_IF_SAME, 1, name, was, next)) === 1,
    hsetIfVersion: (name, version, pairs) => run('EVAL', HSET_IF_VERSION, 1, name, String(version), ...pairs),

    // Runs the commands as one step that nothing else can interleave with.
    async runTogether(commands) {
      const results = await post('/multi-exec', commands)
      if (results.some((r) => r.error)) throw new Error('Database error')
      return results.map((r) => r.result)
    },

    // `context` (where the value is stored) is bound into the encryption, so
    // a value copied somewhere else in the database won't decrypt.
    encrypt(value, context) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(context))
      const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
    },

    // Undefined if it can't be read, e.g. because APP_SECRET was changed.
    decrypt(text, context) {
      try {
        const raw = Buffer.from(text, 'base64')
        const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12))
          .setAAD(Buffer.from(context))
          .setAuthTag(raw.subarray(12, 28))
        return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8'))
      } catch {
        return undefined
      }
    },
  }
}

export const randomToken = () => randomBytes(32).toString('base64url')
export const sha256 = (text) => createHash('sha256').update(text).digest('base64url')
