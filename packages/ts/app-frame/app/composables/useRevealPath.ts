// Showing a local path in the system file manager (Finder on macOS), as a host
// capability: `revealPath` selects an item in its parent folder, `openFolder`
// opens a folder to show what is in it.
//
// Only a Tauri host can do it: it goes through the opener plugin's
// `revealItemInDir` / `openPath`. The host app opts in by depending on
// `tauri-plugin-opener` and granting `opener:allow-reveal-item-in-dir`, and
// for `openFolder` `opener:allow-open-path` scoped to the folders it opens. A web
// build has no file manager to reach, so `revealAvailable()` is `false` there
// and callers draw no button.
//
// Split like `useExternalLink`: a pure core with injected deps, and a thin
// wrapper that supplies the real ones.

import { isDesktopRuntime } from '../utils/runtime'

/**
 * What {@link revealPathWithDeps} needs from its host: which runtime it is in,
 * and how to show an item in the file manager.
 *
 * @experimental
 */
export interface RevealPathDeps {
  isTauri: boolean
  /** The opener plugin's `revealItemInDir`. */
  reveal: (path: string) => Promise<void>
}

/**
 * What {@link openFolderWithDeps} needs from its host: which runtime it is in,
 * and how to open a folder.
 *
 * @experimental
 */
export interface OpenFolderDeps {
  isTauri: boolean
  /** The opener plugin's `openPath`. */
  open: (path: string) => Promise<void>
}

/**
 * `false` means nothing was shown: no host, an empty path, or a refused call.
 *
 * @experimental
 */
export async function revealPathWithDeps(path: string, deps: RevealPathDeps): Promise<boolean> {
  if (!deps.isTauri || path === '') return false
  try {
    await deps.reveal(path)
    return true
  } catch {
    return false
  }
}

/**
 * `false` means nothing was opened: no host, an empty path, or a refused call.
 *
 * @experimental
 */
export async function openFolderWithDeps(path: string, deps: OpenFolderDeps): Promise<boolean> {
  if (!deps.isTauri || path === '') return false
  try {
    await deps.open(path)
    return true
  } catch {
    return false
  }
}

/**
 * Whether a desktop host is present; the product must still grant opener permission.
 *
 * @experimental
 */
export function revealAvailable(): boolean {
  return isDesktopRuntime()
}

/**
 * Show the absolute `path` selected in the file manager.
 *
 * @experimental
 */
export function revealPath(path: string): Promise<boolean> {
  return revealPathWithDeps(path, {
    isTauri: isDesktopRuntime(),
    reveal: async (target) => {
      const { revealItemInDir } = await import('@tauri-apps/plugin-opener')
      await revealItemInDir(target)
    },
  })
}

/**
 * Open the absolute folder `path` in the file manager, showing its contents.
 *
 * @experimental
 */
export function openFolder(path: string): Promise<boolean> {
  return openFolderWithDeps(path, {
    isTauri: isDesktopRuntime(),
    open: async (target) => {
      const { openPath } = await import('@tauri-apps/plugin-opener')
      await openPath(target)
    },
  })
}
