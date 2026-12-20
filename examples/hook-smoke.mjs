// Offline cross-repository bench. Inject only test doubles, no CLI server,
// user configuration, credentials, platform callback or model connection.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { examples } from '../src/simulator.mjs'
import { scopes } from '../src/scopes.mjs'
import { Inbox } from '../src/inbox.mjs'
import { replay } from '../src/replay.mjs'
import { exercise } from './agent-client.mjs'

assert.ok(process.argv[2], 'Pass the trusted Penguin Trigger checkout')
const load = (name) =>
  import(
    pathToFileURL(
      resolve(process.argv[2], 'plugins/world-trigger/src/' + name + '.ts'),
    ).href
  )
const { Hooks } = await load('hooks')
const { Manager } = await load('manager')
const { Worker } = await load('worker')
const routes = new Hooks(':memory:', 'offline')
const inbox = new Inbox()
const source = scopes(examples, (row) => ({
  events:
    row.channel.kind === 'private'
      ? ['message']
      : row.receive === 'all'
        ? ['mention', 'message']
        : ['mention'],
  reply: { subscription: 'fixture_' + row.key, consumer: 'offline' },
}))
const tasks = [],
  replies = []
let allocations = 0
const manager = new Manager(
  routes,
  { projectId: 'offline', agentId: 'test', port: 0, workspace: '.' },
  async ({ rotate, sessionId }) => ({
    sessionId: rotate ? 'new' + ++allocations : sessionId,
  }),
  async (op, p) => {
    const { subscription, consumer, deliveryId } = p
    switch (op) {
      case 'ls':
        return source.list(p.on, p.scopeId)
      case 'subscriptions.create':
        return inbox.subscribe({ ...p, channel: source.resolve(p.on).channel })
      case 'inbox.pending':
        return inbox.pending(subscription, consumer).map((packet, i) => ({
          ...packet,
          replyAvailable: i === 0 && subscription.startsWith('fixture_'),
        }))
      case 'inbox.ack':
        return inbox.ack(subscription, consumer, deliveryId)
      case 'reply': {
        const next = inbox.pull(subscription, consumer)
        assert.equal(next.deliveryId, deliveryId)
        assert.equal(next.event.eventId, p.eventId)
        replies.push([next.event.key, p.text])
        return { replied: p.eventId }
      }
      default:
        throw Error('unexpected operation')
    }
  },
)
const log = []
let delegate
const worker = new Worker(
  manager,
  async ({ sessionId }) => {
    tasks.push(sessionId)
    if (delegate) await delegate()
    return { sessionId, text: sessionId }
  },
  (status) => log.push(status),
)
const fixture = (name) =>
  JSON.parse(readFileSync(new URL(name + '.json', import.meta.url), 'utf8'))
const cases = [
  ['qq1/dev', 'qq-mention'],
  ['lark1/team/thread/42', 'lark-mention'],
  ['lark1/team/thread/43', 'lark-mention'],
  ['dc1/team', 'discord-mention'],
  ['tg1/team/topic/42', 'tg-topic'],
  ['weixin1', null],
]
const cycle = async () => {
  await worker.tick()
  await worker.drain()
}
const deliver = (row, e) =>
  inbox.receive({ ...e, channel: row.channel }, row.receive)
try {
  const keys = new Set()
  for (const [i, [scope, file]] of cases.entries()) {
    const row = source.resolve(scope)
    keys.add(row.key)
    const on = i >= 4 ? 'message' : 'mention'
    const back = i === 4 ? 'none' : 'origin'
    await manager.set({ name: 'task' + i, scope, session: 's' + i, on, back })
    await manager.set({
      name: 'observer' + i,
      scope,
      session: 'reader',
      on,
      observe: true,
    })
    const frame = file ? fixture(file) : undefined
    if (file === 'lark-mention') {
      frame.event.message.thread_id = scope.split('/').at(-1)
      assert.throws(
        () => replay(source.resolve('lark1/team').channel, frame),
        /source_mismatch/,
      )
    }
    // Weixin is a single-root contract example, not a decoder for a real account.
    const message = frame
      ? replay(row.channel, frame)
      : {
          messageId: 'm1',
          sender: 'user',
          text: 'hello',
          self: false,
          mentioned: false,
        }
    for (let j = 0; j < 3; j++) deliver(row, message)
  }
  await cycle()
  assert.equal(keys.size, 6)
  assert.equal(routes.list({ session: 'reader' }).length, 6)
  assert.deepEqual(
    tasks.slice().sort(),
    cases.map((_, i) => 's' + i),
  )
  assert.equal(replies.length, 5)
  for (const [i, [scope]] of cases.entries()) {
    const row = source.resolve(scope)
    assert.equal(worker.observations('observer' + i, 'reader').length, 1)
    if (i !== 4)
      assert.ok(replies.some(([key, id]) => row.key === key && id === 's' + i))
    deliver(row, {
      messageId: 'replay',
      text: '/new',
      sender: 'test',
      self: false,
      mentioned: true,
      original: false,
      canRotate: true,
    })
  }
  await cycle()
  assert.equal(tasks.length, 6)
  assert.equal(allocations, 0)
  const row = source.resolve(cases[1][0])
  const original = {
    messageId: 'control',
    text: '/new',
    sender: 'test',
    self: false,
    mentioned: true,
    original: true,
    canRotate: true,
  }
  deliver(row, original)
  deliver(row, original)
  await cycle()
  assert.equal(allocations, 1)
  assert.equal(routes.get('task1').session, 'new1')
  assert.equal(routes.get('task2').session, 's2')
  deliver(row, { ...original, messageId: 'after', text: 'question' })
  await cycle()
  assert.equal(tasks.at(-1), 'new1')
  assert.deepEqual(replies.at(-1), [row.key, 'new1'])
  assert.equal(worker.observations('observer1', 'reader').length, 2)
  assert.equal(worker.observations('observer2', 'reader').length, 1)
  assert.ok(!log.some((s) => /failed|unavailable|unconfirmed/.test(s)))
  if (process.argv[3]) {
    const { controls } = await load('control')
    await exercise(
      controls,
      worker,
      process.argv[3],
      { session: 'new1', hook: 'task1', scope: row.on },
      async (act) => {
        delegate = act
        deliver(row, {
          ...original,
          messageId: 'delegation',
          text: 'change this conversation',
        })
        await cycle()
        delegate = undefined
      },
    )
    assert.equal(routes.get('task1').session, 'new2')
    assert.equal(allocations, 2)
    assert.equal(replies.length, 6)
    assert.equal(tasks.length, 8)
    assert.ok(!log.some((s) => /failed|unavailable|unconfirmed/.test(s)))
  }
  console.log(
    JSON.stringify({
      offline: true,
      scopes: keys.size,
      hooks: routes.list().length,
      simulatedTasks: tasks.length,
      simulatedReplies: replies.length,
      rotations: allocations,
      realSends: 0,
    }),
  )
} finally {
  routes.close()
}
