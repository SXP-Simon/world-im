import { id, requireThat } from './event.mjs'

// A resource may also have children. Only exact endpoints are addressable.
// A container never inherits actions, watch access or reply rights.
export function scopes(rows, describe) {
  const nodes = new Map([['', { children: new Set() }]])
  const keys = new Set()
  for (const row of rows) {
    const {
      on,
      channel: { platform, bot },
    } = row
    const parts = on.split('/')
    requireThat(parts.length <= 64 && on.length <= 2048, 'invalid_path')
    let at = ''
    for (const part of parts) {
      id(part)
      const parent = nodes.get(at)
      at = at ? at + '/' + part : part
      parent.children.add(at)
      if (!nodes.has(at)) nodes.set(at, { bot, platform, children: new Set() })
      const node = nodes.get(at)
      requireThat(
        node.bot === bot && node.platform === platform,
        'ambiguous_root',
      )
    }
    requireThat(!nodes.get(on).row && !keys.has(row.key), 'duplicate_channel')
    nodes.get(on).row = row
    keys.add(row.key)
  }
  function lookup(on) {
    const node = nodes.get(on)
    requireThat(node, 'unknown_channel')
    return node
  }
  const summary = (on) => {
    const { platform, bot, row, children } = lookup(on)
    return {
      on,
      bot,
      platform,
      hasChildren: children.size > 0,
      ...(row ? { key: row.key, kind: row.channel.kind } : {}),
    }
  }
  return {
    resolve(on) {
      const { row } = lookup(on)
      requireThat(row, 'container_only')
      return row
    },
    list(on) {
      const { row, children } = lookup(on === undefined ? '' : on)
      const entries = Array.from(children, summary)
      if (!row) return entries
      return structuredClone({
        ...describe(row),
        on,
        key: row.key,
        channel: row.channel,
        children: entries,
      })
    },
  }
}
