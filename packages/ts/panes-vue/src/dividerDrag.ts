/**
 * Drag policy for <PaneDivider>: the sizes its two flanking panes take for a
 * pointer travel of `delta` px.
 *
 * Axis-agnostic: "width" is the size along the group's axis (height in a
 * column group), `leftId` the leading pane (left / top) and `rightId` the
 * trailing one (right / bottom), and `delta` the travel along that axis.
 *
 * Kept out of the SFC so it is unit-testable against a real controller.
 */
import type { PaneGroupController } from './usePaneGroup.ts'

/**
 * Apply a divider drag of `delta` px to the panes either side of it, starting
 * from the sizes they had when the drag began. The same call serves keyboard
 * resize: a key press is a drag of one step from the current sizes.
 *
 * Drag toward the end → grow leading / shrink trailing; toward the start → the
 * reverse.
 *
 * With both sides resizable the boundary only *trades* size along the axis
 * between them, so the pair's total never changes. Getting there takes two
 * `resize()` calls and each one runs a full `enforceConstraints()`. Applying
 * the growing side while the group still carries the other side's old size
 * would overflow, and that intermediate solve would shrink every resizable
 * pane in the group. Clamping the travel to both minimums and applying the
 * shrinking side first keeps every intermediate layout within the container,
 * so neither solve has anything to redistribute.
 *
 * With one side resizable the other is flex or fixed, so there is no partner
 * to trade with: the pane grows only into the free space ({@link
 * PaneGroupController.maxWidthOf}).
 *
 * Either way the drag first calls {@link PaneGroupController.commitWidths}.
 * Each `resize()` re-solves from preferred widths, so without it a pane the
 * container had clamped would grow back toward its preference although the
 * drag never touched it.
 */
export function applyDividerDrag(
  ctl: PaneGroupController,
  leftId: string,
  rightId: string,
  startLeft: number,
  startRight: number,
  delta: number,
): void {
  const leftResizable = ctl.isResizable(leftId)
  const rightResizable = ctl.isResizable(rightId)
  if (!leftResizable && !rightResizable) return
  ctl.commitWidths()

  if (leftResizable && rightResizable) {
    const travel = Math.max(
      ctl.minWidthOf(leftId) - startLeft,
      Math.min(delta, startRight - ctl.minWidthOf(rightId)),
    )
    if (travel >= 0) {
      ctl.resize(rightId, startRight - travel)
      ctl.resize(leftId, startLeft + travel)
    } else {
      ctl.resize(leftId, startLeft + travel)
      ctl.resize(rightId, startRight - travel)
    }
    return
  }

  if (leftResizable) ctl.resize(leftId, Math.min(startLeft + delta, ctl.maxWidthOf(leftId)))
  if (rightResizable) ctl.resize(rightId, Math.min(startRight - delta, ctl.maxWidthOf(rightId)))
}
