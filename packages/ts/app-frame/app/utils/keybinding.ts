/**
 * A command's chord can differ by runtime (desktop shell or browser tab) and by
 * OS. The browser keeps ⌘W and ⇧⌘T for its own tabs, so a page never sees
 * them, while the desktop shell can bind them.
 *
 * `useWindowCommands()` (`composables/useShellWindow.ts`) resolves every
 * command's binding once for the window; its doc lists the surfaces that read it.
 */
import { isDesktopRuntime } from './runtime'

/**
 * Where the app runs, as far as chords care: in the desktop shell or in a
 * browser tab.
 *
 * @experimental
 */
export type KeybindingRuntime = 'desktop' | 'web'
/**
 * The operating system a chord is meant for.
 *
 * @experimental
 */
export type KeybindingOs = 'mac' | 'windows' | 'linux'

/**
 * Per-OS chords; `default` covers any OS not named.
 *
 * @experimental
 */
export interface OsKeybindings {
  default?: string
  mac?: string
  windows?: string
  linux?: string
}

/**
 * Per-OS chords at the top level, with optional per-runtime overrides.
 *
 * @experimental
 */
export interface KeybindingMap extends OsKeybindings {
  desktop?: string | OsKeybindings
  web?: string | OsKeybindings
}

/**
 * A plain portable chord (`'mod+k'`), or a map that varies by runtime and OS.
 *
 * @experimental
 */
export type KeybindingSpec = string | KeybindingMap

/**
 * The runtime and OS that {@link resolveKeybinding} picks a chord for.
 * {@link keybindingEnv} makes the one of this window.
 *
 * @experimental
 */
export interface KeybindingEnv {
  runtime: KeybindingRuntime
  os: KeybindingOs
}

function fromOs(map: OsKeybindings, os: KeybindingOs): string | undefined {
  return map[os] ?? map.default
}

/**
 * The chord for one runtime and OS, or undefined when it is unbound there.
 * Most specific wins:
 *
 *   1. `<runtime>.<os>`
 *   2. `<runtime>` as a string, or `<runtime>.default`
 *   3. `<os>`
 *   4. `default`
 *
 * @experimental
 */
export function resolveKeybinding(
  binding: KeybindingSpec | undefined,
  env: KeybindingEnv,
): string | undefined {
  if (binding === undefined || typeof binding === 'string') return binding
  const runtime = binding[env.runtime]
  if (typeof runtime === 'string') return runtime
  return (runtime && fromOs(runtime, env.os)) ?? fromOs(binding, env.os)
}

/**
 * The other runtime: `web` for `desktop`, and `desktop` for `web`.
 *
 * @experimental
 */
export const otherRuntime = (runtime: KeybindingRuntime): KeybindingRuntime =>
  runtime === 'desktop' ? 'web' : 'desktop'

/**
 * The runtime and OS this window's chords resolve for.
 *
 * @experimental
 */
export function keybindingEnv(os: KeybindingOs): KeybindingEnv {
  return { runtime: isDesktopRuntime() ? 'desktop' : 'web', os }
}
