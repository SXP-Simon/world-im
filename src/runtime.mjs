// Public embedding surface. No CLI execution, login, socket or listener on import.
export { server } from './server.mjs'
export { qqReceiver, qqPeer } from './qq-receiver.mjs'
export { feishuReceiver } from './feishu-receiver.mjs'
export { telegramReceiver } from './telegram-receiver.mjs'
export { discordReceiver } from './discord-receiver.mjs'
export { cliAdapter, larkCliAdapter } from './cli-adapter.mjs'
export { hub } from './hub.mjs'
export { negotiate, protocol } from './protocol.mjs'
