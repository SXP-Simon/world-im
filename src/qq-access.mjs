import { id, requireThat } from './event.mjs'
import { maxMediaBytes } from './media.mjs'
const ranges = ['all', 'only_mention', 'mention_and_context']
const unavailable = ['permission_api_denied', 'relationship_missing']

// A peer fingerprint cannot be reversed. Resolve only from a matching
// authenticated event or an operator-supplied, independently checked target.
export function qqAccess(rows, channels, source, now) {
  const entries = new Map()
  let client
  const reads = { group: [], c2c: [] }
  const sends = { group: [], c2c: [] }
  for (const [i, row] of rows.entries()) {
    const {
      send = false,
      sendMedia = false,
      permissions = send,
      targetOpenid,
    } = channels[i]
    requireThat(
      typeof sendMedia === 'boolean' && (!sendMedia || send === true),
      'invalid_send_media',
    )
    requireThat(
      typeof send === 'boolean' && (!send || permissions === true),
      'invalid_send',
    )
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
      send,
      sendMedia,
      attempts: [],
      seed: targetOpenid,
      openid: targetOpenid,
      version: 0,
      allowAt: 0,
      receiveAt: 0,
    })
    reset(row)
  }
  function advertise(row) {
    const e = entries.get(row)
    row.actions = row.actions.filter((a) => a !== 'send')
    delete row.output.scope
    if (
      e.send &&
      client?.sendProactive &&
      e.openid &&
      row.permissions.proactive !== 'denied' &&
      !row.permissions.lookupError
    ) {
      row.actions.push('send')
      row.output.scope = { maxMessages: 1, maxChars: 1500, markdown: false }
      if (e.sendMedia && typeof client.prepareMedia === 'function')
        row.output.scope.media = {
          kinds: ['image', 'voice', 'file'],
          maxBytes: maxMediaBytes,
        }
    }
  }
  function reset(row) {
    const e = entries.get(row)
    e.version++
    row.permissions = {
      proactive: 'unknown',
      ...(e.kind === 'group' ? { receive: 'unknown' } : {}),
      targetKnown: !!e.openid,
      localSend: e.send,
    }
    advertise(row)
  }
  function update(row, values, origin) {
    const e = entries.get(row)
    e.version++
    if (typeof values.allow === 'boolean') {
      row.permissions.proactive = values.allow ? 'allowed' : 'denied'
      row.permissions.proactiveSource = origin
      delete row.permissions.lookupError
    }
    if (e.kind === 'group' && ranges.includes(values.receive)) {
      row.permissions.receive = values.receive
      row.permissions.receiveSource = origin
    }
    row.permissions.updatedAt = now()
    advertise(row)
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
    advertise(row)
  }
  function lookupFailed(row, error) {
    row.permissions.proactive = 'unknown'
    delete row.permissions.proactiveSource
    if (unavailable.includes(error?.message))
      row.permissions.lookupError = error.message
    advertise(row)
  }
  async function refresh(row) {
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
      lookupFailed(row, error)
      if (unavailable.includes(error?.message)) throw Error(error.message)
      throw Error(
        error?.message === 'send_rate_limited'
          ? 'permission_rate_limited'
          : 'permission_unavailable',
      )
    }
    requireThat(e.version === version, 'permission_changed')
    update(row, data, 'query')
    return { snapshot: { ...row.permissions }, revision: e.version }
  }
  // Count dispatch attempts, including ambiguous outcomes. QQ remains the
  // authority on shared quotas outside this process.
  function reserve(e) {
    const time = now(),
      global = sends[e.kind],
      local = e.attempts
    while (global.length && global[0] <= time - 60000) global.shift()
    while (local.length && local[0] <= time - 86400000) local.shift()
    requireThat(
      global.length < 30 &&
        (e.kind === 'group' ||
          global.at(-5) === undefined ||
          global.at(-5) <= time - 1000) &&
        local.length < 1000 &&
        (local.at(-20) === undefined || local.at(-20) <= time - 60000),
      'send_rate_limited',
    )
    global.push(time)
    local.push(time)
  }
  async function dispatch(row, { text, media }) {
    const e = entries.get(row)
    requireThat(e?.send && client?.sendProactive, 'send_denied')
    const ready = async () => {
      const { snapshot, revision } = await refresh(row)
      const current = () =>
        e.version === revision &&
        row.permissions.proactive === 'allowed' &&
        (media?.live?.() ?? true)
      requireThat(snapshot.proactive === 'allowed' && current(), 'send_denied')
      return current
    }
    let current = await ready()
    requireThat(current(), 'send_denied')
    reserve(e)
    try {
      if (media) {
        requireThat(
          e.sendMedia && typeof client.prepareMedia === 'function',
          'media_not_enabled',
        )
        const { kind, name, data } = media
        const commit = await client.prepareMedia(
          e.kind,
          e.openid,
          { kind, name, data },
          current,
        )
        requireThat(current(), 'send_denied')
        current = await ready()
        requireThat(current(), 'send_denied')
        await commit(current)
      } else await client.sendProactive(e.kind, e.openid, text, current)
    } catch (error) {
      if (unavailable.includes(error?.message) && current())
        lookupFailed(row, error)
      if (error?.message === 'send_denied' && current())
        update(row, { allow: false }, 'send')
      throw error
    }
  }
  return {
    dispatch: [...entries.values()].some((e) => e.send) ? dispatch : undefined,
    remember,
    permissions: async (row) => (await refresh(row)).snapshot,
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
      for (const row of entries.keys()) advertise(row)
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
