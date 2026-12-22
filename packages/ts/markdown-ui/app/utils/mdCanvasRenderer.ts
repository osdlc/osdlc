/**
 * The Obsidian dialect for `@osdlc/json-canvas-vue` text nodes: adapts
 * `renderToHtml` to the board's `MarkdownRenderer` seam.
 */
import { type MarkdownRenderOptions, renderToHtml } from '@osdlc/markdown-render'

/**
 * Structural twin of the board's `MarkdownRenderer`. Declared here so the
 * layer does not depend on `@osdlc/json-canvas-vue`; the board accepts
 * this shape as-is.
 *
 * @experimental
 */
export interface MdCanvasRenderer {
  id: string
  name: string
  render(markdown: string): string | Promise<string>
  sanitized?: boolean
}

/**
 * Build the renderer a host registers with `registerMarkdownRenderer` and
 * selects with `setActiveRenderer('markdown-render')`.
 *
 * @experimental
 */
export function mdCanvasRenderer(options?: MarkdownRenderOptions): MdCanvasRenderer {
  return {
    id: 'markdown-render',
    name: 'Obsidian markdown',
    // The markdown-render pipeline sanitizes itself with rehype-sanitize. A second
    // DOMPurify pass at the canvas seam would strip the custom elements it
    // keeps (`<markdown-embed>`), so tell the seam not to run one.
    sanitized: options?.sanitize !== false,
    render: (markdown) => renderToHtml(markdown, options),
  }
}
