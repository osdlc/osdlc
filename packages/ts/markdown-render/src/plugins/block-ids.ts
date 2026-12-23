/**
 * Trailing `^block-id` markers.
 *
 * Obsidian only registers a block reference when the `^anchor` is
 * line-terminal; mid-line anchors are ordinary text. Two placements are
 * supported, matching Obsidian:
 *
 *   Some paragraph. ^abc123          (marker ends the block's last line, or
 *   Some paragraph.                   is that line on its own)
 *   ^abc123
 *
 *   > a quote
 *
 *   ^abc123                          (marker on its own, after the block)
 *
 * The marker text is removed and the owning element gains `id` and
 * `data-block-id`. A marker with nothing to own stays ordinary text instead:
 * first inside its container, the whole content of one (or of a heading), or
 * after a block that renders no element to carry the id (raw HTML, a
 * definition, a footnote definition).
 *
 * An id names one element: the first marker for it in the document owns it, and
 * a repeat stays text. An element holds one id: a paragraph ending in several
 * marker lines (`para\n^abc\n^def`) is anchored by the last, and a standalone
 * marker after a block that already has an id (`para ^abc`, blank line, `^def`)
 * stays text. `sliceByBlockId` follows the same rules over the source's lines,
 * as far as a line scan can: see `slice.ts`.
 */

import { visit } from 'unist-util-visit'
import { isBlockType, setHProps, type MdNode, type MdParent } from './util.ts'

/**
 * Line-terminal `^anchor` at the end of one line. The inline pass applies it to
 * the last line of a block's last text run, which can span several lines.
 */
export const BLOCK_ID_RE = /(?:^|[ \t])\^([A-Za-z0-9][A-Za-z0-9-]*)[ \t]*$/
/** A paragraph that is nothing but `^anchor`. */
export const STANDALONE_BLOCK_ID_RE = /^[ \t]*\^([A-Za-z0-9][A-Za-z0-9-]*)[ \t]*$/

/**
 * The text node a block's `^anchor` could sit in: the last child, following
 * nested BLOCK containers down (a blockquote's paragraph, a list item's) but
 * stopping at inline markup and at a nested `list`. A list's items own their
 * own markers, so `- a\n  - b ^id` marks item `b`, not item `a`.
 *
 * It also stops at a nested list, whose items own their own markers. The
 * inline pass visits outer blocks first, so following a list down let
 * `- a\n  - b ^id` hand item b's marker to item a. Other nested blocks (a quote
 * or heading inside an item) are followed, so the item keeps the marker, which
 * matches the lines `sliceByBlockId` takes for it.
 *
 * Stopping matters. `text **bold ^id**` and `[label ^id](url)` both end in a
 * phrasing container, so their `^id` is followed by `**` or `](url)` and is not
 * line-terminal — Obsidian reads that as ordinary text. Taking the deepest last
 * text node instead would delete the author's words and mint an id from them.
 */
function trailingTextNode(node: MdNode): MdNode | undefined {
  let current = node
  for (;;) {
    const children = current.children
    const last = children?.[children.length - 1]
    if (!last) return undefined
    if (last.type === 'text') return last
    if (!isBlockType(last.type) || last.type === 'list') return undefined
    current = last
  }
}

function attach(node: MdNode, id: string): void {
  setHProps(node, { id, dataBlockId: id })
}

/** A `^anchor` that ends a block's text: its text node, and what is left of the text without it. */
interface InlineMarker {
  text: MdNode
  id: string
  rest: string
}

