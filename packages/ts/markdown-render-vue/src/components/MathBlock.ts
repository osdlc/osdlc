/**
 * `$math$` and `$$math$$` as Vue components. Rendering is the job of
 * `renderMath` in `@osdlc/markdown-render`; see its `math.ts` header for the lazy KaTeX import and the stylesheet the host
 * must supply. When that import fails — the optional `katex` peer is not
 * installed — the block shows its LaTeX source as readable code.
 */

import { defineComponent, h, onMounted, ref, watch, type PropType } from 'vue'
import { renderMath } from '@osdlc/markdown-render'
import { hastNodeText, type HastNode } from '../render.ts'

function latexOf(node: HastNode): string {
  return hastNodeText(node).trim()
}

/** Replace `el`'s content with the source as `<code class="markdown-math-fallback">`. */
export function showMathSource(el: HTMLElement, latex: string): void {
  const code = el.ownerDocument.createElement('code')
  code.className = 'markdown-math-fallback'
  code.textContent = latex
  el.replaceChildren(code)
}

function makeMathComponent(name: string, displayMode: boolean, tagName: string) {
  return defineComponent({
    name,
    props: {
      node: { type: Object as PropType<HastNode>, required: true },
    },
    setup(props) {
      const host = ref<HTMLElement | null>(null)

      // A later draw supersedes an earlier one that settles after it.
      let drawn = 0

      const draw = async () => {
        const el = host.value
        if (!el) return
        const token = ++drawn
        const latex = latexOf(props.node)
        try {
          const html = await renderMath(latex, displayMode)
          if (token !== drawn) return
          el.innerHTML = html
        } catch {
          if (token !== drawn) return
          showMathSource(el, latex)
        }
      }

      onMounted(draw)
      watch(() => latexOf(props.node), draw)

      return () =>
        h(tagName, {
          ref: host,
          class: displayMode
            ? 'markdown-math markdown-math-block'
            : 'markdown-math markdown-math-inline',
          'data-line': props.node.properties?.dataLine,
          // A fence's `^block-id` (lifted onto the `<pre>` by `rehypeCodeMeta`):
          // the anchor a `[[#^id]]` link scrolls to.
          id: props.node.properties?.id,
          'data-block-id': props.node.properties?.dataBlockId,
        })
    },
  })
}

/** `$$…$$` — a display-mode block. Routed from the `lang:math` fence key. */
export const MathBlock = makeMathComponent('MathBlock', true, 'div')

/** `$…$` — inline math. Routed from the `math-inline` key. */
export const MathInline = makeMathComponent('MathInline', false, 'span')
