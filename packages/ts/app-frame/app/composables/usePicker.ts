// Native path pickers, as a host capability.
//
// Split into a pure, dependency-injected core (`pickDirectoryWithDeps`,
// `pickFileWithDeps` — bun-testable without a DOM or a Tauri runtime) and thin
// real-deps wrappers (`pickDirectory`, `pickFile`) that supply the actual
// plugin. Mirrors the `notifyWithDeps`/`notify` split in useNotifications.ts:
// the interesting logic is the branching, and the branching should be testable
// without a host.
//
// Why this cannot be a transport call:
// Choosing a directory happens on the machine the *window* is on; a backend —
// which may be a server the user is not sitting at — has no dialog to open and
// no screen to open it on. So this is a host capability, reached through the
// host, and no amount of finishing the backend produces it.
//
// Why the web build cannot do this:
// The File System Access API (`showDirectoryPicker`) is not a fallback: it hands
// back an opaque *handle* and never an absolute path, because exposing
// filesystem layout to a page is what it is designed to prevent. Every consumer
// of this composable needs an absolute path to hand to the backend, and a handle
// cannot be converted into one.
//
// So `pickerAvailable()` answers `false` on web. Callers are expected to branch
// on it and offer a typed-path fallback, validated by the backend rather than
// guessed at client-side about a filesystem the page cannot see.

import { isDesktopRuntime } from '../utils/runtime'

/**
 * How {@link pickDirectory} opens its dialog.
 *
 * @experimental
 */
export interface PickDirectoryOptions {
  /** Dialog title. Defaults to the host's own wording when omitted. */
  title?: string
  /** Absolute path to open at. Ignored by the host if it does not exist. */
  defaultPath?: string
}

/**
 * What {@link pickDirectoryWithDeps} needs from its host: which runtime it is
 * in, and the dialog, which answers `null` when the user cancels.
 *
 * @experimental
 */
export interface PickerDeps {
  isTauri: boolean
  openDirectoryDialog: (opts: PickDirectoryOptions) => Promise<string | null>
}

/**
 * One entry of a file picker's type filter: a label and bare extensions.
 *
 * @experimental
 */
export interface PickFileFilter {
  name: string
  extensions: string[]
}

/**
 * How {@link pickFile} opens its dialog.
 *
 * @experimental
 */
export interface PickFileOptions extends PickDirectoryOptions {
  /** Restrict the picker to these types. No filter shows every file. */
  filters?: PickFileFilter[]
}

/**
 * What {@link pickFileWithDeps} needs from its host: which runtime it is in,
 * and the dialog, which answers `null` when the user cancels.
 *
 * @experimental
 */
export interface FilePickerDeps {
  isTauri: boolean
  openFileDialog: (opts: PickFileOptions) => Promise<string | null>
}

/**
 * Thrown when a pick is attempted on a host that has no picker.
 *
 * Deliberately an error rather than a `null` return: `null` already means
 * **the user cancelled**, which is an ordinary outcome a caller handles by
 * doing nothing. Collapsing "you cancelled" and "this host cannot do that"
 * into one value would let a web build silently render a Browse button that
 * quietly does nothing every time it is pressed — the exact failure this
 * composable exists to make impossible.
 *
 * @experimental
 */
export class PickerUnavailableError extends Error {
  constructor() {
    super('no native picker on this host — gate the affordance on pickerAvailable()')
    this.name = 'PickerUnavailableError'
  }
}

/**
 * Pure picker core. Resolves to the chosen absolute path, or `null` if the
 * user dismissed the dialog. Throws {@link PickerUnavailableError} when the
 * host has no picker at all.
 *
 * @experimental
 */
export async function pickDirectoryWithDeps(
  opts: PickDirectoryOptions,
  deps: PickerDeps,
): Promise<string | null> {
  if (!deps.isTauri) throw new PickerUnavailableError()
  return deps.openDirectoryDialog(opts)
}

/**
 * Pure file-picker core, the same contract as {@link pickDirectoryWithDeps}:
 * the chosen absolute path, `null` on cancel, {@link PickerUnavailableError}
 * on a host without a picker.
 *
 * @experimental
 */
export async function pickFileWithDeps(
  opts: PickFileOptions,
  deps: FilePickerDeps,
): Promise<string | null> {
  if (!deps.isTauri) throw new PickerUnavailableError()
  return deps.openFileDialog(opts)
}

/**
 * Can this host open a native picker?
 *
 * Gate every Browse-style affordance on this. It is a plain boolean rather
 * than a promise so it can be used directly in a `v-if`.
 *
 * @experimental
 */
export function pickerAvailable(): boolean {
  // This checks only the runtime, so it relies on the product granting
  // `dialog:default`. Every product on `the host shell package` does, through the
  // synced `shell-plugins` capability. A frame-only product that offers Browse
  // must grant it itself, or Tauri refuses the call.
  return isDesktopRuntime()
}

/**
 * Open a native directory picker, resolving to the chosen absolute path or
 * `null` if the user cancelled.
 *
 * Throws {@link PickerUnavailableError} on a host without one, so check
 * {@link pickerAvailable} before offering the affordance.
 *
 * @experimental
 */
export async function pickDirectory(opts: PickDirectoryOptions = {}): Promise<string | null> {
  return pickDirectoryWithDeps(opts, {
    isTauri: isDesktopRuntime(),
    openDirectoryDialog: async ({ title, defaultPath }) => {
      const { open } = await import('@tauri-apps/plugin-dialog')
      const picked = await open({ directory: true, multiple: false, title, defaultPath })
      // The plugin's return type admits `string[]` because the same call
      // serves multi-select. `multiple: false` rules that out, but the type
      // does not know it — so this narrows rather than asserts.
      return Array.isArray(picked) ? (picked[0] ?? null) : picked
    },
  })
}

/**
 * Open a native file picker, resolving to the chosen absolute path or `null`
 * if the user cancelled. Gate on {@link pickerAvailable} first, as with
 * {@link pickDirectory}.
 *
 * @experimental
 */
export async function pickFile(opts: PickFileOptions = {}): Promise<string | null> {
  return pickFileWithDeps(opts, {
    isTauri: isDesktopRuntime(),
    openFileDialog: async ({ title, defaultPath, filters }) => {
      const { open } = await import('@tauri-apps/plugin-dialog')
      const picked = await open({ directory: false, multiple: false, title, defaultPath, filters })
      return Array.isArray(picked) ? (picked[0] ?? null) : picked
    },
  })
}
