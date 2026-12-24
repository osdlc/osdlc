/**
 * Markdown links, images, and bare URLs: label-only rendering in live mode,
 * image sources hidden with an {@link ImageWidget} block widget below the
 * line. Owns the link commands; `setLinkAt` (in `commands.ts`) is the
 * payload-shaped companion chrome calls directly — a bare `link.set` command
 * has no sensible no-payload run, so it is a helper, not a catalogue entry.
 */

import type { EditorState } from '@codemirror/state'
import { Decoration } from '@codemirror/view'
import { enclosingLink, enclosingMarkdownLink, insertLink, removeLinkAt } from '../commands.ts'
import type { EditorCommand } from '../commands/catalogue.ts'
import { defineEditorPlugin } from '../plugin.ts'
import { directUrl, isUnresolvedReference, linkDestination } from '../tree.ts'
import { ImageWidget } from './embeds.ts'
import { blockReplacedAt } from './widget-support.ts'

function singleLine(state: EditorState, from: number, to: number): boolean {
  return state.doc.lineAt(from).number === state.doc.lineAt(to).number
}

const linkInsert: EditorCommand = {
  id: 'link.insert',
  label: 'Insert link',
  icon: 'i-lucide-link',
  keybinding: 'mod+shift+k',
  group: 'link',
  scope: 'inline',
  run: insertLink,
  isActive: (state) =>
    enclosingMarkdownLink(state, state.selection.main.from, state.selection.main.to) !== null,
  slash: { keywords: ['url', 'href'], detail: '[label](url)' },
}

const linkRemove: EditorCommand = {
  id: 'link.remove',
  label: 'Remove link',
  icon: 'i-lucide-unlink',
  group: 'link',
  scope: 'inline',
  run: (view) => {
    const { from, to } = view.state.selection.main
    if (!enclosingLink(view.state, from, to)) return false
    removeLinkAt(view, { from, to })
    return true
  },
  isEnabled: (state) =>
    !state.readOnly &&
    enclosingLink(state, state.selection.main.from, state.selection.main.to) !== null,
  slash: { keywords: ['unlink'], detail: 'Replace the link with its text' },
}

export const linksPlugin = defineEditorPlugin({
  id: 'core.links',
  inline: {
    Link: (ref, cx) => {
      // A callout's `[!type]` token parses as a shortcut-reference link;
      // the callout chrome claims it.
      if (cx.claimed(ref.from, ref.to)) return false
      // A reference (`[text]`, `[text][]`, `[text][label]`) with no
      // definition is literal text, as the renderer shows it; its content
      // still renders.
      if (isUnresolvedReference(cx.state, ref.node)) return
      // Testing the two marks rather than the length gates and narrows in
      // one step — `getChildren` returns a dense array, so both are present
      // exactly when it holds two or more.
      const [open, close] = ref.node.getChildren('LinkMark')
      if (open && close) {
        cx.mark(open.to, close.from, 'cm-link')
        // A title on the next line (`[a](url\n"title")`) crosses a line
        // break; `cx.hide` hides each line's share and leaves the break.
        if (!cx.active) {
          cx.hide(open.from, open.to)
          cx.hide(close.from, ref.to)
        }
      }
    },
    Image: (ref, cx) => {
      const url = ref.node.getChild('URL')
      const raw = url ? linkDestination(cx.state.sliceDoc(url.from, url.to)) : null
      const options = cx.options
      const src = raw
        ? directUrl(raw)
          ? raw
          : (options?.provider.assetUrl(raw, options.notePath) ?? null)
        : null
      // Multi-line alt text or title: hiding leaves the line breaks, which would
      // show as blank lines, so the source stays visible.
      if (src && cx.mode === 'live' && !cx.active && singleLine(cx.state, ref.from, ref.to)) {
        cx.hide(ref.from, ref.to)
      } else {
        cx.mark(ref.from, ref.to, 'cm-url')
      }
      return false
    },
    URL: (ref, cx) => {
      cx.mark(ref.from, ref.to, 'cm-url')
      return false
    },
  },
  block: {
    Image: (ref, cx) => {
      // A rendered table draws its cells' images; a block widget would repeat them.
      if (blockReplacedAt(cx.state, ref.from, ref.to)) return false
      const url = ref.node.getChild('URL')
      if (!url) return false
      const raw = linkDestination(cx.state.sliceDoc(url.from, url.to))
      const options = cx.options
      const src = directUrl(raw) ? raw : (options?.provider.assetUrl(raw, options.notePath) ?? null)
      if (src) {
        const [open, close] = ref.node.getChildren('LinkMark')
        const alt = open && close ? cx.state.sliceDoc(open.to, close.from) : ''
        cx.place(
          cx.state.doc.lineAt(ref.from).to,
          Decoration.widget({
            widget: new ImageWidget(src, alt),
            side: 1,
            block: true,
            obsKind: 'block-widget',
          }),
        )
      }
      return false
    },
  },
  commands: [linkInsert, linkRemove],
})
