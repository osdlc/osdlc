/**
 * Pure syntax-tree helpers shared by commands, decorations, completions, and
 * click handlers. Everything here reads `syntaxTree(state)` — the
 * document is never regex-parsed for structure.
 */

import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { SyntaxNode, Tree } from '@lezer/common'
import type { LinkResolution } from '@osdlc/markdown-render'

/**
 * The nearest node named `name` (or any name in the set) enclosing
 * `[from, to]`, or null. A cursor (empty range) is resolved on both sides, so
 * it finds the node whether it sits at the start or the end of the formatted
 * span.
 */
export function enclosing(
  state: EditorState,
  from: number,
  to: number,
  name: string | ReadonlySet<string>,
): SyntaxNode | null {
  const matches = typeof name === 'string' ? (n: string) => n === name : (n: string) => name.has(n)
  const tree = syntaxTree(state)
  for (const side of from === to ? ([1, -1] as const) : ([1] as const)) {
    let node: SyntaxNode | null = tree.resolveInner(from, side)
    for (; node; node = node.parent) {
      if (matches(node.name) && node.from <= from && node.to >= to) return node
    }
  }
  return null
}

/**
 * True when the parse worker replaced the tree over this transaction or view
 * update. Redraw guards that read `syntaxTree(state)` have to include it, or
 * they keep rendering the stale prefix tree until the next edit.
 */
export function treeAdvanced(change: { state: EditorState; startState: EditorState }): boolean {
  return syntaxTree(change.state) !== syntaxTree(change.startState)
}

const CODE_NODES = new Set(['FencedCode', 'CodeBlock', 'CodeText', 'InlineCode', 'CodeInfo'])

/**
 * True when `pos` sits inside a code fence, code block, or inline code.
 *
 * @experimental
 */
export function inCode(state: EditorState, pos: number): boolean {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1)
  for (; node; node = node.parent) {
    if (CODE_NODES.has(node.name)) return true
  }
  return false
}

/**
 * `state.sliceDoc(from, to)` with each later line's container prefix removed,
 * for handing a block nested in a blockquote, callout or list item to a
 * renderer. A line carrying blockquote marks loses everything through its last
 * `QuoteMark` and one space after it; any other line loses up to `indent`
 * columns of leading whitespace (a list item's content indent). The first
 * line starts at `from`, past its prefix already.
 */
export function sliceWithoutContainers(
  state: EditorState,
  from: number,
  to: number,
  indent: number,
): string {
  const first = state.doc.lineAt(from)
  const last = state.doc.lineAt(to)
  if (first.number === last.number) return state.sliceDoc(from, to)
  const tree = syntaxTree(state)
  const parts = [state.sliceDoc(from, first.to)]
  for (let n = first.number + 1; n <= last.number; n++) {
    const line = state.doc.line(n)
    let start = line.from
    tree.iterate({
      from: line.from,
      to: line.to,
      enter: (node) => {
        if (node.name === 'QuoteMark' && node.from >= line.from && node.to <= line.to) {
          start = Math.max(start, node.to)
        }
      },
    })
    if (start > line.from) {
      if (state.sliceDoc(start, start + 1) === ' ') start++
    } else {
      const ws = line.text.length - line.text.trimStart().length
      start = line.from + Math.min(indent, ws)
    }
    const end = n === last.number ? to : line.to
    parts.push(state.sliceDoc(Math.min(start, end), end))
  }
  return parts.join(state.lineBreak)
}

/**
 * True when nothing but blockquote and list marks (and whitespace) sits in
 * `[from, to)` — the line prefix of a block nested in a container.
 */
export function onlyContainerMarks(state: EditorState, from: number, to: number): boolean {
  let text = ''
  let pos = from
  syntaxTree(state).iterate({
    from,
    to,
    enter: (node) => {
      if ((node.name === 'QuoteMark' || node.name === 'ListMark') && node.from >= pos) {
        text += state.sliceDoc(pos, Math.min(node.from, to))
        pos = Math.min(node.to, to)
      }
    },
  })
  text += state.sliceDoc(pos, to)
  return text.trim() === ''
}

/** Block nodes a link reference definition can sit inside. */
const DEFINITION_CONTAINERS = new Set([
  'Document',
  'Blockquote',
  'BulletList',
  'OrderedList',
  'ListItem',
])

const definitionCache = new WeakMap<Tree, ReadonlySet<string>>()

/** CommonMark label matching: case-insensitive, whitespace runs collapsed. */
function normalizeLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase()
}

/** Normalized labels of every `[label]: url` definition, cached per tree. */
function definitionLabels(state: EditorState): ReadonlySet<string> {
  const tree = syntaxTree(state)
  const cached = definitionCache.get(tree)
  if (cached) return cached
  const labels = new Set<string>()
  tree.iterate({
    enter: (node) => {
      if (node.name === 'LinkReference') {
        const label = node.node.getChild('LinkLabel')
        if (label) labels.add(normalizeLabel(state.sliceDoc(label.from + 1, label.to - 1)))
        return false
      }
      return DEFINITION_CONTAINERS.has(node.name) ? undefined : false
    },
  })
  definitionCache.set(tree, labels)
  return labels
}

