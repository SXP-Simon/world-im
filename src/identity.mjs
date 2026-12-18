import { parseArgs } from 'node:util'
import { id, requireThat } from './event.mjs'
import { invokeHost, version } from './hook.mjs'

export const identityHelp = [
  'Local administrator only · QQ',
  'world identity begin --binding <group> --if-version <n> --role operator|reporter --sender <digest>',
  'world identity begin --binding <private> --if-version <n> --role steward [--sender <digest>] --target <group>@<n> [--target <group>@<n> ...]',
  'world identity pending',
  'world identity confirm <challenge-id> --sender <digest>',
  'world identity ls',
  'world identity revoke <grant-id>',
].join('\n')

const value = { type: 'string' }
const syntax = {
  begin: {
    binding: value,
    'if-version': value,
    role: value,
    sender: value,
    target: { type: 'string', multiple: true },
  },
  confirm: { sender: value },
  revoke: {},
  pending: {},
  ls: {},
}

function target(raw) {
  const pair = raw.split('@')
  requireThat(pair.length === 2, 'invalid_target')
  return { name: id(pair[0]), version: version(pair[1]) }
}

export function identityRequest([op, ...args]) {
  requireThat(Object.hasOwn(syntax, op), 'unknown_identity_operation')
  const {
    values: v,
    positionals,
    tokens,
  } = parseArgs({
    args,
    options: { ...syntax[op], json: { type: 'boolean' } },
    allowPositionals: true,
    tokens: true,
  })
  const keys = tokens
    .filter((t) => t.kind === 'option' && t.name !== 'target')
    .map((t) => t.name)
  requireThat(new Set(keys).size === keys.length, 'duplicate_option')
  const request = { op: 'identity.' + op }
  const byId = op === 'confirm' || op === 'revoke'
  requireThat(positionals.length === (byId ? 1 : 0), 'invalid_arguments')
  if (byId) request.id = id(positionals[0])
  if (op === 'begin') {
    request.name = id(v.binding)
    request.version = version(v['if-version'])
    requireThat(request.version !== undefined, 'version_required')
    requireThat(
      ['operator', 'reporter', 'steward'].includes(v.role),
      'invalid_role',
    )
    request.role = v.role
    if (v.role === 'steward') {
      requireThat(v.target?.length && v.target.length <= 8, 'invalid_targets')
      const targets = v.target.map(target)
      const names = new Set(targets.map((t) => t.name))
      requireThat(
        names.size === targets.length && !names.has(request.name),
        'invalid_targets',
      )
      request.targets = targets
    } else requireThat(!v.target, 'invalid_targets')
  }
  if (
    op === 'confirm' ||
    (op === 'begin' && v.role !== 'steward') ||
    v.sender !== undefined
  ) {
    requireThat(/^[a-f0-9]{64}$/.test(v.sender), 'sender_required')
    request.sender = v.sender
  }
  return { request, json: !!v.json }
}

export async function identityCLI(args) {
  if (!args.length || (args.length === 1 && args[0] === '--help')) {
    console.log(identityHelp)
    return
  }
  const { request, json } = identityRequest(args)
  console.log(JSON.stringify(await invokeHost(request), null, json ? 0 : 2))
}
