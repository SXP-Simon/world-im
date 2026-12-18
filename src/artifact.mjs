import { isAbsolute, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { id, requireThat } from './event.mjs'
import { invokeHost, version } from './hook.mjs'

export const artifactHelp = [
  'Local administrator only · QQ · check remainingMs in world artifact ls before approval',
  'world artifact ls',
  'world artifact approve --event <digest> --binding <name> --if-version <n> --sender <digest> --file <absolute-path>',
].join('\n')

const value = { type: 'string' }
const approval = {
  event: value,
  binding: value,
  'if-version': value,
  sender: value,
  file: value,
}
const hash = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)

export function artifactRequest([op, ...args]) {
  requireThat(op === 'ls' || op === 'approve', 'unknown_artifact_operation')
  const { values: v, tokens } = parseArgs({
    args,
    options: {
      ...(op === 'approve' ? approval : {}),
      json: { type: 'boolean' },
    },
    tokens: true,
  })
  requireThat(
    tokens.every((t) => t.kind === 'option') &&
      new Set(tokens.map((t) => t.name)).size === tokens.length,
    'invalid_arguments',
  )
  const request = { op: 'artifact.' + op }
  if (op === 'approve') {
    const { event, sender, file } = v
    requireThat(hash(event) && hash(sender), 'invalid_artifact_request')
    const n = version(v['if-version'])
    requireThat(n !== undefined, 'version_required')
    // No filesystem access. The host checks the live task and permissions
    // before it validates and opens the selected local file.
    requireThat(
      file &&
        isAbsolute(file) &&
        !/^[\\/]{2}|[\p{Cc}\p{Cf}]/u.test(file) &&
        (sep !== '\\' || /^[a-z]:[\\/]/i.test(file)),
      'invalid_path',
    )
    Object.assign(request, {
      event,
      name: id(v.binding),
      version: n,
      sender,
      path: file,
    })
  }
  return { request, json: !!v.json }
}

// Never print a host response verbatim. Even extra fields from an upgraded
// host could contain a private path or a reusable artifact handle.
function receipt(op, result) {
  if (op === 'artifact.approve') {
    requireThat(result?.approved === true, 'approval_unconfirmed')
    return { approved: true }
  }
  requireThat(Array.isArray(result), 'invalid_host_response')
  return result.map(({ event, name, version, sender, remainingMs }) => {
    requireThat(
      hash(event) &&
        hash(sender) &&
        Number.isSafeInteger(version) &&
        version > 0 &&
        Number.isSafeInteger(remainingMs) &&
        remainingMs > 0 &&
        remainingMs <= 45000,
      'invalid_host_response',
    )
    return { event, name: id(name), version, sender, remainingMs }
  })
}

export async function artifactCLI(args) {
  if (!args.length || (args.length === 1 && args[0] === '--help')) {
    console.log(artifactHelp)
    return
  }
  const { request, json } = artifactRequest(args)
  const result = receipt(request.op, await invokeHost(request))
  console.log(JSON.stringify(result, null, json ? 0 : 2))
}
