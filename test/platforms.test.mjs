import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Simulator } from '../src/simulator.mjs'

for (const [platform, bot] of [
  ['lark', 'lark1'],
  ['discord', 'dc1'],
]) {
  const lark = platform === 'lark'
  const frame = () =>
    JSON.parse(
      readFileSync(
        new URL('../examples/' + platform + '-mention.json', import.meta.url),
      ),
    )
  const group = bot + '/team',
    dm = bot + '/me'
  const msg = (f) => (lark ? f.event.message : f.d)
  const setup = () => {
    const w = new Simulator()
    for (const on of [group, dm])
      w.run('subscriptions.create', {
        on,
        subscription: on.split('/')[1],
        consumer: 'test',
        match: on === dm ? 'message' : 'mention',
      })
    return {
      w,
      play: (frame, on = group) => w.run('demo.replay', { on, frame }),
      pull: (subscription) =>
        w.run('inbox.pull', { subscription, consumer: 'test' }),
    }
  }
  test(
    platform +
      ' preserves original target across DM and group, suppresses duplicate',
    () => {
      const { w, play, pull } = setup()
      const f = frame()
      assert.equal(play(f).status, 'queued')
      assert.equal(play(f).status, 'no_new_delivery')
      assert.throws(() => play(f, dm), /source_mismatch/)
      if (lark)
        Object.assign(msg(f), {
          chat_type: 'p2p',
          chat_id: 'oc_dm',
          mentions: [],
        })
      else {
        delete f.d.guild_id
        Object.assign(f.d, { channel_id: '900000000000000002', mentions: [] })
      }
      assert.equal(play(f, dm).status, 'queued')
      const a = pull('team').event,
        b = pull('me').event
      assert.notEqual(a.key, b.key)
      assert.equal(a.mentioned, true)
      assert.equal(b.mentioned, false)
      assert.equal(a.sender, lark ? 'ou_alice' : '500000000000000001')
      for (const [e, on] of [
        [a, group],
        [b, dm],
      ]) {
        assert.equal(
          w.run('reply', { eventId: e.eventId, dryRun: true }).on,
          on,
        )
        assert.equal(w.run('send', { on, dryRun: true }).action, 'blocked')
      }
    },
  )
  test(
    platform +
      ' ignores textual impersonation, rejects forged context and non-user input',
    () => {
      const { play, pull } = setup()
      const f = frame()
      msg(f).mentions = []
      assert.equal(play(f).status, 'outside_scope')
      const wrong = frame()
      if (lark) wrong.header.tenant_key = 'other'
      else wrong.d.guild_id = 'other'
      assert.throws(() => play(wrong), /wrong_/)
      const auto = frame()
      if (lark) auto.event.sender.sender_type = 'app'
      else auto.d.author.bot = true
      assert.throws(() => play(auto), /unsupported_frame/)
      const bad = frame()
      if (lark) msg(bad).message_type = 'image'
      else bad.d.id = Number(bad.d.id)
      assert.throws(() => play(bad))
      assert.equal(pull('team'), null)
    },
  )
}
