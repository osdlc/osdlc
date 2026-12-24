import { markdownToAdf } from 'marklassian'

/** An ADF node. `marklassian` does not export its types, so this is the loose shape it returns. */
export interface AdfNode {
  type: string
  attrs?: Record<string, unknown>
  content?: AdfNode[]
  marks?: AdfMark[]
  text?: string
}

type AdfMark = { type: string; attrs?: Record<string, unknown> }

export interface AdfDoc {
  version: 1
  type: 'doc'
  content: AdfNode[]
}

export interface AdfOptions {
  /**
   * Builds the `localId` of each `taskList` and `taskItem` from a 1-based counter, in document
   * order. The default is a UUID-shaped id built from the counter, so output is repeatable.
   */
  localId?: (n: number) => string
}

const set = (...types: string[]): ReadonlySet<string> => new Set(types)

const INLINE = set('text', 'hardBreak', 'mention', 'emoji', 'inlineCard', 'date', 'status')
const CELL = set(
  'paragraph',
  'blockquote',
  'orderedList',
  'bulletList',
  'rule',
  'heading',
  'codeBlock',
  'mediaSingle',
  'taskList',
)

/**
 * The children each container may hold, from `@atlaskit/adf-schema`'s `full.json`, limited to the
 * node types `marklassian` emits. A container not listed here, `doc` included, is left as is.
 */
const ALLOWED: Record<string, ReadonlySet<string>> = {
  listItem: set('paragraph', 'bulletList', 'orderedList', 'taskList', 'mediaSingle', 'codeBlock'),
  blockquote: set('paragraph', 'bulletList', 'orderedList', 'codeBlock', 'mediaSingle'),
  taskItem: INLINE,
  bulletList: set('listItem'),
  orderedList: set('listItem'),
  taskList: set('taskItem', 'taskList'),
  table: set('tableRow'),
  tableRow: set('tableCell', 'tableHeader'),
  tableCell: CELL,
  tableHeader: CELL,
}

/** Containers ADF requires to hold at least one block; an empty one gets an empty paragraph. */
const NON_EMPTY = set('listItem', 'blockquote', 'tableCell', 'tableHeader')

/** Items kept, emptied, when every child moves out, so the bullet or the checkbox state stays. */
const ITEMS = set('listItem', 'taskItem')

/**
 * Stands in for the `>` of an `<adf>` or `</adf>` tag while `marklassian` parses, so its raw-ADF
 * passthrough never fires and the tag reads as text. A private-use code point, removed afterwards.
 */
const ADF_TAG_GUARD = '\uE000'

const defaultLocalId = (n: number): string =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const hasMark = (n: AdfNode, type: string): boolean =>
  n.marks?.some((m) => m.type === type) ?? false

/** A heading where ADF allows only paragraphs reads as a bold paragraph in the same place. */
function headingAsParagraph(heading: AdfNode): AdfNode {
  const bold = (n: AdfNode): AdfNode =>
    n.type !== 'text' || hasMark(n, 'strong') || hasMark(n, 'code')
      ? n
      : { ...n, marks: [...(n.marks ?? []), { type: 'strong' }] }
  return { type: 'paragraph', content: (heading.content ?? []).map(bold) }
}

