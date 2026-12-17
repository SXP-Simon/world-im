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

async function rotate(event) {
  const { WORLD_AGENT_TOKEN: token, WORLD_HOOK_PORT: port } = process.env
  if (
    !token ||
    !port ||
    [process.env.WORLD_TOKEN, process.env.WORLD_HOOK_TOKEN].includes(token)
  )
    throw Error()
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [cli, 'hook', 'rotate', '--current', '--event', event, '--json'],
    {
      windowsHide: true,
      shell: false,
      timeout: 32000,
      maxBuffer: 4096,
      env: {
        SystemRoot: process.env.SystemRoot,
        WORLD_HOOK_PORT: port,
        WORLD_HOOK_TOKEN: token,
      },
    },
  )
  if (JSON.parse(stdout)?.rotated !== true) throw Error()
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
  else if (method === 'tools/list') send(id, { tools: [tool] })
  else if (method === 'tools/call') {
    const args = params?.arguments
    if (
      params?.name !== tool.name ||
      typeof args?.event !== 'string' ||
      !/^[a-f0-9]{64}$/.test(args.event) ||
      Object.keys(args).length !== 1
    ) {
      send(id, null, -32602)
      continue
    }
    try {
      await rotate(args.event)
      send(id, { content: [{ type: 'text', text: 'Conversation switched.' }] })
    } catch {
      send(id, {
        isError: true,
        content: [
          { type: 'text', text: 'Switch not confirmed. Do not retry.' },
        ],
      })
    }
  } else send(id, null, -32601)
}
