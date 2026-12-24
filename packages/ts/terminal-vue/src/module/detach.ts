/**
 * Detach and dock for the terminal panel. The pure parts: what a frame instance is, what travels in
 * its serialized state, and what each value of the `detachedClose` setting means to the
 * frame. The controller applies them.
 *
 * Two kinds of instance leave the main window:
 *
 *   `main`   the whole panel: every tab and split. The window it opens is the
 *            panel's own, `view.terminal.panel.main`.
 *   a tab    one tab and its splits, keyed by the tab's id (`t…`, never a dot).
 *            The window is `view.terminal.panel.<tabId>`.
 *
 * The state is the layout and nothing else. A session is not in it: the shell
 * stays in the host, and the new window attaches to the same id.
 */
import { parseLayout, serializeLayout, type LayoutState } from '../core/layout.ts'
import type { DetachedClose } from '../core/settings.ts'

/** The default frame instance: the whole panel. */
export const PANEL_INSTANCE = 'main'

/** The state key under which the layout travels (the frame carries flat strings). */
export const LAYOUT_PARAM = 'layout'

/**
 * The frame's `onWindowClose` policies.
 *
 * @experimental
 */
export type FrameClosePolicy = 'dock' | 'close'

/**
 * What the setting means to the frame:
 *
 *   redock      `dock`   closing the window returns the layout to the main window
 *   background  `close`  the state is discarded; the sessions keep running, unattached
 *   kill        `close`  the state is discarded; the module then ends the sessions
 *
 * @experimental
 */
export function framePolicy(setting: DetachedClose): FrameClosePolicy {
  return setting === 'redock' ? 'dock' : 'close'
}

/**
 * A tab's frame instance key. Layout ids carry no dot; this keeps that true for any id.
 *
 * @experimental
 */
export const tabInstanceKey = (tabId: string): string => tabId.replace(/[.\s]/g, '_')

export function layoutParams(state: LayoutState): Record<string, string> {
  return { [LAYOUT_PARAM]: serializeLayout(state) }
}

/**
 * The layout a serialized instance carries; empty for missing or mangled state.
 *
 * @experimental
 */
export function layoutFromParams(params: Record<string, string>): LayoutState {
  return parseLayout(params[LAYOUT_PARAM])
}
