/**
 * Wikilinks: resolved/missing marks with brackets hidden in live mode,
 * `[[` note and `[[#`/`[[Note#` heading completion, and click-to-open on the
 * rendered link (a no-op without `onOpenLink`).
 */

import type { SyntaxNode } from '@lezer/common'
import { wikilinkCompletionSource } from '../autocomplete.ts'
import { type ClickHandler, defineEditorPlugin } from '../plugin.ts'
import { optionsFacet } from '../state.ts'
import { resolveTarget, wikilinkTarget } from '../tree.ts'

const openWikilink: ClickHandler = {
  selector: '.cm-wikilink',
  run(view, _pos, node, event) {
    let n: SyntaxNode | null = node
    for (; n; n = n.parent) {
      if (n.name !== 'Wikilink') continue
      const options = view.state.facet(optionsFacet)
      if (!options?.onOpenLink) return false
      const target = wikilinkTarget(view.state, n)
      if (!target) return false
      const resolution = resolveTarget(options, target)
      // Missing links fall through so the click still places the cursor.
      if (resolution.kind === 'missing') return false
      options.onOpenLink(resolution, event.metaKey || event.ctrlKey)
      return true
    }
    return false
  },
}

export const wikilinksPlugin = defineEditorPlugin({
  id: 'core.wikilinks',
  inline: {
    Wikilink: (ref, cx) => {
      const target = wikilinkTarget(cx.state, ref.node)
      if (!target) return false
      const missing = resolveTarget(cx.options, target).kind === 'missing'
      cx.mark(
        ref.from,
        ref.to,
        missing ? 'cm-wikilink cm-wikilink-missing' : 'cm-wikilink cm-wikilink-resolved',
      )
      if (!cx.active) {
        const alias = ref.node.getChild('WikilinkAlias')
        if (alias) {
          // `[[target|alias]]` — hide through the pipe, show the alias.
          cx.hide(ref.from, alias.from)
          cx.hide(alias.to, ref.to)
        } else {
          cx.hide(ref.from, ref.from + 2)
          cx.hide(ref.to - 2, ref.to)
        }
      }
      return false
    },
  },
  completions: [wikilinkCompletionSource],
  clicks: [openWikilink],
})