/**
 * True for a reference `Link` — shortcut `[text]`, collapsed `[text][]` or
 * full `[text][label]` — with no matching `[label]: url` definition. Lezer
 * emits a `Link` for every such span; CommonMark makes it a link only when
 * the definition exists, so without one it is literal text (`arr[0]`,
 * `[TODO]`). False while the tree stops short of the document end, since
 * the definition may be in the unparsed rest.
 */
export function isUnresolvedReference(state: EditorState, node: SyntaxNode): boolean {
  if (node.name !== 'Link' || node.getChild('URL')) return false
  const [open, close, extra] = node.getChildren('LinkMark')
  if (!open || !close || extra) return false
  const labelNode = node.getChild('LinkLabel')
  const label = labelNode ? state.sliceDoc(labelNode.from + 1, labelNode.to - 1) : ''
  // An empty label (`[text][]`, or none at all) names the link text.
  const name = label.trim() === '' ? state.sliceDoc(open.to, close.from) : label
  if (definitionLabels(state).has(normalizeLabel(name))) return false
  // Until the parse reaches the end, the definition may sit past it: keep
  // the link. The tree change once the parse completes rebuilds decorations.
  return syntaxTree(state).length >= state.doc.length
}

/**
 * The outermost block-level node (direct child of `Document`) containing `pos`, or null.
 * A block's start and end both count as inside it, so a cursor after its last
 * character is in the block.
 *
 * @experimental
 */
export function blockAt(state: EditorState, pos: number): SyntaxNode | null {
  const tree = syntaxTree(state)
  for (const side of [1, -1] as const) {
    let node: SyntaxNode | null = tree.resolveInner(pos, side)
    while (node?.parent && node.parent.name !== 'Document') node = node.parent
    if (node?.parent) return node
  }
  return null
}

/**
 * Split `Note#Heading` / `Note#^block` into base and fragment.
 *
 * @experimental
 */
export function splitTarget(raw: string): { base: string; heading?: string; blockId?: string } {
  const hash = raw.indexOf('#')
  if (hash < 0) return { base: raw.trim() }
  const base = raw.slice(0, hash).trim()
  const fragment = raw.slice(hash + 1)
  return fragment.startsWith('^')
    ? { base, blockId: fragment.slice(1) }
    : { base, heading: fragment }
}

/**
 * Read a Wikilink/Embed node's target text, or null when malformed.
 *
 * @experimental
 */
export function wikilinkTarget(state: EditorState, node: SyntaxNode): string | null {
  const target = node.getChild('WikilinkTarget')
  return target ? state.sliceDoc(target.from, target.to) : null
}

/**
 * A link or image destination as written (a `URL` node's text) to the
 * destination it names. Lezer's `URL` node keeps the brackets of the
 * CommonMark `<...>` form (the way to write a path with spaces); they are
 * dropped here. Backslash escapes are undone in both forms, as the renderer
 * reads them: `a\(b.png` names `a(b.png`.
 */
export function linkDestination(raw: string): string {
  const bracketed = raw.length >= 2 && raw.startsWith('<') && raw.endsWith('>')
  return (bracketed ? raw.slice(1, -1) : raw).replace(/\\([!-/:-@[-`{-~])/g, '$1')
}

/** True for URLs usable as an image `src` without provider mapping. */
export function directUrl(url: string): boolean {
  return /^(https?:|data:|blob:)/.test(url)
}

const IMAGE_EXT = /\.(avif|bmp|gif|ico|jpe?g|png|svg|webp)$/i

/**
 * True when an embed target names an image file.
 *
 * @experimental
 */
export function isImageTarget(target: string): boolean {
  return IMAGE_EXT.test(splitTarget(target).base)
}

/**
 * Resolve a raw wikilink target through the provider, honoring the
 * `WikilinkResolver` contract: the resolver sees the target minus alias and
 * fragment; the fragment is re-attached to the resolution. A bare-fragment
 * link (`[[#Heading]]`) resolves to the current note.
 *
 * @experimental
 */
export function resolveTarget(
  options: {
    provider: { resolveLink: (t: string, from?: string) => LinkResolution }
    notePath?: string
  } | null,
  raw: string,
): LinkResolution {
  const { base, heading, blockId } = splitTarget(raw)
  if (!options) return { kind: 'missing', display: raw }
  if (!base) {
    return {
      kind: 'note',
      ...(options.notePath !== undefined ? { path: options.notePath } : {}),
      display: heading ?? (blockId ? `^${blockId}` : raw),
      ...(heading !== undefined ? { heading } : {}),
      ...(blockId !== undefined ? { blockId } : {}),
    }
  }
  const resolution = options.provider.resolveLink(base, options.notePath)
  if (!heading && !blockId) return resolution
  // The parsed fragment wins, falling back to whatever the resolver supplied.
  // Each key is spread in only when the merge produced a value, so a pair that
  // neither side has stays absent rather than becoming an explicit undefined.
  const mergedHeading = heading ?? resolution.heading
  const mergedBlockId = blockId ?? resolution.blockId
  return {
    ...resolution,
    ...(mergedHeading !== undefined ? { heading: mergedHeading } : {}),
    ...(mergedBlockId !== undefined ? { blockId: mergedBlockId } : {}),
  }
}
