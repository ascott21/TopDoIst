// The database (Redis, over Upstash's REST API) and encryption. Everything
// stored about a person is encrypted with APP_SECRET first, so the database
// on its own reveals neither their Todoist access nor their calendar.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto'

const TIMEOUT_MS = 8000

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

  return {
    key: (name) => `${config.keyPrefix}${name}`,

    async run(...command) {
      return (await post('', command)).result
    },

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
