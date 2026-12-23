/**
 * Set or remove top-level frontmatter keys and rewrite only their lines.
 *
 * A YAML library that parses and prints the block again changes lines no one edited: it re-indents
 * lists, re-quotes strings and folds long lines, so the note's diff shows every line. Here the
 * block is parsed to find where each key's lines start and end. A changed key's lines are
 * replaced by the key printed on its own, in the block's list style and line ending; a removed
 * key's lines are cut; a new key is added at the end. Everything else is kept byte for byte. The
 * edited block is parsed once more, and an edit that would change another key's value is refused.
 */

import { compose, newShape, split } from '@osdlc/frontmatter-lossless'
import {
  Document,
  isAlias,
  isCollection,
  isMap,
  isPair,
  isScalar,
  parseDocument,
  visit,
} from 'yaml'

/**
 * Why an edit was refused. `Unparseable` is YAML that does not parse, including a duplicate key.
 * `NotMapping` is a block whose top level is not a mapping of keys. `InvalidResult` is an edit that
 * would leave YAML that does not parse, or would change the value of another key: for example, the
 * removed key has an anchor that another key uses, or one key of a flow mapping (`{a: 1, b: 2}`)
 * is changed.
 * A minor release may add a code, so a `switch` over it needs a `default` branch.
 *
 * @experimental
 */
export type FrontmatterEditErrorCode = 'Unparseable' | 'NotMapping' | 'InvalidResult'

/**
 * The refusal of an edit: the frontmatter cannot be edited as it is, or not in the way asked.
 * `code` says why, and `name` mirrors it.
 *
 * @experimental
 */
export class FrontmatterEditError extends Error {
  /** The refusal, mirrored onto `name`. */
  readonly code: FrontmatterEditErrorCode

  constructor(code: FrontmatterEditErrorCode, message: string) {
    super(message)
    this.name = code
    this.code = code
  }
}

/**
 * Keys to set, by name. `null` removes the key; `undefined` leaves it alone.
 *
 * @experimental
 */
export type FrontmatterChanges = Record<string, unknown>

/**
 * Apply `changes` to the YAML text of a frontmatter block: the text between the fences, without
 * the line break before the closing fence. A key added at the end has no line break after it
 * either, and takes the place of an empty last line that is not part of a value. In a CRLF note the
 * text ends in a bare `\r`, and so does the result. The comment lines above a removed key stay.
 *
 * Throws {@link FrontmatterEditError} when the text does not parse or is not a mapping, and when
 * the edited text would not parse or would give another key a different value.
 *
 * @experimental
 */
