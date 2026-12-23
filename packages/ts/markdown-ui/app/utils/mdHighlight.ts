/**
 * The layer's shared Shiki highlighting pass.
 *
 * `@osdlc/markdown-render` highlights only with a pass the consumer brings
 * (`MarkdownRenderOptions.highlight`), and its Shiki pass sits on the `/shiki`
 * subpath, so a build that never imports it emits no Shiki chunks. This layer
 * already depends on the renderer, so it can hand its consumers a ready pass —
 * and that matters for the experiences that mount `MdViewer` as an
 * auto-imported component WITHOUT declaring the renderer;
 * reaching for `@osdlc/markdown-render/shiki` there would mean a dependency
 * those apps deliberately do not have.
 *
 * One instance for the whole app, because `<MarkdownRender>` compares the
 * pass by identity to decide whether it can reuse its processor — a fresh pass
 * per call would rebuild the pipeline on every render.
 */

import type { HighlightPass } from '@osdlc/markdown-render'
import { rehypeShiki } from '@osdlc/markdown-render/shiki'

let shared: HighlightPass | null = null

/**
 * The shared pass. Shiki itself loads on the first highlightable fence.
 *
 * @experimental
 */
export function mdHighlight(): HighlightPass {
  shared ??= rehypeShiki()
  return shared
}
