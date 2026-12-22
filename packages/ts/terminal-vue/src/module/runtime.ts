/**
 * The running module's handles for the panel component. The frame mounts a
 * panel's component with no props, so the component reads the module it belongs
 * to from here; `setup` sets it and its disposer clears it.
 */
import type { TerminalController } from './controller.ts'
import type { OpenTerminalOptions } from './service.ts'

export interface TerminalRuntime {
  controller: TerminalController
  /** The xterm key handler, one per window: the skip-shell policy against the live commands. */
  keyHandler(event: KeyboardEvent): boolean
  /** Where a new terminal starts (the module's `defaultCwd`). */
  startIn(): OpenTerminalOptions
  /** Where a split starts: its source pane's current directory, else `startIn()`. */
  splitIn(): OpenTerminalOptions
  /** Per-tab detach, over the frame's view host. Inert where the frame has none. */
  detach: {
    canDetachTab(tabId: string): boolean
    detachTab(tabId: string): void
    /** The tab's window is acknowledged: the panel stops drawing it. Reactive in a Vue effect. */
    isTabHidden(tabId: string): boolean
  }
  /** Move a drawn tab, by indexes into the tabs this window draws. */
  moveTab(from: number, to: number): void
  /** Open the frame's tab context menu for `tabId`. Absent where the frame has none. */
  openTabMenu?(tabId: string, x: number, y: number): void
}

let current: TerminalRuntime | undefined

/**
 * Set the runtime that {@link useTerminalRuntime} returns, or clear it with `undefined`. The
 * module sets it while it runs; a test sets a fake one to mount a component on its own.
 *
 * @experimental
 */
export function setTerminalRuntime(runtime: TerminalRuntime | undefined): void {
  current = runtime
}

/**
 * The module's runtime; throws if the module is not running.
 *
 * @experimental
 */
export function useTerminalRuntime(): TerminalRuntime {
  if (!current) throw new Error('the terminal module is not running')
  return current
}
