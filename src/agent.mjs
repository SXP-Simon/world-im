// Optional stdio tool for hosts that can approve a specific live task.
// The CLI runs without a shell. Neither platform nor administrator credentials
// are read here, exposed as tool inputs, returned, or passed to the child.
import { execFile } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url))
const tool = {
  name: 'rotate_current',
  description:
    'Request a fresh conversation for the current direct message. Only when the user clearly asks to start a new conversation now (e.g. 我们重新开个对话吧). Never for quotes, explanations, negation, hypotheticals, prior messages, a topic change, or another person. Copy origin.eventId from this turn. The host decides eligibility. Never claim a switch on failure.',
  inputSchema: {
    type: 'object',
    properties: { event: { type: 'string', pattern: '^[a-f0-9]{64}$' } },
    required: ['event'],
    additionalProperties: false,
  },
}

const actions = [tool]
if (process.env.WORLD_AGENT_PROFILE === 'conversation')
  actions.push(
    {
      name: 'inspect_current',
      description:
        'Once per eligible turn, check what you can do for this event only. Read no other messages. Copy origin.eventId.',
      inputSchema: tool.inputSchema,
    },
    {
      name: 'reply_current',
      description:
        'Only for an explicit request to use a tool to reply once to this event. Copy origin.eventId. Never for another recipient or when switching. Normally answer as text. Do not repeat the message or retry.',
      inputSchema: {
        ...tool.inputSchema,
        properties: {
          ...tool.inputSchema.properties,
          text: { type: 'string', minLength: 1, maxLength: 1500 },
        },
        required: ['event', 'text'],
      },
    },
  )
async function run(name, { event, text }) {
  const { WORLD_AGENT_TOKEN: token, WORLD_HOOK_PORT: port } = process.env
  if (
    !token ||
    !port ||
    [process.env.WORLD_TOKEN, process.env.WORLD_HOOK_TOKEN].includes(token)
  )
    throw Error()
  const rotate = name === 'rotate_current'
  const op = rotate
    ? ['hook', 'rotate']
    : name === 'inspect_current'
      ? ['ls']
      : ['call', 'reply', '--live']
  const job = promisify(execFile)(
    process.execPath,
    [cli, ...op, '--current', '--event', event, '--json'],
    {
      windowsHide: true,
      shell: false,
      timeout: 32000,
      maxBuffer: 4096,
      env: {
        SystemRoot: process.env.SystemRoot,
        WORLD_HOOK_PORT: port,
        ...(rotate
          ? { WORLD_HOOK_TOKEN: token }
          : { WORLD_AGENT_TOKEN: token, WORLD_AGENT_PROFILE: 'conversation' }),
      },
    },
  )
  job.child.stdin.on('error', () => {}).end(text ?? '')
  const result = JSON.parse((await job).stdout)
  if (name === 'inspect_current') return JSON.stringify(result)
  if (rotate ? result?.rotated !== true : result?.replied !== true)
    throw Error()
  return rotate ? 'Conversation switched.' : 'Original message answered once.'
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
let initialized = false
function send(id, result, code) {
  const packet = code
    ? { error: { code, message: 'Invalid or unsupported request' } }
    : { result }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...packet }) + '\n')
}
for await (const line of input) {
  let request
  try {
    if (line.length > 16384) throw Error()
    request = JSON.parse(line)
  } catch {
    send(null, null, -32700)
    continue
  }
  if (request?.jsonrpc !== '2.0' || typeof request.method !== 'string') {
    send(null, null, -32600)
    continue
  }
  const { id, method, params } = request
  if (id === undefined) continue
  if (typeof id !== 'string' && !Number.isSafeInteger(id)) {
    send(null, null, -32600)
    continue
  }
  if (method === 'initialize' && !initialized) {
    initialized = true
    send(id, {
      protocolVersion: '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'world-current', version: '1.0.0' },
    })
  } else if (method === 'ping') send(id, {})
  else if (!initialized) send(id, null, -32600)
  else if (method === 'tools/list') send(id, { tools: actions })
  else if (method === 'tools/call') {
    const args = params?.arguments
    const name = params?.name
    const reply = name === 'reply_current'
    if (
      !actions.some((a) => a.name === name) ||
      typeof args?.event !== 'string' ||
      !/^[a-f0-9]{64}$/.test(args.event) ||
      Object.keys(args).length !== (reply ? 2 : 1) ||
      (reply &&
        (typeof args.text !== 'string' ||
          !args.text ||
          args.text.length > 1500 ||
          args.text.trim() !== args.text ||
          args.text.includes('\0')))
    ) {
      send(id, null, -32602)
      continue
    }
    try {
      const text = await run(name, args)
      send(id, { content: [{ type: 'text', text }] })
    } catch {
      send(id, {
        isError: true,
        content: [
          { type: 'text', text: 'Operation not confirmed. Do not retry.' },
        ],
      })
    }
  } else send(id, null, -32601)
}
