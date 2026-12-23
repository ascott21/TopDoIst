// Lets a handler written as (Request, deps) -> Response run both as a Vercel
// function and under `npm run dev` (see vite.config.js).

async function readBody(req) {
  // Vercel has already read and parsed the body; plain Node hasn't.
  if ('body' in req) {
    const body = req.body
    if (body == null) return undefined
    return typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)
  }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks)
}

async function toRequest(req) {
  const host = req.headers['x-forwarded-host'] ?? req.headers.host
  const proto = req.headers['x-forwarded-proto'] ?? 'http'
  const headers = new Headers()
  for (const [name, value] of Object.entries(req.headers)) {
    if (typeof value === 'string') headers.set(name, value)
  }
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD'
  return new Request(new URL(req.originalUrl ?? req.url, `${proto}://${host}`), {
    method: req.method,
    headers,
    body: hasBody ? await readBody(req) : undefined,
  })
}

export function nodeHandler(handler) {
  return async (req, res) => {
    let response
    try {
      response = await handler(await toRequest(req))
    } catch (err) {
      // The message only: never the request, which can carry secrets.
      console.error('Request failed:', err?.message)
      response = json(503, { error: 'unavailable' })
    }
    res.statusCode = response.status
    response.headers.forEach((value, name) => {
      if (name !== 'set-cookie') res.setHeader(name, value)
    })
    const cookies = response.headers.getSetCookie()
    if (cookies.length) res.setHeader('Set-Cookie', cookies)
    res.setHeader('Cache-Control', 'no-store')
    res.end(Buffer.from(await response.arrayBuffer()))
  }
}

export function json(status, body, cookies = []) {
  const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8' })
  for (const c of cookies) headers.append('Set-Cookie', c)
  return new Response(JSON.stringify(body), { status, headers })
}

export function plainText(status, text, contentType = 'text/plain; charset=utf-8') {
  return new Response(text, { status, headers: { 'Content-Type': contentType } })
}

export function redirect(location, cookies = []) {
  const headers = new Headers({ Location: location })
  for (const c of cookies) headers.append('Set-Cookie', c)
  return new Response(null, { status: 302, headers })
}

// __Host- means the browser only accepts the cookie over HTTPS, from this
// exact host. HttpOnly keeps it out of reach of page scripts, and Lax keeps
// other sites from sending requests that carry it.
export function cookie(name, value, maxAgeSeconds) {
  return `__Host-${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`
}

export function readCookie(request, name) {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === `__Host-${name}`) return part.slice(i + 1).trim()
  }
  return null
}

// A second check, besides SameSite, that a POST came from our own page.
export function isOwnPost(request) {
  if (request.method !== 'POST') return false
  const origin = request.headers.get('origin')
  return origin !== null && origin === new URL(request.url).origin
}
