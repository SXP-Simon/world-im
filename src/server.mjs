import { createServer } from 'node:http'
import { Simulator } from './simulator.mjs'
import { requireThat } from './event.mjs'
import { maxMediaBytes } from './media.mjs'
import { negotiate } from './protocol.mjs'

export function server(token) {
  return operatorServer(token, new Simulator(), true)
}

export function operatorServer(token, runtime, simulated = false) {
  requireThat(
    typeof token === 'string' && /^[a-zA-Z0-9_-]{32,128}$/.test(token),
    'set_world_token',
  )
  const streams = new Map()
  let uploads = 0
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
      const binary = req.url === '/v1/media' && !simulated
      if (
        req.method !== 'POST' ||
        (!binary && req.url !== '/v1') ||
        req.headers.origin ||
        req.headers.authorization !== 'Bearer ' + token ||
        req.headers['content-type'] !==
          (binary ? 'application/octet-stream' : 'application/json')
      )
        return send(403, { error: 'denied' })
      if (binary && uploads >= 2) return send(429, { error: 'media_busy' })
      if (binary) uploads++
      try {
        const limit = binary ? maxMediaBytes : 65536
        if (Number(req.headers['content-length']) > limit)
          return send(413, { error: 'payload_too_large' })
        const chunks = []
        let size = 0
        for await (const part of req) {
          size += part.length
          if (size > limit) return send(413, { error: 'payload_too_large' })
          chunks.push(part)
        }
        if (binary) {
          const header = req.headers['x-world-media']
          requireThat(
            typeof header === 'string' &&
              /^[A-Za-z0-9_-]{1,4096}$/.test(header),
            'invalid_media_header',
          )
          const { on, scopeId, idempotencyKey, kind, name, ...rest } =
            JSON.parse(Buffer.from(header, 'base64url').toString('utf8'))
          requireThat(!Object.keys(rest).length, 'invalid_media_header')
          const live = () => !res.destroyed
          const data = await runtime.run('send', {
            on,
            scopeId,
            idempotencyKey,
            media: { kind, name, data: Buffer.concat(chunks), live },
          })
          return send(200, { simulated, data })
        }
        const { action, params } = JSON.parse(Buffer.concat(chunks).toString())
        if (action === 'protocol') {
          const data = { ...negotiate(params), simulated }
          return send(200, { simulated, data })
        }
        if (action === 'watch') {
          const stop = runtime.watch(params, (event) => {
            // A slow observer cannot buffer an unbounded backlog. Reliable
            // delivery belongs to a separately acknowledged subscription.
            const data = { ...event, scope: params.on, scopeId: event.key }
            if (!res.write(JSON.stringify({ simulated, data }) + '\n'))
              res.destroy()
          })
          streams.set(res, params.on)
          res.once('close', () => {
            streams.delete(res)
            stop()
          })
          res.writeHead(200, {
            'content-type': 'application/x-ndjson',
            'x-world-simulated': String(simulated),
            'cache-control': 'no-store',
          })
          res.flushHeaders()
          return
        }
        const data = await runtime.run(action, params)
        send(200, { simulated, data })
      } catch (error) {
        const message = error instanceof Error ? error.message : ''
        send(400, {
          error: /^[a-z_]{1,48}$/.test(message) ? message : 'invalid_request',
        })
      } finally {
        if (binary) uploads--
      }
    },
  )
  service.on('gap', (affected) => {
    for (const [stream, on] of streams)
      if (!affected || affected(on)) stream.destroy()
  })
  service.once('listening', () => {
    const timer = setInterval(() => runtime.sweep(), 1000).unref()
    service.once('close', () => clearInterval(timer))
  })
  return service
}