/** The inline marker that ends `node`'s last line, whether or not its id is still free. */
function inlineMarker(node: MdNode): InlineMarker | undefined {
  if (!OWNS_BLOCK_ID.has(node.type)) return undefined
  // A block that is nothing but a standalone marker paragraph has no content
  // to own the reference, so the marker stays literal text rather than
  // emptying the block.
  if (markerOnlyId(node) !== undefined) return undefined
  const title = bodylessCalloutTitle(node)
  const last = trailingTextNode(title ?? node)
  if (!last || typeof last.value !== 'string') return undefined
  // A text run spans every line of its paragraph; the marker must end the
  // last one, which may hold nothing else (`text\n^abc`), as `slice.ts`
  // reads it.
  const lineStart = Math.max(last.value.lastIndexOf('\n'), last.value.lastIndexOf('\r')) + 1
  const match = BLOCK_ID_RE.exec(last.value.slice(lineStart))
  const id = match?.[1]
  if (!match || id === undefined) return undefined
  const rest = last.value.slice(0, lineStart + match.index).replace(/[ \t\r\n]+$/, '')
  // Marker lines with nothing else above them own nothing either.
  if (rest && rest.split(/\r\n?|\n/).every((line) => STANDALONE_BLOCK_ID_RE.test(line))) {
    return undefined
  }
  // A title or heading that is nothing but the marker would be emptied; keep it literal.
  const line = title ?? (node.type === 'heading' ? node : undefined)
  if (line && !rest && line.children?.length === 1) return undefined
  return { text: last, id, rest }
}

/** The `^anchor` of a paragraph whose sole child is that marker's text. */
function standaloneId(node: MdNode): string | undefined {
  if (node.type !== 'paragraph') return undefined
  const children = node.children ?? []
  const only = children[0]
  if (children.length !== 1 || !only || only.type !== 'text') return undefined
  return STANDALONE_BLOCK_ID_RE.exec(String(only.value ?? ''))?.[1]
}

/**
 * Blocks whose `hProperties` never reach an element: raw HTML becomes a `raw`
 * node, a definition renders nothing, and footnote definitions are rebuilt in
 * the footer. A standalone marker after one has nothing to own.
 */
const CANNOT_CARRY_ID = new Set(['html', 'definition', 'footnoteDefinition'])

/** Block containers a standalone marker paragraph can be the sole content of. */
const WRAPS_ONE_BLOCK = new Set(['blockquote', 'listItem', 'callout', 'calloutContent'])

/**
 * The `^anchor` of a block whose entire content is a standalone marker
 * paragraph — the paragraph itself, or a container holding nothing else
 * (`> ^abc`, `- ^abc`, a callout whose body is only the marker).
 *
 * A callout's title is chrome the marker cannot attach to (it is not a block,
 * and an untitled callout's is generated), so only the content div counts.
 */
function markerOnlyId(node: MdNode): string | undefined {
  const standalone = standaloneId(node)
  if (standalone !== undefined) return standalone
  if (!WRAPS_ONE_BLOCK.has(node.type)) return undefined
  const children =
    node.type === 'callout'
      ? (node.children ?? []).filter((child) => child.type !== 'calloutTitle')
      : (node.children ?? [])
  const only = children[0]
  if (children.length !== 1 || !only) return undefined
  return markerOnlyId(only)
}

/**
 * The title of a callout with no body, whose title line is therefore the
 * callout's last line: `> [!note] Title ^abc` anchors the callout the same way
 * `> quote ^abc` anchors a blockquote.
 */
function bodylessCalloutTitle(node: MdNode): MdNode | undefined {
  if (node.type !== 'callout') return undefined
  const children = node.children ?? []
  const content = children.find((child) => child.type === 'calloutContent')
  if (content?.children?.length) return undefined
  return children.find((child) => child.type === 'calloutTitle')
}

/**
 * Is the last block in `node`, at any depth, a marker paragraph? It names the
 * block above it or stays text, so it is not `node`'s own marker.
 */
function endsInMarkerParagraph(node: MdNode): boolean {
  for (let at: MdNode | undefined = node; at; at = at.children?.at(-1)) {
    if (standaloneId(at) !== undefined) return true
  }
  return false
}

/**
 * Every item of a tight list. `remark-rehype` unwraps a tight item's
 * paragraphs into the `<li>`, so an id set on one of them never renders.
 */
function tightItems(tree: MdNode): Set<MdNode> {
  const items = new Set<MdNode>()
  visit(tree as never, 'list', (list: MdNode) => {
    const children = list.children ?? []
    if (list.spread || children.some((item) => item.spread)) return
    for (const item of children) items.add(item)
  })
  return items
}

