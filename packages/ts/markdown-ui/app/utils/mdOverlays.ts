/**
 * Visibility rules for the overlay chrome (`MdBubbleMenu`, `MdLinkPopover`,
 * `MdTableMenu`), pure over the engine's `AnchorContext` so headless tests
 * exercise the structural half of each component's `visible`. Each component
 * ANDs its predicate with the matching screen rect being non-null (null under
 * jsdom, real in a browser), since it cannot position itself without one.
 */

import type { AnchorContext } from '@osdlc/markdown-editor'
import type { MdMode } from './mdTypes'

/**
 * The bubble menu shows over a non-empty selection outside code, in `live`
 * mode ONLY. The rule for `source`: selecting raw markup there is how markup
 * gets edited by hand — `**` and `[[` are the content, a floating strip that
 * covers text to offer the same formatting the markup already spells out is
 * noise, and the toolbar still serves it. (`anchorContext` itself nulls the
 * selection when its head sits inside code.)
 *
 * @experimental
 */
export function mdBubbleVisible(anchors: AnchorContext | null, mode: MdMode): boolean {
  return mode === 'live' && anchors?.selection != null
}

/**
 * The link popover shows while the cursor sits inside a link of any kind.
 *
 * @experimental
 */
export function mdLinkPopoverVisible(anchors: AnchorContext | null): boolean {
  return anchors?.link != null
}

/**
 * The table menu anchors to the table enclosing the cursor. Whether it
 * actually renders also depends on the catalogue carrying `table.*` ids —
 * see `MdTableMenu`'s header.
 *
 * @experimental
 */
export function mdTableMenuVisible(anchors: AnchorContext | null): boolean {
  return anchors?.table != null
}
