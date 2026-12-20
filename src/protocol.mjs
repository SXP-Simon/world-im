import { requireThat } from './event.mjs'

// Runtime features describe code. They grant no platform or operator rights.
// Scope permissions remain authoritative and may change during a request.
export const protocol = Object.freeze({
  major: 1,
  features: Object.freeze([
    'scopes',
    'inbox.lease',
    'inbox.controls',
    'origin.reply',
    'accounts.autoSession',
    'qq.receiver',
    'qq.permissions',
    'qq.media',
    'feishu.receiver',
    'hub',
    'telegram.receiver',
    'discord.receiver',
    'cli.adapter',
    'interactions',
    'message.chain',
    'manifests',
    'compatibility',
    'explain',
    'interaction.guard',
    'delivery.checked',
    'setup.guide',
    'diagnostics',
    'capability.catalog',
    'prompt.examples',
    'hook.filters',
  ]),
})

export function negotiate(request) {
  requireThat(request?.major === protocol.major, 'incompatible_world_protocol')
  const required = request.required
  requireThat(
    Array.isArray(required) &&
      required.length <= 64 &&
      required.every((x) => protocol.features.includes(x)),
    'missing_world_feature',
  )
  return protocol
}
