/**
 * Shared types of the markdown-ui layer: the mode enum, the provider a host
 * hands `MdSurface`, the plugin unit products register, and the surface API
 * `useActiveMarkdownSurface` exposes.
 *
 * Type-only imports throughout — this file must never pull `@codemirror/*`
 * (or engine) values into the layer's auto-import graph.
 */

import type { EditorView } from '@codemirror/view'
import type {
  EditorCommand,
  EditorIndexProvider,
  EditorPlugin,
  NoteFinding,
} from '@osdlc/markdown-editor'
import type { MarkdownRenderOptions } from '@osdlc/markdown-render'
import type { ComponentMap } from '@osdlc/markdown-render-vue'
import type { Ref, ShallowRef } from 'vue'
import type { MdOutlineEntry } from './mdOutlineTypes'
import type { MdToolbarGroup } from './mdToolbarLayout'

/**
 * `read` renders through `MdViewer`; `live`/`source` mount the editor.
 *
 * @experimental
 */
export type MdMode = 'read' | 'live' | 'source'

/**
 * All modes, in toggle order.
 *
 * @experimental
 */
export const MD_MODES: readonly MdMode[] = ['read', 'live', 'source']

/**
 * Everything `MdSurface` needs from the host's store: the engine's index
 * contract (`EditorIndexProvider`, whose optional `loadNote`,
 * `searchHeadings`, and `saveAttachment` are inherited as-is) plus
 * invalidation. The layer reads two of the inherited optionals for chrome
 * gating: `loadNote` enables the hover preview and viewer embeds;
 * `saveAttachment` presence gates `MdInsertMenu`'s `insert.attachment` row.
 *
 * @experimental
 */
export interface MarkdownProvider extends EditorIndexProvider {
  /** Subscribe to index/asset changes; returns an unsubscribe. The surface redraws on fire. */
  onInvalidate?(cb: () => void): () => void
}

/**
 * One product-registered extension unit: editor plugins, renderer component
 * overrides, and render options under a single id.
 *
 * @experimental
 */
export interface MarkdownPlugin {
  id: string
  editor?: EditorPlugin | EditorPlugin[]
  components?: ComponentMap
  renderOptions?: Partial<MarkdownRenderOptions>
  /**
   * Commands this plugin contributes. Sugar for an `editor` plugin carrying
   * only `commands`: `mdEditorPlugins` wraps them as the `EditorPlugin`
   * `host.<id>`, so they enter the engine's one catalogue and get keymap
   * (from `keybinding`), slash menu, `runCommand`, and every chrome surface
   * alike. No second command list exists on the layer side.
   */
  commands?: EditorCommand[]
  /**
   * Toolbar groups appended after the default layout (pruned like it).
   * Group ids must be unique across the merged layout — on a collision with
   * an id in `MD_TOOLBAR_DEFAULT_LAYOUT` or an earlier plugin's,
   * `mdFilterToolbarLayout` keeps the first occurrence and drops the rest.
   */
  toolbar?: MdToolbarGroup[]
}

/**
 * A host's validation finding, drawn on its 1-based body line in edit mode.
 *
 * @experimental
 */
export type MdFinding = NoteFinding

/**
 * What a mounted `MdSurface` exposes, mirrored to `useActiveMarkdownSurface`.
 *
 * @experimental
 */
export interface MdSurfaceApi {
  view: ShallowRef<EditorView | null>
  focus(): void
  cycleMode(): void
  redraw(): void
  scrollToLine(line: number): void
  /**
   * Replace the editor's finding markers; empty clears. No-op in read mode.
   * A line inside a rendered table marks its row. While editing, a marker
   * follows its line until that line is deleted.
   */
  setFindings(findings: readonly MdFinding[]): void
  scrollToHeading(target: string | MdOutlineEntry): void
  mode: Ref<MdMode>
}

/**
 * What `MdEditorPane` exposes to `MdSurface`: the edit-mode half of the
 * surface API. Internal — the surface reaches the pane only through
 * `defineAsyncComponent`, so this is the type that stands in for the SFC.
 *
 * @experimental
 */
export interface MdEditorPaneApi {
  focus(): void
  redraw(): void
  scrollToLine(line: number): void
  setFindings(findings: readonly MdFinding[]): void
  /** Edit-mode heading jump; no-op without a match. */
  scrollToHeading(target: string | MdOutlineEntry): void
}
