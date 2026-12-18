import assert from 'node:assert/strict'
import test from 'node:test'
import { runCrossHarnessSmoke } from '../examples/cross-harness-smoke.mjs'

test('single World hub (Telegram + Discord + CLI adapter) simultaneously serves plain script and subscription harness with zero Penguin dependency', async () => {
  const summary = await runCrossHarnessSmoke()
  assert.deepEqual(summary.adapters, ['telegram', 'discord', 'cli:lark'])
  assert.equal(summary.tgSent.length, 2)
  assert.deepEqual(summary.tgSent[0], {
    chatId: '90001',
    text: 'script ping',
    threadId: '77',
  })
  assert.deepEqual(summary.tgSent[1], {
    chatId: '90001',
    text: 'Noted!',
    replyToMessageId: '501',
    threadId: '77',
  })
  assert.deepEqual(summary.dcDeferred, [
    { id: '77001', tok: 'ephemeral_tok' },
  ])
  assert.deepEqual(summary.dcSent, [
    {
      channelId: '600000000000000001',
      text: 'Canary started',
      replyToMessageId: '76001',
      threadId: '600000000000000042',
    },
  ])
  assert.equal(summary.larkCliReplyLogged, true)
})
