import { operatorServer } from './server.mjs'
import { requireThat } from './event.mjs'
import { wantsMessages } from './recent.mjs'

// One operator endpoint. Adapters keep independent lifetimes, queues and
// capabilities. A failed lookup is never retried against another account.
export function hub(token, sources) {
  const roots = new Map(),
    keys = new Map()
  requireThat(Array.isArray(sources) && sources.length > 0, 'no_receivers')
  for (const source of sources) {
    for (const { on, key, bot } of source.routes) {
      requireThat(!keys.has(key), 'duplicate_channel')
      keys.set(key, source)
      for (const name of [bot, on.split('/')[0]]) {
        requireThat(
          !roots.has(name) || roots.get(name) === source,
          'ambiguous_root',
        )
        roots.set(name, source)
      }
    }
  }
  function path(on) {
    const owner = typeof on === 'string' && roots.get(on.split('/')[0])
    requireThat(owner, 'unknown_channel')
    return owner
  }
  function registered(subscription) {
    const found = sources.filter((s) => s.ownsSubscription(subscription))
    requireThat(found.length <= 1, 'subscription_conflict')
    return found[0]
  }
  const endpoint = operatorServer(token, {
    sweep() {
      for (const s of sources) s.runtime.sweep()
    },
    watch(p, emit) {
      return path(p.on).runtime.watch(p, emit)
    },
    run(action, p = {}) {
      if (action === 'status')
        return {
          mode: 'multi',
          adapters: sources.map((s) => s.runtime.run('status')),
        }
      if (action === 'ls' && p.on === undefined && p.scopeId === undefined) {
        requireThat(!wantsMessages(p) && p.eventId === undefined, 'scope_only')
        return sources.flatMap((s) => s.runtime.run('ls'))
      }
      let owner
      if (
        action === 'ls' ||
        action === 'permissions' ||
        action === 'send' ||
        action === 'subscriptions.create'
      ) {
        owner = p.on === undefined ? keys.get(p.scopeId) : path(p.on)
        requireThat(
          owner && (p.scopeId === undefined || keys.get(p.scopeId) === owner),
          'scope_mismatch',
        )
        if (action === 'subscriptions.create') {
          const taken = registered(p.subscription)
          requireThat(!taken || taken === owner, 'subscription_conflict')
        }
      } else {
        owner = registered(p.subscription)
        requireThat(owner, 'no_access')
      }
      return owner.runtime.run(action, p)
    },
  })
  for (const source of sources) {
    const gap = () => endpoint.emit('gap', (on) => path(on) === source)
    source.server.on('gap', gap)
    endpoint.once('world-stop', () => {
      source.server.off('gap', gap)
      source.server.emit('world-stop')
    })
  }
  return endpoint
}