/** The text with whitespace and markdown emphasis, code and escape characters taken out. */
const visible = (text: string): string => text.replace(/[\s*_~`\\]/g, '')

/**
 * Escapes each `<` outside code spans and backslash escapes, so a reparse reads `Vec<T>` or
 * `<kbd>` as text rather than as inline HTML, which `marklassian` drops. HTML comments are
 * removed, as they are outside a link.
 */
const escapeTags = (text: string): string =>
  text.replace(/\\[\s\S]|(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|<!--[\s\S]*?-->|</g, (m) =>
    m === '<' ? '\\<' : m.startsWith('<!--') ? '' : m,
  )

/** Joins neighbouring text nodes that carry the same marks; an escaped `<` splits the text. */
function mergeText(nodes: AdfNode[]): AdfNode[] {
  const out: AdfNode[] = []
  for (const n of nodes) {
    const last = out.at(-1)
    if (
      last?.type === 'text' &&
      n.type === 'text' &&
      JSON.stringify(last.marks) === JSON.stringify(n.marks)
    )
      out[out.length - 1] = { ...last, text: (last.text ?? '') + (n.text ?? '') }
    else out.push(n)
  }
  return out
}

/**
 * `marklassian` gives a link that holds more than one inline token its raw source as text, so
 * `[**a** b](u)` shows the asterisks. This parses that text again and keeps the link on each part.
 * A tag in the text stays as written. If the parse still loses text, the link is kept as it came.
 */
function relink(node: AdfNode): AdfNode[] {
  if (node.type !== 'text' || !hasMark(node, 'link') || hasMark(node, 'code')) return [node]
  const source = escapeTags(node.text ?? '')
  const [para, ...rest] = markdownToAdf(source).content
  if (rest.length > 0 || para?.type !== 'paragraph') return [node]
  const parts = mergeText(para.content ?? [])
  if (parts.some((p) => p.type !== 'text')) return [node]
  if (parts.length === 1 && parts[0]!.marks === undefined && parts[0]!.text === node.text)
    return [node]
  if (visible(parts.map((p) => p.text ?? '').join('')) !== visible(source)) return [node]
  return parts.map((p) => {
    const marks = [...(node.marks ?? []), ...(p.marks ?? [])]
    const unique = marks.filter((m, i) => marks.findIndex((o) => o.type === m.type) === i)
    // ADF lets code share a text node only with a link.
    const kept = hasMark(p, 'code')
      ? unique.filter((m) => m.type === 'code' || m.type === 'link')
      : unique
    return { ...p, marks: kept }
  })
}

/**
 * Makes `node` and everything under it schema-valid. A child its container may not hold is moved
 * out of the container, which is split around it so reading order is kept (a first child lands
 * before the rest), and the move repeats up the tree until the child reaches a container that
 * allows it. Returns the node's
 * pieces and the moved children, in order. Nothing is dropped: a list or task item whose children
 * all move out stays, emptied, ahead of them.
 */
function normalise(node: AdfNode): AdfNode[] {
  if (node.content === undefined) return [node]
  const allowed = ALLOWED[node.type]
  const children = node.content
    .flatMap(relink)
    .map((c) =>
      c.type === 'heading' &&
      allowed !== undefined &&
      !allowed.has('heading') &&
      allowed.has('paragraph')
        ? headingAsParagraph(c)
        : c,
    )
  if (allowed === undefined) return [{ ...node, content: children.flatMap(normalise) }]

  const out: AdfNode[] = []
  let chunk: AdfNode[] = []
  let first = 0
  let kept = false
  const flush = (): void => {
    if (chunk.length === 0) return
    const order = node.attrs?.order
    const attrs =
      node.type === 'orderedList' && typeof order === 'number'
        ? { ...node.attrs, order: order + first }
        : node.attrs
    out.push({ ...node, ...(attrs === undefined ? {} : { attrs }), content: chunk })
    chunk = []
  }
  children.forEach((child, i) => {
    for (const piece of normalise(child)) {
      if (!allowed.has(piece.type)) {
        flush()
        out.push(piece)
        continue
      }
      // An ordered list split around a moved block numbers on from the item it resumes.
      if (chunk.length === 0) first = i
      chunk.push(piece)
      kept = true
    }
  })
  flush()
  if (kept || (out.length > 0 && !ITEMS.has(node.type))) return out
  const empty = NON_EMPTY.has(node.type) ? [{ type: 'paragraph', content: [] }] : []
  return [{ ...node, content: empty }, ...out]
}

/** Gives every `taskList` and `taskItem` an id, numbered in document order. */
function renumber(node: AdfNode, next: () => string): AdfNode {
  const attrs =
    node.type === 'taskList' || node.type === 'taskItem'
      ? { ...node.attrs, localId: next() }
      : node.attrs
  return {
    ...node,
    ...(attrs === undefined ? {} : { attrs }),
    ...(node.content === undefined ? {} : { content: node.content.map((c) => renumber(c, next)) }),
  }
}

/** Converts markdown (CommonMark + GFM) to an Atlassian Document Format `doc`. */
export function toAdf(markdown: string, opts: AdfOptions = {}): AdfDoc {
  const guarded = markdown.replace(/<\/?adf(?=>)/gi, (tag) => tag + ADF_TAG_GUARD)
  const doc = markdownToAdf(guarded) as AdfDoc
  const makeId = opts.localId ?? defaultLocalId
  let n = 0
  const next = (): string => makeId(++n)
  const content = doc.content.flatMap(normalise).map((c) => renumber(c, next))
  // Not anchored on `<`: an escaped `\<adf>` splits into the text nodes `<` and `adf\uE000>`.
  const text = JSON.stringify({ ...doc, content }).replace(/(?<=adf)\uE000(?=>)/gi, '')
  return JSON.parse(text) as AdfDoc
}
