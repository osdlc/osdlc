/**
 * Runtime-mutable options, distinct from the static `optionsFacet` in
 * `state.ts`: values a host may change after the editor exists, without a
 * rebuild. Lives in its own compartment so {@link setOptions} can
 * reconfigure. The mermaid plugin reads `mermaidTheme` when building
 * its widgets; the tables plugin reads `tableEditing`, `tableControls` and
 * `tablePadding`.
 */

import { Compartment, type EditorState, Facet } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { MermaidTheme } from '@osdlc/markdown-render'
import type { TableEditing } from './plugins/table-cell-editor.ts'
import type { TablePadding } from './plugins/table-writes.ts'
import { redrawEffect } from './state.ts'

/**
 * The options {@link setOptions} can change on a live editor, without rebuilding it.
 *
 * @experimental
 */
export interface MutableOptions {
  /** Theme handed to `renderMermaid`. Default `'default'`. */
  mermaidTheme?: MermaidTheme
  /**
   * How an active table is edited. `'cell'` (default) keeps it rendered and
   * edits one cell at a time; `'source'` shows its markdown.
   */
  tableEditing?: TableEditing
  /**
   * Show the hover bars that add a row or column to a rendered table, and
   * reserve the space under the table they need. Default `true`.
   */
  tableControls?: boolean
  /**
   * Pad an edited table so its pipes line up in the source, once the cursor
   * leaves it (`padTable` from `@osdlc/gfm-table`). `true` caps a column at
   * 40 display columns; `{ maxColumnWidth }` sets the cap, a positive
   * integer. Any other cap turns padding off. Default `false`: edits change
   * only the bytes they write.
   */
  tablePadding?: TablePadding
}

/** The current {@link MutableOptions}. Widgets read this per render. */
export const mutableOptionsFacet = Facet.define<MutableOptions, MutableOptions>({
  combine: (values) => values[0] ?? {},
})

/**
 * The compartment {@link mutableOptionsFacet} lives in. Module-level for the
 * same reason as `modeCompartment`.
 */
export const optionsCompartment = new Compartment()

/**
 * The current mutable options of `state`, as last set by {@link setOptions}.
 *
 * @experimental
 */
export function getOptions(state: EditorState): MutableOptions {
  return state.facet(mutableOptionsFacet)
}

/**
 * Merge `patch` into the mutable options via compartment reconfiguration,
 * and force a full re-render: the reconfigure rebuilds the StateField
 * decoration layers (they watch `tr.reconfigured`), while the explicit
 * {@link redrawEffect} guarantees every layer — including any keyed only on
 * the redraw signal — recomputes against the new options.
 *
 * A `mermaidTheme` change needs nothing more; see `mermaidHtmlCache` in
 * `plugins/mermaid.ts`.
 *
 * @experimental
 */
export function setOptions(view: EditorView, patch: Partial<MutableOptions>): void {
  const next = { ...getOptions(view.state), ...patch }
  view.dispatch({
    effects: [optionsCompartment.reconfigure(mutableOptionsFacet.of(next)), redrawEffect.of(null)],
  })
}
