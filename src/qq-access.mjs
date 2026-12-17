import { id, requireThat } from './event.mjs'
const ranges = ['all', 'only_mention', 'mention_and_context']

// A peer fingerprint cannot be reversed. Resolve only from a matching
// authenticated event or an operator-supplied, independently checked target.
export function qqAccess(rows, channels, source, now) {
  const entries = new Map()
  let client
  const reads = { group: [], c2c: [] }
  for (const [i, row] of rows.entries()) {
    const { permissions = false, targetOpenid } = channels[i]
    requireThat(typeof permissions === 'boolean', 'invalid_permissions')
    const kind = row.channel.kind === 'group' ? 'group' : 'c2c'
    if (targetOpenid !== undefined)
      requireThat(
        permissions && source({ kind, openid: id(targetOpenid) }) === row,
        'invalid_target',
      )
    if (!permissions) continue
    entries.set(row, {
      kind,
      seed: targetOpenid,
      openid: targetOpenid,
      version: 0,
      allowAt: 0,
      receiveAt: 0,
    })
    reset(row)
  }
  function reset(row) {
    const e = entries.get(row)
    e.version++
    row.permissions = {
      proactive: 'unknown',
      ...(e.kind === 'group' ? { receive: 'unknown' } : {}),
      targetKnown: !!e.openid,
    }
  }
  function update(row, values, origin) {
    const e = entries.get(row)
    e.version++
    if (typeof values.allow === 'boolean') {
      row.permissions.proactive = values.allow ? 'allowed' : 'denied'
      row.permissions.proactiveSource = origin
    }
    if (e.kind === 'group' && ranges.includes(values.receive)) {
      row.permissions.receive = values.receive
      row.permissions.receiveSource = origin
    }
    row.permissions.updatedAt = now()
  }
  function remember(row, openid) {
    const e = entries.get(row)
    if (
      !e ||
      typeof openid !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(openid)
    )
      return
    e.openid = openid
    row.permissions.targetKnown = true
  }
  async function permissions(row) {
    const e = entries.get(row)
    requireThat(e && client, 'permission_unavailable')
    requireThat(e.openid, 'target_unknown')
    const group = e.kind === 'group'
    const times = reads[e.kind]
    while (times.length && times[0] <= now() - (group ? 60000 : 1000))
      times.shift()
    requireThat(times.length < (group ? 30 : 10), 'permission_rate_limited')
    times.push(now())
    const version = ++e.version
    let data
    try {
      data = await client.permissions(e.kind, e.openid)
      requireThat(typeof data?.allow === 'boolean', 'permission_unavailable')
    } catch (error) {
      if (e.version !== version) throw Error('permission_changed')
      // A failed proactive check must not widen a known receive restriction.
      row.permissions.proactive = 'unknown'
      delete row.permissions.proactiveSource
      throw Error(
        error?.message === 'send_rate_limited'
          ? 'permission_rate_limited'
          : 'permission_unavailable',
      )
    }
    requireThat(e.version === version, 'permission_changed')
    update(row, data, 'query')
    return { ...row.permissions }
  }
  return {
    remember,
    permissions,
    receive(row) {
      return (
        row.receive === 'all' && row.permissions?.receive !== 'only_mention'
      )
    },
    state(next) {
      client = undefined
      for (const [row, e] of entries) {
        if (next === 'idle') {
          e.openid = e.seed
          e.allowAt = e.receiveAt = 0
        }
        reset(row)
      }
    },
    access(value) {
      client = value
    },
    permission(event) {
      if (!client) return
      const row = source(event)
      const e = entries.get(row)
      if (!e || !Number.isSafeInteger(event.timestamp) || event.timestamp <= 0)
        return
      const { timestamp, allow, receive } = event
      if (event.removed && timestamp >= Math.max(e.allowAt, e.receiveAt)) {
        e.openid = undefined
        e.allowAt = e.receiveAt = timestamp
        reset(row)
        update(row, { allow: false }, 'gateway')
        return
      }
      if (typeof allow === 'boolean' && timestamp >= e.allowAt) {
        e.allowAt = timestamp
        remember(row, event.openid)
        update(row, { allow }, 'gateway')
      }
      if (ranges.includes(receive) && timestamp >= e.receiveAt) {
        e.receiveAt = timestamp
        remember(row, event.openid)
        update(row, { receive }, 'gateway')
      }
    },
  }
}
