#!/usr/bin/env node
// Realistic mock `lark-cli` binary for testing cliAdapter & larkCliAdapter.
// Supports:
//   event consume --format ndjson
//   im chats list --format json
//   im messages reply --message-id ... --text ... [--markdown] [--uuid ...]
//   im messages send --chat-id ... --text ... [--markdown] [--uuid ...]
//   im messages list --container-id ... --container-type ... --limit ... --format json
//   im reactions add --message-id ... --emoji ...
import { appendFileSync, readFileSync } from 'node:fs'

const args = process.argv.slice(2)
const logFile = process.env.MOCK_LARK_LOG
if (logFile) {
  appendFileSync(logFile, JSON.stringify({ argv: args }) + '\n')
}

function flagValue(name) {
  const idx = args.indexOf(name)
  return idx >= 0 ? args[idx + 1] : undefined
}

if (args[0] === 'event' && args[1] === 'consume') {
  const mode = process.env.MOCK_LARK_STREAM_MODE ?? 'steady'
  const fixturesFile = process.env.MOCK_LARK_EVENTS_FILE
  const events = fixturesFile
    ? JSON.parse(readFileSync(fixturesFile, 'utf8'))
    : []
  for (const frame of events) {
    process.stdout.write(JSON.stringify(frame) + '\n')
  }
  if (mode === 'crash') {
    setTimeout(() => {
      process.stderr.write('simulated upstream disconnect\n')
      process.exit(2)
    }, 60)
  } else if (mode === 'eof') {
    setTimeout(() => process.exit(0), 60)
  } else {
    // Keep alive until terminated by adapter.stop()
    const keepalive = setInterval(() => {}, 1000)
    const exit = () => {
      clearInterval(keepalive)
      process.exit(0)
    }
    process.on('SIGTERM', exit)
    process.on('SIGINT', exit)
  }
} else if (args[0] === 'im' && args[1] === 'chats' && args[2] === 'list') {
  process.stdout.write(
    JSON.stringify({
      items: [
        { chat_id: 'oc_team', chat_type: 'group', name: 'team' },
        { chat_id: 'oc_extra', chat_type: 'group', name: 'unconfigured_room' },
      ],
    }),
  )
} else if (args[0] === 'im' && args[1] === 'messages' && args[2] === 'list') {
  const containerId = flagValue('--container-id')
  const limit = Number(flagValue('--limit') ?? '20')
  const items = [
    {
      message_id: 'om_hist_2',
      chat_id: 'oc_team',
      thread_id: containerId === 'omt_42' ? 'omt_42' : undefined,
      msg_type: 'text',
      deleted: false,
      create_time: '1700000002000',
      body: { content: JSON.stringify({ text: 'second message' }) },
    },
    {
      message_id: 'om_hist_1',
      chat_id: 'oc_team',
      thread_id: containerId === 'omt_42' ? 'omt_42' : undefined,
      msg_type: 'text',
      deleted: false,
      create_time: '1700000001000',
      body: { content: JSON.stringify({ text: 'first message' }) },
    },
  ].slice(0, limit)
  process.stdout.write(JSON.stringify({ items, has_more: false }))
} else if (
  args[0] === 'im' &&
  args[1] === 'messages' &&
  (args[2] === 'reply' || args[2] === 'send')
) {
  process.stdout.write(JSON.stringify({ ok: true, op: args[2] }))
} else if (args[0] === 'im' && args[1] === 'reactions' && args[2] === 'add') {
  process.stdout.write(JSON.stringify({ ok: true, op: 'reaction.add' }))
} else {
  process.stderr.write('unknown command\n')
  process.exit(1)
}