/** Remark plugin: lift `^block-id` markers onto their block. */
export function remarkBlockIds() {
  return (tree: MdNode) => {
    // An id names one element. The first marker for an id, in document order,
    // owns it; a repeat stays literal text rather than minting a second element
    // with that id. Each id maps to the node its marker was read from: the text
    // node of an inline marker, the paragraph of a standalone one.
    const owners = new Map<string, MdNode>()
    const tight = tightItems(tree)

    /** The marker that ends each tight item, once asked for. */
    const itemMarkers = new Map<MdNode, InlineMarker | undefined>()
    const itemMarker = (item: MdNode): InlineMarker | undefined => {
      if (!tight.has(item)) return undefined
      if (!itemMarkers.has(item)) {
        itemMarkers.set(item, endsInMarkerParagraph(item) ? undefined : inlineMarker(item))
      }
      return itemMarkers.get(item)
    }

    /** Does `block` keep an id of its own once the standalone marker after it is gone? */
    const hasOwnId = (block: MdNode, isLast: boolean, parent: MdNode): boolean => {
      if (block.data?.hProperties?.id !== undefined || standaloneId(block) !== undefined)
        return true
      const marker = inlineMarker(block)
      if (!marker || owners.get(marker.id) !== marker.text) return false
      // Removing the last block of a quote, item or callout leaves `block` at
      // its end, and a container takes its last line's marker before the block
      // inside does: `> a ^x`, `>`, `> ^y` gives the quote `x` and `a` `y`.
      return !(isLast && ENDS_WITH_ITS_LAST_BLOCK.has(parent.type))
    }

    // In document order: claim each inline marker, and attach each standalone
    // `^id` paragraph to the block before it.
    visit(
      tree as never,
      (node: MdNode, index: number | undefined, parent: MdParent | undefined) => {
        const id = standaloneId(node)
        if (id === undefined) {
          // A container's marker is the one that ends its last block, so only the
          // blocks that hold text themselves are asked.
          if (node.type !== 'paragraph' && node.type !== 'heading' && !bodylessCalloutTitle(node)) {
            return
          }
          const marker = inlineMarker(node)
          if (!marker || owners.has(marker.id)) return
          // Unwrapped into its tight item, a paragraph gives its marker to the
          // item, unless the item's last line has one that is not a repeat.
          const own = node.type === 'paragraph' && parent ? itemMarker(parent) : undefined
          if (own && own.text !== marker.text && !owners.has(own.id)) return
          owners.set(marker.id, marker.text)
          return
        }
        if (index === undefined || !parent) return
        const previous = parent.children[index - 1]
        // With no block above it, or one that cannot carry an id or has one, the
        // marker owns nothing, so it stays literal text.
        if (!previous || CANNOT_CARRY_ID.has(previous.type) || owners.has(id)) return
        if (hasOwnId(previous, index === parent.children.length - 1, parent)) return
        owners.set(id, node)
        attach(previous, id)
        parent.children.splice(index, 1)
        return index
      },
    )

    // Inline trailing markers: `text… ^id` at the end of a block.
    visit(tree as never, (node: MdNode, _index: number | undefined, parent: MdNode | undefined) => {
      const marker = inlineMarker(node)
      if (!marker || owners.get(marker.id) !== marker.text) return
      // A tight item's paragraph is unwrapped into the `<li>`, so the item owns
      // the marker. Only a paragraph above another block in the item reaches
      // here: an item ending in its paragraph took the marker when visited.
      const owner = node.type === 'paragraph' && parent && tight.has(parent) ? parent : node
      if (owner.data?.hProperties?.id !== undefined) return
      // The line above may end in the same marker, which is a repeat now.
      owners.delete(marker.id)
      marker.text.value = marker.rest
      attach(owner, marker.id)
    })
  }
}

/** Containers that take the marker ending their last block, ahead of that block. */
const ENDS_WITH_ITS_LAST_BLOCK = new Set(['blockquote', 'listItem', 'calloutContent'])

/** Block types that can own a block reference. */
const OWNS_BLOCK_ID = new Set([
  'paragraph',
  'heading',
  'listItem',
  'blockquote',
  'callout',
  'table',
])