export function editYaml(text: string, changes: FrontmatterChanges): string {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : ''
  // The line break before the closing fence ends the last line. Read and edit the text with it. In
  // a CRLF note the text ends in a bare `\r`, the first half of that line break.
  const full = `${text.slice(bom.length)}\n`
  const eol = full.includes('\r\n') ? '\r\n' : '\n'
  const doc = parseDocument(full)
  if (doc.errors.length)
    throw new FrontmatterEditError(
      'Unparseable',
      `frontmatter does not parse: ${doc.errors[0]!.message}`,
    )
  if (doc.contents != null && !isMap(doc.contents))
    throw new FrontmatterEditError('NotMapping', 'frontmatter is not a mapping of keys')
  const pairs = (doc.contents?.items ?? []) as Item[]

  const lineStart = (at: number) => full.lastIndexOf('\n', at - 1) + 1
  const lineEnd = (at: number) => full.indexOf('\n', at) + 1

  // The keys of the block can all be indented.
  const first = pairs[0]?.key?.range?.[0]
  const indent = first === undefined ? '' : /^ */.exec(full.slice(lineStart(first)))![0]

  // Where the lines of a value that ends at `end` stop. When the last item in a value is empty, its
  // range takes in the comments below, also the ones that are not indented under the key. Those are
  // not part of the value, nor are the blank lines above them.
  const valueEnd = (from: number, end: number) => {
    let stop = end
    for (let at = end; at > from; at = lineStart(at - 1)) {
      const line = /^([ \t]*)(#|\r?\n)/.exec(full.slice(lineStart(at - 1), at))
      if (!line) break
      const kept = line[2] === '#' ? line[1]!.length <= indent.length : at === stop && stop < end
      if (kept) stop = lineStart(at - 1)
    }
    return stop
  }

  // Each key's span: from the start of its line to the end of the line its value ends on.
  const spans = new Map<string, [number, number]>()
  for (const [i, { key, value }] of pairs.entries()) {
    if (!isScalar(key) || !key.range || typeof key.value !== 'string') continue
    const from = lineStart(key.range[0])
    const end = value?.range ? value.range[1] : key.range[1]
    // A value's range can end on the newline after it; step back so the span stays on its line.
    let to = lineEnd(Math.max(key.range[0], end - 1))
    // The range of an empty nested value can reach into the line of the next key.
    const next = lineStart(pairs[i + 1]?.key?.range?.[0] ?? full.length)
    if (next > from) to = Math.min(to, next)
    // In a flow mapping a line that starts with `#` can be part of a quoted text.
    spans.set(key.value, [from, doc.contents!.flow ? to : valueEnd(from, to)])
  }

  const entries = Object.entries(changes).filter(
    ([key, value]) => value !== undefined && (value !== null || spans.has(key)),
  )
  if (!entries.length) return text
  const wanted = new Map(entries)

  // A list written flush with its key (`- a` under `tags:`) stays flush.
  const indentSeq = !new RegExp(`(?:^|\\n)${indent}-\\s`).test(full)
  const singleQuote = quotesSingle(doc)

  const attempt = (blockQuote: boolean, fillBlank: boolean): string | null => {
    const printed = new Map<string, Item>()
    const print = (key: string, value: unknown) => {
      const lines = quoteBlank(new Document({ [key]: value }))
        .toString({
          indentSeq,
          lineWidth: 0,
          singleQuote,
          blockQuote,
          // Over several lines, `yaml` writes a line of one space as a backslash.
          doubleQuotedMinMultiLineLength: Infinity,
        })
        .replace(/\n$/, '')
      printed.set(
        key,
        (parseDocument(`${lines}\n`).contents as unknown as { items: Item[] }).items[0]!,
      )
      return lines
        .split('\n')
        .map((line) => (line === '' ? '' : indent + line))
        .join(eol)
    }

    // The keys that have lines, in the order of the block. Two keys can share a line, as in
    // `{a: 1, b: 2}`: cut it once.
    let out = ''
    let at = 0
    for (const [key, [from, to]] of spans) {
      if (!wanted.has(key)) continue
      const value = wanted.get(key)
      if (from > at) out += full.slice(at, from)
      // The last line of the key keeps its line break.
      if (value !== null) out += print(key, value) + (full[to - 2] === '\r' ? '\r\n' : '\n')
      at = to
    }
    // Whether the text ends in the blank line it had, and not in one above a removed last key.
    const blankEnd = /\n\r?\n$/.test(full) && at < full.length
    out += full.slice(at)
    const added = entries
      .filter(([key]) => !spans.has(key))
      .map(([key, value]) => print(key, value))

    // Take the last line break off again, all but the `\r` of a CRLF one.
    if (out === '') out = eol
    const cr = out.endsWith('\r\n') ? '\r' : ''
    out = out.slice(0, -1 - cr.length)
    if (added.length)
      out += (out === '' || (fillBlank && blankEnd) ? '' : `${cr}\n`) + added.join(eol)
    out += cr

    const removed = new Set(entries.filter(([, value]) => value === null).map(([key]) => key))
    return readsAs(`${out}\n`, pairs, printed, removed) ? out : null
  }

  // A new key takes the place of an empty last line, unless that line is part of a `|+` value. A
  // block scalar takes in an indented comment or a blank line that follows it. Where that changes
  // a value, print the new strings in quotes instead.
  const out =
    attempt(true, true) ?? attempt(true, false) ?? attempt(false, true) ?? attempt(false, false)
  if (out === null)
    throw new FrontmatterEditError(
      'InvalidResult',
      `cannot edit ${entries.map(([key]) => JSON.stringify(key)).join(', ')}: ` +
        'the result would not parse, or would change another key',
    )
  return bom + out
}

/**
 * Apply `changes` to a whole note. A note with no frontmatter gets a block when a key is set.
 * Throws {@link FrontmatterEditError} in the cases that {@link editYaml} does.
 *
 * @experimental
 */
export function editFrontmatter(note: string, changes: FrontmatterChanges): string {
  const { yaml, body, shape } = split(note)
  // Text with no line of its own yet takes the line ending of the fence, or of the note.
  const crlf = yaml === null ? note.includes('\r\n') : shape.openEol === '\r\n'
  const before = yaml || (crlf ? '\r' : '')
  const after = editYaml(before, changes)
  if (after === before) return note
  // A byte-order mark stays at the start of the file, before the new block.
  if (yaml === null)
    return compose(after, body, newShape({ eol: crlf ? '\r\n' : '\n', bom: shape.bom }))
  // A block emptied of every key closes on the next line, with no blank line inside it.
  if (after === '' || after === '\r') return compose('', body, { ...shape, closeSep: false })
  return compose(after, body, shape)
}

/** A key and its value as `parseDocument` gives them. */
interface Item {
  readonly key: { readonly range?: readonly [number, number, number] | null } | null
  readonly value: { readonly range?: readonly [number, number, number] | null } | null
}

/**
 * Quote each text that is only line breaks and spaces or tabs, with at least one of both. `yaml`
 * prints some of them as a block with a space lost.
 */
function quoteBlank(doc: Document): Document {
  visit(doc, {
    Scalar(_, node) {
      if (typeof node.value === 'string' && /^(?=.*\n)\n*[ \t][ \t\n]*$/.test(node.value))
        node.type = 'QUOTE_DOUBLE'
    },
  })
  return doc
}

/** Whether the block quotes with `'` and never with `"`. A new quoted value then gets `'` too. */
function quotesSingle(doc: Parameters<typeof visit>[0]): boolean {
  let single = false
  let double = false
  visit(doc, {
    Scalar(_, node) {
      single ||= node.type === 'QUOTE_SINGLE'
      double ||= node.type === 'QUOTE_DOUBLE'
    },
  })
  return single && !double
}

/**
 * Whether `text` parses to the keys of `pairs` without the `removed` ones, each with its value or
 * the one in `printed`, and then the other keys of `printed`.
 */
function readsAs(
  text: string,
  pairs: readonly Item[],
  printed: ReadonlyMap<string, Item>,
  removed: ReadonlySet<string>,
): boolean {
  const doc = parseDocument(text)
  if (doc.errors.length) return false
  // With every key removed, a tag or an anchor of the block can be left, on no value.
  const root = doc.contents
  if (root != null && !isMap(root) && !(isScalar(root) && !root.source)) return false

  const want = new Outline()
  const rest = new Map(printed)
  for (const pair of pairs) {
    const key = isScalar(pair.key) && typeof pair.key.value === 'string' ? pair.key.value : null
    const change = key === null ? undefined : printed.get(key)
    if (key === null || (!change && !removed.has(key))) {
      want.add(pair)
      continue
    }
    want.drop(pair)
    if (change) want.addOwn(change)
    rest.delete(key)
  }
  for (const pair of rest.values()) want.addOwn(pair)

  const got = new Outline()
  for (const pair of (isMap(root) ? root.items : []) as Item[]) got.add(pair)
  return want.nodes.length === got.nodes.length && want.nodes.every((n, i) => n === got.nodes[i])
}

/** The nodes of some pairs in order, each as text. An alias names the node it stands for. */
class Outline {
  readonly nodes: string[] = []
  private readonly anchors = new Map<string, number | 'dropped'>()

  add(node: unknown): void {
    if (isPair(node)) {
      this.add(node.key)
      this.add(node.value)
    } else if (isAlias(node)) {
      this.nodes.push(JSON.stringify(['alias', this.anchors.get(node.source) ?? null]))
    } else if (isScalar(node) || isCollection(node)) {
      if (node.anchor) this.anchors.set(node.anchor, this.nodes.length)
      const content = isScalar(node) ? [node.type, node.source] : [isMap(node), node.items.length]
      this.nodes.push(JSON.stringify([node.tag, node.anchor, ...content]))
      if (isCollection(node)) for (const item of node.items) this.add(item)
    } else {
      this.nodes.push('none')
    }
  }

  /** Add a pair from another document: an anchor in it is not one that this document's keys use. */
  addOwn(pair: Item): void {
    const anchors = new Map(this.anchors)
    this.add(pair)
    this.anchors.clear()
    for (const [anchor, at] of anchors) this.anchors.set(anchor, at)
  }

  /** Leave a pair out. An alias to an anchor in it matches nothing in the edited text. */
  drop(pair: Item): void {
    const dropped = new Outline()
    dropped.add(pair)
    for (const anchor of dropped.anchors.keys()) this.anchors.set(anchor, 'dropped')
  }
}
