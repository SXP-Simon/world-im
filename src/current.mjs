import { parseArgs } from 'node:util'
import { requireThat } from './event.mjs'

const operations = {
  list_bindings: 'bindings',
  propose_bindings: 'propose',
  create_report: 'report',
  send_artifact: 'send',
}
const identifier = (s) =>
  typeof s === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(s)
const artifact = (s) => identifier(s) && s.length >= 24

// The host may wait up to 25 seconds for an operator-approved file.
export function currentTimeout(name) {
  return name === 'list_bindings'
    ? { fetchMs: 30000, childMs: 35000 }
    : { fetchMs: 20000, childMs: 32000 }
}

// Shared by stdio and the CLI. Event always travels separately and may
// never be supplied or overridden in the JSON piped to a command.
export function currentInput(name, fields) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields))
    return false
  const count = Object.keys(fields).length
  const { mode, names, text, artifactId } = fields
  switch (name) {
    case 'rotate_current':
    case 'inspect_current':
    case 'list_bindings':
      return count === 0
    case 'propose_bindings':
      return (
        count === 2 &&
        ['share', 'split'].includes(mode) &&
        Array.isArray(names) &&
        names.length >= 2 &&
        names.length <= 8 &&
        names.every(identifier) &&
        new Set(names).size === names.length
      )
    case 'reply_current':
    case 'create_report':
      return (
        count === 1 &&
        typeof text === 'string' &&
        text.length >= 1 &&
        text.length <= (name === 'reply_current' ? 1500 : 4000) &&
        text.trim() === text &&
        text.isWellFormed() &&
        (name === 'reply_current'
          ? !text.includes('\0')
          : !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text))
      )
    case 'send_artifact':
      return count === 1 && artifact(artifactId)
    default:
      return false
  }
}

// Return a narrow receipt. The host may have diagnostics, session ids,
// file paths and other metadata that must never enter model context.
function delegatedResult(op, result) {
  if (op === 'bindings') {
    requireThat(
      Array.isArray(result?.bindings) && Array.isArray(result.artifacts),
      'invalid_current',
    )
    const bindings = result.bindings.map(({ name, scope, version }) => {
      requireThat(
        identifier(name) &&
          typeof scope === 'string' &&
          scope.length <= 2048 &&
          scope.split('/').every(identifier) &&
          Number.isSafeInteger(version) &&
          version > 0,
        'invalid_current',
      )
      return { name, scope, version }
    })
    const artifacts = result.artifacts.map(({ artifactId, name, size }) => {
      requireThat(
        artifact(artifactId) &&
          typeof name === 'string' &&
          name.length >= 1 &&
          name.length <= 255 &&
          !/[/\\:\p{Cc}\p{Cf}]/u.test(name) &&
          Number.isSafeInteger(size) &&
          size > 0,
        'invalid_current',
      )
      return { artifactId, name, size }
    })
    return { bindings, artifacts }
  }
  if (op === 'propose') {
    // Older hosts called the single-use private confirmation code proposalId.
    // Accept their receipt, but never put the code in an agent or CLI result.
    const legacy =
      result?.pending === undefined &&
      typeof result?.proposalId === 'string' &&
      /^[a-f0-9]{24}$/.test(result.proposalId)
    requireThat(result?.pending === true || legacy, 'invalid_current')
    return { pending: true }
  }
  if (op === 'report') {
    requireThat(
      artifact(result?.artifactId) && result.approved === true,
      'invalid_current',
    )
    return { artifactId: result.artifactId, approved: true }
  }
  requireThat(op === 'send' && result?.sent === true, 'send_unconfirmed')
  return { sent: true }
}

async function readInput(limit) {
  requireThat(!process.stdin.isTTY, 'pipe_text')
  const chunks = []
  let size = 0
  for await (const chunk of process.stdin) {
    size += chunk.length
    requireThat(size <= limit, 'invalid_text')
    chunks.push(chunk)
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
}

// Only the optional, task-scoped host API. There is no fallback to the
// operator endpoint, to a scope name, or to the most recently active chat.
export async function currentCLI(argv) {
  const {
    WORLD_HOOK_PORT: port,
    WORLD_AGENT_TOKEN: token,
    WORLD_AGENT_PROFILE: profile,
  } = process.env
  requireThat(
    (profile === 'conversation' || profile === 'delegated') &&
      token &&
      /^[a-zA-Z0-9_-]{32,128}$/.test(token) &&
      ![process.env.WORLD_TOKEN, process.env.WORLD_HOOK_TOKEN].includes(token) &&
      port &&
      /^[1-9][0-9]{0,4}$/.test(port) &&
      +port <= 65535,
    'current_not_configured',
  )
  const inspect = argv[0] === 'ls'
  const name = inspect ? 'inspect_current' : argv[1]
  const delegated = profile === 'delegated' && Object.hasOwn(operations, name)
  requireThat(
    inspect || (argv[0] === 'call' && (name === 'reply' || delegated)),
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
      !!values.live === (!inspect && name !== 'list_bindings') &&
      typeof event === 'string' &&
      /^[a-f0-9]{64}$/.test(event),
    'invalid_current',
  )
  const body = {
    op: inspect ? 'inspect' : delegated ? operations[name] : 'reply',
    event,
  }
  if (delegated) {
    const fields =
      name === 'list_bindings' ? {} : JSON.parse(await readInput(16384))
    requireThat(currentInput(name, fields), 'invalid_current')
    Object.assign(body, fields)
    requireThat(
      Buffer.byteLength(JSON.stringify(body)) <= 16384,
      'invalid_current',
    )
  } else if (!inspect) {
    const text = (await readInput(6000)).replace(/\r?\n$/, '')
    requireThat(currentInput('reply_current', { text }), 'invalid_text')
    body.text = text
  }
  const r = await fetch('http://127.0.0.1:' + port + '/v1/current', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + token,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(currentTimeout(name).fetchMs),
    redirect: 'error',
  })
  requireThat(r.ok, 'current_denied')
  const { result: v } = await r.json()
  if (delegated) {
    console.log(JSON.stringify(delegatedResult(body.op, v)))
  } else if (inspect) {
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
