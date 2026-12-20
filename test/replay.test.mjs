import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Simulator } from '../src/simulator.mjs'

const read = (name) =>
  JSON.parse(
    readFileSync(new URL('../examples/' + name + '.json', import.meta.url)),
  )
const qq = read('qq-mention'),
  tg = read('tg-topic')
const sub = {
  subscription: 'ask',
  consumer: 'agent',
  match: 'mention',
  on: 'qq1/dev',
}
test('fixture routes use envelope kind and mention evidence, not content or alias', () => {
  const w = new Simulator()
  w.run('subscriptions.create', sub)
  const play = (frame, on = sub.on) => w.run('demo.replay', { on, frame })
  assert.throws(() => play(qq, 'qq1/me'), /source_mismatch/)
  assert.throws(
    () =>
      play({
        t: 'C2C_MESSAGE_CREATE',
        d: { id: 'm1', author: { user_openid: 'same' }, content: 'test' },
      }),
    /source_mismatch/,
  )
  assert.throws(
    () => play({ ...qq, t: 'PERMISSION_CHANGED' }),
    /unsupported_frame/,
  )
  play({ t: 'GROUP_MESSAGE_CREATE', d: { ...qq.d, content: '@bot' } })
  assert.equal(w.run('inbox.pull', sub), null)
  play(qq)
  assert.equal(w.run('inbox.pull', sub).event.sender, 'alice')
})
test('Telegram mock topics are not interchangeable and bot posts are rejected', () => {
  const w = new Simulator()
  const on = 'tg1/team/topic/42'
  w.run('subscriptions.create', { ...sub, on, match: 'message' })
  assert.throws(
    () => w.run('demo.replay', { on: 'tg1/team/topic/43', frame: tg }),
    /source_mismatch/,
  )
  assert.throws(() =>
    w.run('demo.replay', {
      on,
      frame: { message: { ...tg.message, from: { id: 1, is_bot: true } } },
    }),
  )
  w.run('demo.replay', { on, frame: tg })
  assert.equal(w.run('inbox.pull', sub).event.channel.topic, '42')
})
