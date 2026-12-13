// Vercel serverless function: POST /api/ical with { "url": "<private iCal address>" }.
// See _icalProxy.js for why this exists and what it will and won't fetch.
import { proxyIcal, urlFromBody } from './_icalProxy.js'

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    res.status(405).send('Use POST.')
    return
  }
  const result = await proxyIcal(urlFromBody(req.body))
  res.setHeader('Content-Type', result.contentType ?? 'text/plain; charset=utf-8')
  res.status(result.status).send(result.body)
}
