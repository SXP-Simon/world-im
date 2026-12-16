import { Simulator } from './simulator.mjs'

// Single-process tour for reviewers. It always owns a fresh simulator.
export function demo() {
  const world = new Simulator()
  const sub = {
    consumer: 'agent',
    subscription: 'ask',
    on: 'qq1/dev',
    match: 'mention',
  }
  world.run('subscriptions.create', sub)
  const message = {
    sender: 'alice',
    messageId: 'm1',
    text: '几点集合？',
    self: false,
    mentioned: false,
  }
  const inject = (on, mentioned) =>
    world.run('demo.inject', { ...message, on, mentioned }).status
  const pull = () => world.run('inbox.pull', sub)
  const privateChat = inject('qq1/me', false)
  const ordinary = inject(sub.on, false)
  const mentioned = inject(sub.on, true)
  const repeated = inject(sub.on, true)
  const packet = pull()
  const reply = world.run('reply', {
    eventId: packet.event.eventId,
    dryRun: true,
  })
  const send = world.run('send', { on: sub.on, dryRun: true })
  world.run('inbox.ack', { ...sub, deliveryId: packet.deliveryId })
  return {
    simulated: true,
    privateChat,
    ordinary,
    mentioned,
    repeated,
    packet,
    reply,
    send,
    afterAck: pull(),
  }
}
