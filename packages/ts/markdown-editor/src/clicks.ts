/**
 * Click dispatch for rendered elements: in live mode, a plain click on a
 * decorated element whose line is not being edited runs the plugin click
 * handlers (mod+click always runs them, meaning "new tab" to `onOpenLink`);
 * clicks on active lines fall through so the cursor positions normally.
 * Targets are recovered from the syntax tree at the clicked position — never
 * from the DOM text.
 */

import { syntaxTree } from '@codemirror/language'
import { EditorView } from '@codemirror/view'
import { activeLines } from './decorations.ts'
import { pluginsFacet } from './plugin.ts'
import { getMode } from './state.ts'

export const clickHandlers = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.button !== 0) return false
    // Shift+click is "extend the selection to here", and it is the only way to
    // do that with a pointer. Opening a link instead meant a selection could
    // never be extended across one. Shift is free for this: the modifier this
    // handler claims is `mod`, which `onOpenLink` reads as "new tab".
    if (event.shiftKey) return false
    if (getMode(view.state) !== 'live') return false

    // No `onOpenLink` gate here: host plugin click handlers run regardless;
    // each built-in open-link handler checks the option itself.
    const handlers = view.state.facet(pluginsFacet).clicks
    const target = event.target as HTMLElement | null
    if (!target?.closest) return false
    // The position comes from the first selector-matched element; the
    // handlers themselves are still each gated on their own selector below.
    let dom: HTMLElement | null = null
    for (const handler of handlers) {
      const match = target.closest<HTMLElement>(handler.selector)
      if (match) {
        dom = match
        break
      }
    }
    if (!dom) return false
    const pos = view.posAtDOM(dom)
    if (pos < 0 || pos > view.state.doc.length) return false

    const mod = event.metaKey || event.ctrlKey
    if (!mod && activeLines(view.state).has(view.state.doc.lineAt(pos).number)) {
      // Editing this line: let the click position the cursor.
      return false
    }

    const node = syntaxTree(view.state).resolveInner(pos, 1)
    for (const handler of handlers) {
      if (!target.closest(handler.selector)) continue
      if (handler.run(view, pos, node, event)) {
        event.preventDefault()
        return true
      }
    }
    return false
  },
})
