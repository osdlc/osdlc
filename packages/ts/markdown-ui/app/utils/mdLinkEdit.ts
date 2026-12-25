/**
 * `MdLinkPopover`'s edit path over the engine's link helpers. Every edit
 * re-derives the link from the tree at the CURSOR at dispatch time
 * (`anchorContext`) rather than trusting the anchors prop's `from..to` — an
 * edit elsewhere may have moved or removed the link since the anchors were
 * read. Embeds (`![[x]]`) are excluded: `setLinkAt`'s kind union has no
 * embed, and `removeLinkAt` derives its node from Link/Wikilink only, so it
 * would silently no-op. The popover renders Open only for those.
 *
 * A read-only document is refused here too. `setLinkAt`/`removeLinkAt`
 * dispatch directly, and CodeMirror's `readOnly` facet does not block a
 * dispatch: every catalogue command checks it itself, and this path skips the
 * catalogue.
 */

import { EditorSelection, type EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { anchorContext, enclosing, removeLinkAt, setLinkAt } from '@osdlc/markdown-editor'

/**
 * The kind of a link and the document offsets of its whole markup, brackets
 * included. {@link mdLinkAtCursor} returns it. The offsets hold only for the
 * editor state they were read from, so read them again after an edit.
 *
 * @experimental
 */
export interface MdLinkRange {
  kind: 'wikilink' | 'markdown'
  from: number
  to: number
}

/**
 * The wikilink or markdown link enclosing the main selection head, per the tree.
 *
 * @experimental
 */
export function mdLinkAtCursor(state: EditorState): MdLinkRange | null {
  const link = anchorContext(state).link
  if (!link || link.kind === 'embed') return null
  return { kind: link.kind, from: link.from, to: link.to }
}

/**
 * Rewrite the link at the cursor with `target` and `alias` (a markdown
 * link's label). The alias is ALWAYS passed: `setLinkAt` defaults a missing
 * alias to the range's existing text, which for an existing link is the old
 * link markup itself. A blank alias collapses to the target, which the
 * engine writes as `[[target]]` / `[target](target)`. False when no link
 * encloses the cursor, the target is blank, or the document is read-only.
 *
 * `target` is the destination itself, as the anchors report it (no `<…>`,
 * no backslash escapes); `setLinkAt` writes it in a form Lezer reads back
 * (`<…>` for a whitespace-bearing target, escapes for stray parens).
 * `keepTarget` leaves a markdown link's destination exactly as written and
 * rewrites only its label: re-encoding would turn `<a)b>` into `a\)b`, and
 * `<>` decodes to a blank target that would otherwise be refused.
 *
 * Two things `setLinkAt` leaves to its caller:
 * - It parks the cursor at the rewritten link's END, and `anchorContext`
 *   resolves the link STARTING there first — with `[[a]][[b]]` the next
 *   apply would retarget `[[b]]`. The cursor is moved back inside the
 *   rewritten link (`from + 1`; every link is at least `[[x]]` long).
 * - It replaces the whole link, and the popover edits only the URL, so a
 *   markdown link's `"title"` is read from the tree and carried over onto
 *   the new target.
 *
 * @experimental
 */
export function mdApplyLinkAtCursor(
  view: EditorView,
  input: { target: string; alias: string; keepTarget?: boolean },
): boolean {
  if (view.state.readOnly) return false
  const raw = input.target.trim()
  const link = mdLinkAtCursor(view.state)
  if (!link) return false
  let alias = input.alias.trim() || raw
  if (link.kind === 'wikilink') {
    // The wikilink parser rejects `[`, a `]]` or a trailing `]` ends the link early, and `|` splits target from alias.
    const breaks = (s: string) => s.includes('[') || s.includes(']]') || s.endsWith(']')
    if (breaks(alias) || breaks(raw) || raw.includes('|')) return false
  } else {
    // The label the popover seeds from the tree is already valid markdown.
    if (alias !== mdMarkdownLinkLabel(view.state, link)) alias = escapeUnbalancedBrackets(alias)
  }
  if (input.keepTarget && link.kind === 'markdown') {
    if (!setMarkdownLabel(view, link, alias)) return false
  } else {
    if (!raw) return false
    const title = link.kind === 'markdown' ? mdMarkdownLinkTitle(view.state, link) : undefined
    setLinkAt(view, link, { kind: link.kind, target: raw, alias, title })
  }
  view.dispatch({ selection: EditorSelection.cursor(link.from + 1) })
  return true
}

/** Replace the `[label]` text of the markdown link at `at`; false when there is none. */
function setMarkdownLabel(view: EditorView, at: MdLinkRange, label: string): boolean {
  const node = enclosing(view.state, at.from, at.to, 'Link')
  const [open, close] = node ? node.getChildren('LinkMark') : []
  if (!open || !close) return false
  view.dispatch(
    view.state.update({
      changes: { from: open.to, to: close.from, insert: label },
      userEvent: 'input',
      scrollIntoView: true,
    }),
  )
  return true
}

/**
 * The `"title"` markup of the markdown link at `at`, as written; undefined
 * when it has none. Read from the tree's LinkTitle node, so a title that
 * repeats `](` or the URL is not mistaken for the destination.
 */
function mdMarkdownLinkTitle(state: EditorState, at: MdLinkRange): string | undefined {
  const title = enclosing(state, at.from, at.to, 'Link')?.getChild('LinkTitle')
  return title ? state.sliceDoc(title.from, title.to) : undefined
}

/**
 * Unlink at the cursor: the link becomes its display text. False when there
 * is none or the document is read-only.
 *
 * @experimental
 */
export function mdRemoveLinkAtCursor(view: EditorView): boolean {
  if (view.state.readOnly) return false
  const link = mdLinkAtCursor(view.state)
  if (!link) return false
  removeLinkAt(view, link)
  return true
}

/**
 * Label of the markdown link at `at`, read from the tree. The anchors carry a
 * markdown link's target but not its label, so the popover seeds its label
 * input from this. The label runs from the opening `[` to the Link's next
 * `]` LinkMark: brackets inside it that belong to a nested node (a linked
 * image), an escaped `\]` or a code span are not the Link's own marks, so
 * they stay in the label. `null` when no Link node covers `at`.
 *
 * @experimental
 */
export function mdMarkdownLinkLabel(
  state: EditorState,
  at: { from: number; to: number },
): string | null {
  const node = enclosing(state, at.from, at.to, 'Link')
  if (!node) return null
  const [open, close] = node.getChildren('LinkMark')
  return open && close ? state.sliceDoc(open.to, close.from) : null
}

/**
 * Escape the brackets of a markdown label when they do not pair up, so the
 * label cannot end the link early. A balanced label (a linked image, say)
 * is left as written.
 */
function escapeUnbalancedBrackets(label: string): string {
  let depth = 0
  for (let i = 0; i < label.length; i++) {
    const ch = label[i]
    if (ch === '\\') i++
    else if (ch === '[') depth++
    else if (ch === ']' && --depth < 0) break
  }
  // An unpaired trailing backslash would escape the closing `]`.
  const closeSafe = (s: string) => (/\\*$/.exec(s)![0].length % 2 ? `${s}\\` : s)
  if (depth === 0) return closeSafe(label)
  return closeSafe(label.replace(/\\.|[[\]]/g, (m) => (m.length === 2 ? m : `\\${m}`)))
}
