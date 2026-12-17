import { parseArgs } from 'node:util'
import { requireThat } from './event.mjs'

// Only the optional, task-scoped host API. There is no fallback to the
// operator endpoint, to a scope name, or to the most recently active chat.
export async function currentCLI(argv) {
  const {
    WORLD_HOOK_PORT: port,
    WORLD_AGENT_TOKEN: token,
    WORLD_AGENT_PROFILE: profile,
  } = process.env
  requireThat(
    profile === 'conversation' &&
      token &&
      /^[a-zA-Z0-9_-]{32,128}$/.test(token) &&
      ![process.env.WORLD_TOKEN, process.env.WORLD_HOOK_TOKEN].includes(
        token,
      ) &&
      port &&
      /^[1-9][0-9]{0,4}$/.test(port) &&
      +port <= 65535,
    'current_not_configured',
  )
  const inspect = argv[0] === 'ls'
  requireThat(
    inspect || (argv[0] === 'call' && argv[1] === 'reply'),
    'unsupported_current',
  )
  const { values, tokens } = parseArgs({
    args: argv.slice(inspect ? 1 : 2),
    tokens: true,
    options: {
      event: { type: 'string' },
      current: { type: 'boolean' },
      live: { type: 'boolean' },
      json: { type: 'boolean' },
    },
  })
  const { event } = values
  requireThat(
    tokens.every((t) => t.kind === 'option') &&
      new Set(tokens.map((t) => t.name)).size === tokens.length &&
      values.current &&
      !!values.live === !inspect &&
      typeof event === 'string' &&
      /^[a-f0-9]{64}$/.test(event),
    'invalid_current',
  )
  const body = { op: inspect ? 'inspect' : 'reply', event }
  if (!inspect) {
    requireThat(!process.stdin.isTTY, 'pipe_text')
    const chunks = []
    let size = 0
    for await (const chunk of process.stdin) {
      size += chunk.length
      requireThat(size <= 6000, 'invalid_text')
      chunks.push(chunk)
    }
    const text = new TextDecoder('utf-8', { fatal: true })
      .decode(Buffer.concat(chunks))
      .replace(/\r?\n$/, '')
    requireThat(
      text.length > 0 &&
        text.length <= 1500 &&
        text.trim() === text &&
        !text.includes('\0'),
      'invalid_text',
    )
    body.text = text
  }
  const r = await fetch('http://127.0.0.1:' + port + '/v1/current', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + token,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
    redirect: 'error',
  })
  requireThat(r.ok, 'current_denied')
  const { result: v } = await r.json()
  if (inspect) {
    requireThat(
      ['group', 'private'].includes(v?.kind) &&
        ['message', 'mention'].includes(v.match) &&
        ['each', 'none', 'final'].includes(v.automatic) &&
        typeof v.reply === 'boolean' &&
        typeof v.rotate === 'boolean',
      'invalid_current',
    )
    const { kind, match, automatic, reply, rotate } = v
    console.log(JSON.stringify({ kind, match, automatic, reply, rotate }))
  } else {
    requireThat(v?.replied === true, 'reply_unconfirmed')
    console.log(JSON.stringify({ replied: true }))
  }
}
