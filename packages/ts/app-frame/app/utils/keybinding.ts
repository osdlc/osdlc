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
 * One portable chord (`'mod+k'`), or several that run the same command. The
 * first is the primary one, the chord a hint shows. An empty list binds none.
 *
 * @experimental
 */
export type Chords = string | readonly string[]

/**
 * Per-OS chords; `default` covers any OS not named.
 *
 * @experimental
 */
export interface OsKeybindings {
  default?: Chords
  mac?: Chords
  windows?: Chords
  linux?: Chords
}

/**
 * Per-OS chords at the top level, with optional per-runtime overrides.
 *
 * @experimental
 */
export interface KeybindingMap extends OsKeybindings {
  desktop?: Chords | OsKeybindings
  web?: Chords | OsKeybindings
}

/**
 * A plain portable chord (`'mod+k'`), several, or a map that varies by runtime and OS.
 *
 * @experimental
 */
export type KeybindingSpec = Chords | KeybindingMap

/**
 * The runtime and OS that {@link resolveChords} picks chords for.
 * {@link keybindingEnv} makes the one of this window.
 *
 * @experimental
 */
export interface KeybindingEnv {
  runtime: KeybindingRuntime
  os: KeybindingOs
}

/**
 * Is this binding plain chords, the same in every runtime and OS, not a map?
 *
 * @experimental
 */
export function isChords(binding: KeybindingSpec): binding is Chords {
  return typeof binding === 'string' || Array.isArray(binding)
}

const toList = (chords: Chords | undefined): readonly string[] =>
  chords === undefined ? [] : typeof chords === 'string' ? [chords] : chords

function fromOs(map: OsKeybindings, os: KeybindingOs): Chords | undefined {
  return map[os] ?? map.default
}

/**
 * Every chord for one runtime and OS, the primary one first; empty when it is
 * unbound there. Most specific wins, and its list replaces the wider ones:
 *
 *   1. `<runtime>.<os>`
 *   2. `<runtime>` as chords, or `<runtime>.default`
 *   3. `<os>`
 *   4. `default`
 *
 * @experimental
 */
export function resolveChords(
  binding: KeybindingSpec | undefined,
  env: KeybindingEnv,
): readonly string[] {
  if (binding === undefined || isChords(binding)) return toList(binding)
  const runtime = binding[env.runtime]
  if (runtime !== undefined && isChords(runtime)) return toList(runtime)
  return toList((runtime && fromOs(runtime, env.os)) ?? fromOs(binding, env.os))
}

/**
 * The primary chord for one runtime and OS, the first of {@link resolveChords},
 * or undefined when it is unbound there.
 *
 * @experimental
 */
export function resolveKeybinding(
  binding: KeybindingSpec | undefined,
  env: KeybindingEnv,
): string | undefined {
  return resolveChords(binding, env)[0]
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
