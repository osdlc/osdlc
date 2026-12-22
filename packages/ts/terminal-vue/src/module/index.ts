/** `@osdlc/terminal-vue/module`: the terminal frame module's Vue-free half. */
export * from './service.ts'
export {
  TERMINAL_FOCUS_KEY,
  TERMINAL_MODULE_ID,
  TERMINAL_PANEL_ID,
  TERMINAL_SETTINGS_TOPIC,
  createTerminalModule,
  type HostCommand,
  type OpenInTerminalTarget,
  type ServiceKeyLike,
  type TerminalDetachHost,
  type TerminalFrameHost,
  type TerminalModuleContext,
  type TerminalModuleManifest,
  type TerminalModuleOptions,
  type TerminalServiceKeys,
} from './terminalModule.ts'
export {
  createTerminalController,
  LAYOUT_STORAGE_PREFIX,
  type TerminalController,
} from './controller.ts'
export { setTerminalRuntime, useTerminalRuntime } from './runtime.ts'
export { framePolicy, layoutFromParams, tabInstanceKey, type FrameClosePolicy } from './detach.ts'
