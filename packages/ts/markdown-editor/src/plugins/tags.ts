/** Hashtags: the tag mark, `#` completion, and click-to-open. */

import type { SyntaxNode } from '@lezer/common'
import { tagCompletionSource } from '../autocomplete.ts'
import { type ClickHandler, defineEditorPlugin } from '../plugin.ts'
import { optionsFacet } from '../state.ts'

const openTag: ClickHandler = {
  selector: '.cm-hashtag',
  run(view, _pos, node, event) {
    let n: SyntaxNode | null = node
    for (; n; n = n.parent) {
      if (n.name !== 'HashTag') continue
      const options = view.state.facet(optionsFacet)
      if (!options?.onOpenLink) return false
      const tag = view.state.sliceDoc(n.from + 1, n.to)
      options.onOpenLink(
        { kind: 'external', path: `#${tag}`, display: `#${tag}` },
        event.metaKey || event.ctrlKey,
      )
      return true
    }
    return false
  },
}

export const tagsPlugin = defineEditorPlugin({
  id: 'core.tags',
  inline: {
    HashTag: (ref, cx) => {
      cx.mark(ref.from, ref.to, 'cm-hashtag')
      return false
    },
  },
  completions: [tagCompletionSource],
  clicks: [openTag],
})
