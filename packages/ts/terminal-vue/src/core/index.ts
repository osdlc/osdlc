/**
 * `@osdlc/terminal-vue/core`: the layer `./module` and `<TerminalView>` build on.
 * Imports no Vue (`tests/noVue.test.ts` holds that).
 */
export * from './frame.ts'
export * from './transport.ts'
export {
  createTauriTransport,
  isTauri,
  type TauriApi,
  type TauriTransportOptions,
} from './tauri-transport.ts'
export { createWsTransport, TerminalHttpError, type WsTransportOptions } from './ws-transport.ts'
export {
  connectBrowserTransport,
  fetchTerminalToken,
  lazyTransport,
  type BrowserTransportOptions,
  type FetchLike,
} from './browser-transport.ts'
export { TerminalClient, type TerminalClientOptions, type TerminalSink } from './client.ts'
export {
  DEFAULT_FONT_FAMILY,
  createTerminalView,
  type TerminalViewHandle,
  type TerminalViewOptions,
} from './view.ts'
export { type FlowStats, type RendererKind, type ViewMetrics } from './metrics.ts'
export { observeTheme, readTerminalTheme, resolveToken } from './theme.ts'
export {
  DEFAULT_COMMANDS_TO_SKIP_SHELL,
  PALETTE_COMMANDS,
  isSkipShell,
  platformChord,
  routeChord,
  type ChordCommand,
  type ChordRoute,
  type KeyPolicyConfig,
  type PlatformChordAction,
  type RouteInput,
} from './keyPolicy.ts'
export { createKeyHandler, type KeyHandlerDeps } from './keyHandler.ts'
/**
 * The panel's tabs and splits as plain, immutable data: add, split, close, focus, serialize and parse.
 *
 * @experimental
 */
export * as layout from './layout.ts'
export {
  DEFAULT_SETTINGS,
  createSettingsStore,
  normalizeSettings,
  SETTINGS_STORAGE_KEY,
  type CloseOnExit,
  type DetachedClose,
  type LinkActivation,
  type SettingsStore,
  type TerminalSettings,
} from './settings.ts'
