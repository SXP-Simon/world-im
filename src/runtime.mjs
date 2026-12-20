// Public embedding surface. No CLI execution, login, socket or listener on import.
export { server } from './server.mjs'
export { qqReceiver, qqPeer } from './qq-receiver.mjs'
export { feishuReceiver } from './feishu-receiver.mjs'
export { telegramReceiver } from './telegram-receiver.mjs'
export { discordReceiver } from './discord-receiver.mjs'
export { cliAdapter, larkCliAdapter } from './cli-adapter.mjs'
export { hub } from './hub.mjs'
export { negotiate, protocol } from './protocol.mjs'
export {
  manifests,
  getManifest,
  getSetupGuide,
  getCapabilityCatalog,
  getPromptExamples,
  listManifests,
  validateManifest,
  declaredActions,
  declaredMatchFilters,
} from './manifests.mjs'
export {
  checkCompatibility,
  PENGUIN_IM_CONSUMER,
  PENGUIN_IM_RICH_CONSUMER,
  BOARD_AUDIT_CONSUMER,
  consumerPresets,
} from './compatibility.mjs'
export { explainRouting, SAMPLE_SCENARIOS } from './explain.mjs'
export { InteractionGuard } from './interaction-guard.mjs'
export {
  sendChecked,
  DeliveryTracker,
  DELIVERY_STATES,
  DELIVERY_STATE_LABELS,
} from './delivery-checked.mjs'
export {
  DIAGNOSTIC_STAGES,
  STAGE_LABELS,
  redactSecrets,
  buildDiagnostic,
  diagnoseBotSetup,
} from './diagnostics.mjs'
export {
  DEFAULT_HOOK_FILTER_TIMEOUT_MS,
  MAX_HOOK_FILTER_STDOUT_BYTES,
  SECRET_ENV_KEY_PATTERN,
  HOOK_FILTER_DIRECTIONS,
  INBOUND_HOOK_ACTIONS,
  OUTBOUND_HOOK_ACTIONS,
  sanitizeHookFilterEnv,
  matchesHookFilterScope,
  runHookFilterCommand,
  evaluateInboundHooks,
  evaluateOutboundHooks,
} from './hook-filters.mjs'
