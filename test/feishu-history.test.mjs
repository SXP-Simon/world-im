import assert from 'node:assert/strict'
import test from 'node:test'
import { feishuReceiver } from '../src/feishu-receiver.mjs'

const scope = {
  name: 'dev',
  chatId: 'oc_team',
  thread: '42',
  threadId: 'omt_target',
  receive: 'all',
  history: true,
}
const item = {
  chat_id: scope.chatId,
  thread_id: scope.threadId,
  message_id: 'om_latest',
  sender: { id: 'ou_hidden' },
  create_time: '1723123456000',
  msg_type: 'text',
  deleted: false,
  body: { content: '{"text":"new"}' },
}
function open(changes = {}, history) {
  const service = feishuReceiver('t'.repeat(36), {
    appId: 'cli_test',
    tenantKey: 'tenant',
    alias: 'fs1',
    channels: [{ ...scope, ...changes }],
  })
  const on = 'fs1/dev/thread/42'
  service.state('ready', {
    selfOpenId: 'ou_self',
    history,
    send: () => assert.fail(),
  })
  const row = service.runtime.run('ls', { on })
  const read = () =>
    service.runtime.run('ls', {
      on,
      source: 'platform',
      messages: true,
      limit: 4,
      scopeId: row.key,
    })
  return { read, row, service }
}

test('thread history is a separate opt-in and never extends a mention-only or parent chat', async () => {
  for (const change of [
    { receive: 'mention' },
    { history: 1 },
    { thread: undefined, threadId: undefined },
  ])
    assert.throws(() => open(change), /invalid_history/)
  const { read, row } = open({ history: false }, () => assert.fail())
  assert.equal(row.history.enabled, false)
  await assert.rejects(read(), /history_not_enabled/)
  await assert.rejects(open().read(), /history_unsupported/)
})

test('a thread page returns chronological text with omissions, never the SDK envelope', async () => {
  const { read, row, service } = open({}, async (threadId, limit) => {
    assert.equal(threadId, scope.threadId)
    assert.equal(limit, 4)
    return {
      has_more: true,
      page_token: 'sensitive',
      items: [
        item,
        { ...item, deleted: true },
        { ...item, msg_type: 'file' },
        {
          ...item,
          message_id: 'om_old',
          body: { content: '{"text":"old"}' },
          create_time: '1723123450000',
        },
      ],
    }
  })
  const page = await read()
  assert.equal(page.scopeId, row.key)
  assert.equal(page.omitted, 2)
  assert.deepEqual(
    page.messages.map((m) => m.text),
    ['old', 'new'],
  )
  assert.equal(page.hasMore, true)
  assert.doesNotMatch(
    JSON.stringify(page),
    /ou_hidden|sensitive|om_latest|om_old|oc_team|omt_target|eventId/,
  )
  assert.equal(service.runtime.run('status').queued, 0)
  assert.throws(
    () => service.runtime.run('ls', { on: row.on, messages: true }),
    /recent_disabled/,
  )
})

test('a missing or foreign scope invalidates the whole page, even if one item was valid', async () => {
  for (const difference of [
    { thread_id: 'omt_sibling' },
    { thread_id: undefined },
    { chat_id: 'oc_other' },
    { chat_id: undefined },
  ]) {
    const { read } = open({}, async () => ({
      has_more: false,
      items: [item, { ...item, ...difference }],
    }))
    await assert.rejects(read(), /history_scope_unconfirmed/)
  }
  for (const difference of [
    { deleted: undefined },
    { body: { content: 'oops' } },
    { create_time: 'date' },
  ]) {
    const { read } = open({}, async () => ({
      has_more: false,
      items: [{ ...item, ...difference }],
    }))
    await assert.rejects(read(), /history_unavailable/)
  }
})
