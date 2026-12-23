/**
 * The module registry of the app-frame layer, as one entry for code that is not a Nuxt app: the
 * module manifest types, `defineModule` and `registerModule`, the permission check, the context
 * keys and the window commands. Inside a Nuxt app the same names are auto-imported.
 *
 * Everything else is reachable by path under `app/composables/`.
 *
 * @experimental
 */
export {
  defineModule,
  registerModule,
  type CommandContribution,
  type ModuleContext,
  type ModuleHandle,
  type ModuleManifest,
  type PanelContribution,
  type ServiceKey,
  type SettingsSectionDecl,
} from '../app/composables/useContributions.ts'
export { can } from '../app/composables/useAccess.ts'
export { useContextKeys } from '../app/composables/useContextKeys.ts'
export { useWindowCommands } from '../app/composables/useShellWindow.ts'
