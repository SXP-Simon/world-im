import { createServer } from 'node:http'
import { Simulator } from './simulator.mjs'
import { requireThat } from './event.mjs'

export function server(token) {
  requireThat(
    typeof token === 'string' && /^[a-zA-Z0-9_-]{32,128}$/.test(token),
    'set_world_token',
  )
  const sim = new Simulator()
  const timer = setInterval(() => sim.sweep(), 1000).unref()
  const service = createServer(
    { requestTimeout: 5000, headersTimeout: 5000 },
    async (req, res) => {
      const send = (status, value) => {
        res.writeHead(status, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify(value))
      }
      if (
        req.method !== 'POST' ||
        req.url !== '/v1' ||
        req.headers.origin ||
        req.headers.authorization !== 'Bearer ' + token ||
        req.headers['content-type'] !== 'application/json'
      )
        return send(403, { error: 'denied' })
      try {
        const chunks = []
        let size = 0
        for await (const part of req) {
          size += part.length
          if (size > 65536) return send(413, { error: 'payload_too_large' })
          chunks.push(part)
        }
        const { action, params } = JSON.parse(Buffer.concat(chunks).toString())
        const data = sim.run(action, params)
        send(200, { simulated: true, data })
      } catch (error) {
        const message = error instanceof Error ? error.message : ''
        send(400, {
          error: /^[a-z_]{1,48}$/.test(message) ? message : 'invalid_request',
        })
      }
    },
  )
  service.once('close', () => clearInterval(timer))
  return service
}
