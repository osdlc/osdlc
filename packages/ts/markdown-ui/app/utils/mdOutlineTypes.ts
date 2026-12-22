/**
 * `MdOutlineEntry` — the outline shape `MdOutline` renders and emits.
 *
 * Unifies the layer's two outline producers: the engine's `OutlineEntry`
 * (`@osdlc/markdown-editor`: `depth`/`text`/`line`) and the renderer's
 * read-mode outline (`@osdlc/markdown-render`: `depth`/`text`/`id`). Both are
 * assignable to it; a consumer locates the heading by whichever of `line` or
 * `id` is present.
 *
 * @experimental
 */
export interface MdOutlineEntry {
  depth: number
  text: string
  line?: number
  id?: string
}
