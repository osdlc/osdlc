/**
 * The reader: one YAML document, read as the family's SPEC.md says, through
 * the npm `yaml` package, version 2.
 *
 * One tokenising pass gives both what the editor needs:
 *
 * - the document's value (`yaml`'s composer, then the checks `yaml` does not
 *   make: unique keys, scalar keys, distinct key text, aliases that resolve,
 *   and the alias expansion limit), and
 * - an event stream with source offsets ({@link Ev}), built from the concrete
 *   syntax tree, which the span code (`spans.ts`) walks to find the bytes of
 *   one value.
 *
 * The events mirror the ones the Rust crate reads from `saphyr-parser`,
 * offsets included, so the ported span code finds the same ranges: an empty
 * value sits on its `:`, after its `-`, or right after its properties; a
 * quoted scalar runs on over the blanks and comment after its closing quote; a
 * block scalar starts at its `|` or `>`; a block collection ends at the next
 * token.
 */
import { CST, Composer, Parser, isAlias, isMap, isScalar, isSeq } from 'yaml'
import type { Document, Node as AstNode, Scalar, YAMLMap } from 'yaml'

import { type YamlValue, copyValue, countNodes, keyText, nestsDeeperThan } from './value.ts'

/**
 * How many nodes aliases may expand to in one document. The value is a tree,
 * so an alias is a copy, and `&a [x, x]` / `&b [*a, *a]` / … grows
 * exponentially. YAML sets no limit; the family's SPEC.md sets this one.
 */
export const MAX_ALIAS_EXPANSION_NODES = 10_000

/**
 * How many collections deep a document's value may nest, a copy an alias stands
 * for included. Reading, comparing and rendering recurse once per level, and so
 * does `yaml`, so a short text such as `- - - …` would overflow the stack. The
 * Rust crate has the same limit.
 */
export const MAX_NESTING = 255

const nestsTooDeep = (): YamlLoadError =>
  new YamlLoadError('invalid_yaml', `collections nest more than ${MAX_NESTING} levels deep`)

/** Why a document cannot be read. */
export type LoadErrorKind =
  | 'invalid_yaml'
  | 'duplicate_key'
  | 'collection_key'
  | 'key_collision'
  | 'multiple_documents'
  | 'invalid_utf8'

/** A document {@link parseYaml} refuses, with the reason as `kind`. */
export class YamlLoadError extends Error {
  /** The refusal, in the family's spelling. */
  readonly kind: LoadErrorKind

  constructor(kind: LoadErrorKind, message: string) {
    super(message)
    this.name = 'YamlLoadError'
    this.kind = kind
  }
}

/** `yaml`'s options: the YAML 1.2 core schema, read strictly. */
const OPTIONS = {
  version: '1.2',
  // Explicit, so a `%YAML 1.1` directive does not switch to the 1.1 schema.
  schema: 'core',
  // `<<` is a plain key in YAML 1.2.
  merge: false,
  // Every integer exact; floats stay `number`.
  intAsBigInt: true,
  // Keys are checked here, after composition: `yaml`'s own check misses an
  // alias to a scalar key and tells `.nan` from `.NaN`.
  uniqueKeys: false,
  // Without this, `!!binary`, `!!set`, `!!omap`, `!!pairs` and `!!timestamp`
  // would read as values this model has no place for.
  resolveKnownTags: false,
  prettyErrors: false,
  strict: true,
} as const

/** One event of the stream the span code walks. */
export interface Ev {
  readonly kind: 'scalar' | 'alias' | 'seqStart' | 'seqEnd' | 'mapStart' | 'mapEnd'
  /** Offsets into the source, as UTF-16 indices. */
  readonly start: number
  readonly end: number
  /** A scalar's style. */
  readonly style: 'plain' | 'single' | 'double' | 'literal' | 'folded' | null
  /** A scalar's text: quotes removed, escapes and folds resolved. */
  readonly text: string
}

/** A document read: its value and its event stream. */
export interface ReadDocument {
  /** The value. An empty or comments-only document is `null`. */
  readonly value: YamlValue
  readonly events: readonly Ev[]
}

/** The documents in `src`, counted as the editor's multi-document check counts them. */
export function countDocuments(src: string): number {
  return tokenise(src).docs.length
}

/**
 * Reads the one document in `src`. A stream with more than one is refused as
 * `multiple_documents`. With `events` false the event stream is left empty.
 */
export function readDocument(src: string, events = true): ReadDocument {
  const { tokens, docs } = tokenise(src)
  if (docs.length > 1) {
    throw new YamlLoadError(
      'multiple_documents',
      `the stream holds ${docs.length} documents; one is read`,
    )
  }
  const doc = docs[0]
  if (doc === undefined) return { value: null, events: [] }
  const contents = doc.contents as AstNode | null
  const value = new Builder().build(contents)
  if (!events) return { value, events: [] }
  const cstDoc = tokens.find((t): t is CST.Document => t.type === 'document')
  return { value, events: cstDoc === undefined ? [] : new Emitter(src).document(cstDoc) }
}

function tokenise(src: string): { tokens: CST.Token[]; docs: Document.Parsed[] } {
  // YAML allows no NUL, and `yaml` reads one as text.
  if (src.includes('\0')) throw new YamlLoadError('invalid_yaml', 'a NUL character is not allowed')
  const tokens = Array.from(new Parser().parse(src))
  checkNesting(tokens)
  checkDirectives(tokens)
  const composer = new Composer(OPTIONS)
  const docs = Array.from(composer.compose(tokens)) as Document.Parsed[]
  // With no document, stream-level errors are on the composer.
  const errors = docs.length === 0 ? composer.streamInfo().errors : docs.flatMap((d) => d.errors)
  const first = errors[0]
  if (first !== undefined) throw new YamlLoadError('invalid_yaml', first.message)
  return { tokens, docs }
}

/** Refuses collections nested past {@link MAX_NESTING}, before `yaml` recurses into them. */
function checkNesting(tokens: readonly CST.Token[]): void {
  const todo: [CST.Token, number][] = []
  const visit = (t: CST.Token | null | undefined, depth: number): void => {
    if (t !== null && t !== undefined && ('items' in t || t.type === 'document'))
      todo.push([t, depth])
  }
  for (const t of tokens) visit(t, 0)
  for (let next = todo.pop(); next !== undefined; next = todo.pop()) {
    const [t, depth] = next
    if (t.type === 'document') visit(t.value, depth)
    if (!('items' in t)) continue
    if (depth === MAX_NESTING) throw nestsTooDeep()
    for (const item of t.items) {
      // A pair in a flow sequence is a mapping of its own.
      const pair = t.type === 'flow-collection' && t.start.source === '[' && isPair(item)
      if (pair && depth + 1 === MAX_NESTING) throw nestsTooDeep()
      visit(item.key, depth + (pair ? 2 : 1))
      visit(item.value, depth + (pair ? 2 : 1))
    }
  }
}

/** Whether an item of a flow sequence is a pair, `[a: 1]` or `[? a]`. */
const isPair = (item: Item): boolean =>
  item.key !== undefined ||
  item.start.some((t) => t.type === 'explicit-key-ind') ||
  (item.sep ?? []).some((t) => t.type === 'map-value-ind')

/**
 * Two directive errors `yaml` does not report (YAML 1.2.2, 6.8): directives
 * with no `---` after them, and a repeated `%YAML`, or `%TAG` for one handle,
 * before one document.
 */
function checkDirectives(tokens: readonly CST.Token[]): void {
  let pending: CST.Directive[] = []
  for (const token of tokens) {
    if (token.type === 'directive') pending.push(token)
    else if (token.type === 'document') {
      const seen = new Set<string>()
      for (const d of pending) {
        const [name, handle] = d.source.split(/[ \t]+/)
        const id = name === '%YAML' ? name : name === '%TAG' ? `${name} ${handle}` : null
        if (id === null) continue
        if (seen.has(id)) throw new YamlLoadError('invalid_yaml', `repeated ${id} directive`)
        seen.add(id)
      }
      pending = []
    }
  }
  if (pending.length > 0) {
    throw new YamlLoadError(
      'invalid_yaml',
      'a directive must be followed by a document start (---)',
    )
  }
}

// --- the value: keys, aliases, then the tree ---------------------------------------

/**
 * Two keys are the same key when they have the same type and the same
 * canonical form: `==`, except that floats compare as `Object.is` (`.nan` is
 * `.nan`, and `0.0` is not `-0.0`).
 */
function sameKey(a: unknown, b: unknown): boolean {
  if (typeof a !== typeof b) return false
  if (typeof a === 'number') return Object.is(a, b)
  return a === b
}

/** An anchor whose node is still being read: an alias to it is recursive. */
const OPEN = Symbol('open')

/**
 * Builds the value in document order, copying each alias under the node
 * budget, and checks each mapping entry once its key and value are read. So
 * the first problem in document order is the one reported, as the crate
 * reports it: an alias inside the node it names or past the budget
 * (`invalid_yaml`), or an entry whose key is a collection, the same key as an
 * earlier one, or another key with the same text, checked in that order.
 */
class Builder {
  private readonly anchors = new Map<string, YamlValue | typeof OPEN>()
  private budget = MAX_ALIAS_EXPANSION_NODES
  /** How many collections the node being built is inside of. */
  private depth = 0

  build(node: AstNode | null | undefined): YamlValue {
    if (node === null || node === undefined) return null
    if (isAlias(node)) return this.alias(node.source)
    const anchor = node.anchor
    if (anchor !== undefined) this.anchors.set(anchor, OPEN)
    let value: YamlValue
    if (isMap(node)) {
      this.depth++
      value = this.mapping(node)
      this.depth--
    } else if (isSeq(node)) {
      this.depth++
      value = node.items.map((item) => this.build(item as AstNode | null))
      this.depth--
    } else if (isScalar(node)) {
      value = scalarValue(node)
    } else {
      throw new YamlLoadError('invalid_yaml', 'a node of an unknown kind')
    }
    // A node inside this one may have taken the name since: it came later, so
    // the name stays with it.
    if (anchor !== undefined && this.anchors.get(anchor) === OPEN) this.anchors.set(anchor, value)
    return value
  }

  private alias(name: string): YamlValue {
    const value = this.anchors.get(name)
    if (value === undefined) {
      throw new YamlLoadError('invalid_yaml', `alias *${name} has no anchor before it`)
    }
    if (value === OPEN) {
      throw new YamlLoadError('invalid_yaml', `alias *${name} is inside the node it names`)
    }
    // Charge before copying, so a bomb is refused, not built.
    const cost = countNodes(value)
    if (cost > this.budget) {
      throw new YamlLoadError(
        'invalid_yaml',
        `yaml alias expansion exceeded ${MAX_ALIAS_EXPANSION_NODES} nodes`,
      )
    }
    this.budget -= cost
    // The nodes are within the limit, but a copy can go past it.
    if (nestsDeeperThan(value, MAX_NESTING - this.depth)) throw nestsTooDeep()
    return copyValue(value)
  }

  private mapping(node: YAMLMap): Map<string, YamlValue> {
    const map = new Map<string, YamlValue>()
    // Each key's text to the typed key that has it: `1` and `'1'` share a
    // text and are different keys, a collision, not a duplicate.
    const typed = new Map<string, YamlValue>()
    for (const pair of node.items) {
      const k = this.build(pair.key as AstNode | null)
      const v = this.build(pair.value as AstNode | null)
      if (k instanceof Map || Array.isArray(k)) {
        throw new YamlLoadError(
          'collection_key',
          'a mapping key is a collection; keys must be scalars',
        )
      }
      const text = keyText(k) as string
      const earlier = typed.get(text)
      if (earlier !== undefined) {
        if (sameKey(earlier, k)) {
          throw new YamlLoadError(
            'duplicate_key',
            `Map keys must be unique (duplicate key ${JSON.stringify(text)})`,
          )
        }
        throw new YamlLoadError(
          'key_collision',
          `two keys of one mapping read as ${JSON.stringify(text)}`,
        )
      }
      typed.set(text, k)
      map.set(text, v)
    }
    return map
  }
}

const FLOAT_TAG = 'tag:yaml.org,2002:float'

function scalarValue(node: Scalar): YamlValue {
  const v = node.value
  // `yaml` takes `!!float` for a float only when the text has a `.` or an
  // exponent. A core schema float needs neither: `!!float 3` is 3.0.
  if (node.tag === FLOAT_TAG && typeof v === 'string' && /^[-+]?[0-9]+$/.test(v)) return Number(v)
  if (v === null || v === undefined) return null
  if (
    typeof v === 'boolean' ||
    typeof v === 'bigint' ||
    typeof v === 'number' ||
    typeof v === 'string'
  ) {
    return v
  }
  // `resolveKnownTags: false` leaves no other kind of scalar value.
  return String(v)
}

// --- the events ------------------------------------------------------------------

type Item = CST.CollectionItem

const TRIVIA = new Set(['space', 'newline', 'comment', 'byte-order-mark'])
const isProp = (t: CST.SourceToken): boolean => t.type === 'anchor' || t.type === 'tag'

/** The end of `t`'s source. */
const tokenEnd = (t: { offset: number; source: string }): number => t.offset + t.source.length

/** Walks one CST document and emits its events. */
class Emitter {
  private readonly out: Ev[] = []
  private readonly src: string

  constructor(src: string) {
    this.src = src
  }

  document(doc: CST.Document): Ev[] {
    const props = doc.start.filter(isProp)
    const last = props[props.length - 1]
    if (doc.value !== undefined) this.node(doc.value, 0)
    else if (last !== undefined) this.empty(tokenEnd(last))
    return this.out
  }

  /**
   * The first offset at or after `p` that is not a blank, a line break or a
   * comment: where the next token starts.
   */
  private next(p: number): number {
    const s = this.src
    while (p < s.length) {
      const c = s[p]
      if (c === ' ' || c === '\t' || c === '\r' || c === '\n') p++
      else if (c === '#' && (p === 0 || /[ \t\r\n]/.test(s[p - 1] as string))) {
        while (p < s.length && s[p] !== '\n' && s[p] !== '\r') p++
      } else break
    }
    return p
  }

  private push(ev: Ev): void {
    this.out.push(ev)
  }

  private empty(at: number): void {
    this.push({ kind: 'scalar', start: at, end: at, style: 'plain', text: '' })
  }

  /** The node in a slot, or the empty scalar a slot with no node holds. */
  private slot(token: CST.Token | null | undefined, props: CST.SourceToken[], bare: number): void {
    if (token !== null && token !== undefined) {
      this.node(token, 0)
      return
    }
    const last = props[props.length - 1]
    this.empty(last === undefined ? bare : tokenEnd(last))
  }

  private node(t: CST.Token, _depth: number): void {
    switch (t.type) {
      case 'scalar':
        this.push({
          kind: 'scalar',
          start: t.offset,
          end: tokenEnd(t),
          style: 'plain',
          text: scalarText(t),
        })
        return
      case 'single-quoted-scalar':
      case 'double-quoted-scalar':
        this.push({
          kind: 'scalar',
          start: t.offset,
          end: this.quotedEnd(tokenEnd(t)),
          style: t.type === 'single-quoted-scalar' ? 'single' : 'double',
          text: scalarText(t),
        })
        return
      case 'alias':
        this.push({ kind: 'alias', start: t.offset, end: tokenEnd(t), style: null, text: '' })
        return
      case 'block-scalar':
        this.blockScalar(t)
        return
      case 'block-map':
        this.blockMap(t)
        return
      case 'block-seq':
        this.blockSeq(t)
        return
      case 'flow-collection':
        this.flowCollection(t)
        return
      default:
        // Nothing else holds a value; an error token never reaches here,
        // because a document with an error is refused first.
        return
    }
  }

  /** The first offset at or after `p` that is not a blank or a line break. */
  private pastBlanks(p: number): number {
    const s = this.src
    while (p < s.length && ' \t\r\n'.includes(s[p] as string)) p++
    return p
  }

  /** After a quoted scalar the parser runs on over blanks and a comment on its line. */
  private quotedEnd(p: number): number {
    const s = this.src
    while (p < s.length && (s[p] === ' ' || s[p] === '\t')) p++
    if (s[p] === '#') while (p < s.length && s[p] !== '\n' && s[p] !== '\r') p++
    return p
  }

  private blockScalar(t: CST.BlockScalar): void {
    // A block scalar's properties are source tokens: its header, anchor, tag
    // and the blanks and comment between them.
    const props = t.props as CST.SourceToken[]
    const header = props.find((p) => p.type === 'block-scalar-header')
    const lastProp = props[props.length - 1]
    const sourceStart = lastProp === undefined ? t.offset : tokenEnd(lastProp)
    const sourceEnd = sourceStart + t.source.length
    const style = header?.source.startsWith('>') ? 'folded' : 'literal'
    // The span runs on over the blank lines after the content, to the first
    // character of the next line with any.
    const end = this.pastBlanks(sourceEnd)
    this.push({
      kind: 'scalar',
      start: header?.offset ?? t.offset,
      end,
      style,
      text: scalarText(t),
    })
  }

  /** The offset of the first token of an item that is not trivia. */
  private itemStart(item: Item): number {
    const first = item.start.find((tok) => !TRIVIA.has(tok.type) && tok.type !== 'comma')
    if (first !== undefined) return first.offset
    if (item.key !== null && item.key !== undefined) return item.key.offset
    const colon = item.sep?.find((tok) => tok.type === 'map-value-ind')
    if (colon !== undefined) return colon.offset
    return item.value?.offset ?? 0
  }

  private blockMap(t: CST.BlockMap): void {
    const first = t.items[0]
    const at = first === undefined ? t.offset : this.itemStart(first)
    this.push({ kind: 'mapStart', start: at, end: at, style: null, text: '' })
    for (const item of t.items) if (!isTriviaItem(item)) this.pair(item, t.indent)
    const end = this.next(significantEnd(t))
    this.push({ kind: 'mapEnd', start: end, end, style: null, text: '' })
  }

  /** A mapping entry: its key, then its value. */
  private pair(item: Item, mapIndent: number): void {
    const sep = item.sep ?? []
    const colon = sep.find((tok) => tok.type === 'map-value-ind')
    const explicit = item.start.find((tok) => tok.type === 'explicit-key-ind')
    // The key, and where an empty one sits.
    const keyBare = colon?.offset ?? (explicit === undefined ? 0 : tokenEnd(explicit))
    this.slot(item.key, item.start.filter(isProp), keyBare)
    // The value: its properties follow the `:`.
    const afterColon = colon === undefined ? [] : sep.slice(sep.indexOf(colon) + 1)
    if (item.value === undefined && colon === undefined) {
      this.missingValue(item.key)
      return
    }
    const value = item.value
    if (value?.type === 'block-seq' && value.indent === mapIndent) {
      // A sequence at its key's own column starts, to the parser, at the
      // properties or the value of its first item rather than at its first `-`.
      this.blockSeq(value, true)
      return
    }
    this.slot(value, afterColon.filter(isProp), colon?.offset ?? 0)
  }

  /**
   * A key with no `:` at all: `? a` in a block mapping, or `{a, b: 1}`. Its
   * null value sits right after it.
   */
  private missingValue(key: CST.Token | null | undefined): void {
    const last = this.out[this.out.length - 1] as Ev
    this.empty(key === null || key === undefined ? last.end : significantEnd(key))
  }

  private blockSeq(t: CST.BlockSequence, indentless = false): void {
    const first = t.items[0]
    const dashOf = (item: Item): CST.SourceToken | undefined =>
      item.start.find((tok) => tok.type === 'seq-item-ind')
    const at = first === undefined ? t.offset : (dashOf(first)?.offset ?? this.itemStart(first))
    const startIdx = this.out.length
    this.push({ kind: 'seqStart', start: at, end: at, style: null, text: '' })
    for (const item of t.items) {
      if (isTriviaItem(item)) continue
      const dash = dashOf(item)
      const props = item.start.filter(isProp)
      this.slot(item.value, props, dash === undefined ? 0 : tokenEnd(dash))
    }
    const firstValue = this.out[startIdx + 1]
    if (indentless && firstValue !== undefined) {
      const p = first?.start.find(isProp)?.offset ?? firstValue.start
      this.out[startIdx] = { kind: 'seqStart', start: p, end: p, style: null, text: '' }
    }
    const end = this.next(significantEnd(t))
    this.push({ kind: 'seqEnd', start: end, end, style: null, text: '' })
  }

  private flowCollection(t: CST.FlowCollection): void {
    const isMap = t.start.source === '{'
    const open = t.start.offset
    this.push({
      kind: isMap ? 'mapStart' : 'seqStart',
      start: open,
      end: this.quotedEnd(open + 1),
      style: null,
      text: '',
    })
    for (const item of t.items) {
      if (isTriviaItem(item)) continue
      const pairInSeq = !isMap && isPair(item)
      if (isMap) {
        this.flowPair(item)
      } else if (pairInSeq) {
        const at = this.itemStart(item)
        this.push({ kind: 'mapStart', start: at, end: at, style: null, text: '' })
        this.flowPair(item)
        const end = this.next(significantEnd(item))
        this.push({ kind: 'mapEnd', start: end, end, style: null, text: '' })
      } else {
        this.slot(item.value, item.start.filter(isProp), this.next(open + 1))
      }
    }
    const close = t.end.find((tok) => tok.type === 'flow-map-end' || tok.type === 'flow-seq-end')
    const at = close === undefined ? significantEnd(t) : close.offset
    const end = close === undefined ? at : at + 1
    this.push({ kind: isMap ? 'mapEnd' : 'seqEnd', start: at, end, style: null, text: '' })
  }

  /** A pair inside a flow collection. A lone `a` in `{a, b: 1}` is a key with no value. */
  private flowPair(item: Item): void {
    const hasColon = (item.sep ?? []).some((x) => x.type === 'map-value-ind')
    if (!hasColon && (item.key === undefined || item.key === null) && item.value !== undefined) {
      this.slot(item.value, item.start.filter(isProp), 0)
      this.missingValue(item.value)
      return
    }
    this.pair(item, -1)
  }
}

/**
 * An item that holds only blanks, comments or a trailing comma: `yaml` keeps
 * the comments after a collection's last entry in one.
 */
function isTriviaItem(item: Item): boolean {
  return (
    item.key === undefined &&
    item.sep === undefined &&
    item.value === undefined &&
    item.start.every((tok) => TRIVIA.has(tok.type) || tok.type === 'comma')
  )
}

/** The text of a scalar token, as `yaml` decodes it. */
function scalarText(t: CST.FlowScalar | CST.BlockScalar): string {
  // The composer has already reported any error in the token.
  return CST.resolveAsScalar(t, true, () => undefined)?.value ?? ''
}

/** Each token's or item's {@link significantEnd}, so a nested collection is
 * walked once, not once per level above it. */
const significantEnds = new WeakMap<object, number>()

/** The largest of `start` and the items' ends. A loop, not `Math.max(...)`,
 * which overflows the stack on a collection of about 100,000 items. */
function maxEnd(start: number, items: readonly Item[]): number {
  let max = start
  for (const i of items) {
    const end = significantEnd(i)
    if (end > max) max = end
  }
  return max
}

/** The end of the last token in `t` that is not trivia. */
function significantEnd(t: CST.Token | Item): number {
  const known = significantEnds.get(t)
  if (known !== undefined) return known
  const end = computeSignificantEnd(t)
  significantEnds.set(t, end)
  return end
}

function computeSignificantEnd(t: CST.Token | Item): number {
  if ('type' in t) {
    switch (t.type) {
      case 'scalar':
      case 'single-quoted-scalar':
      case 'double-quoted-scalar':
      case 'alias':
        return tokenEnd(t)
      case 'block-scalar': {
        const last = t.props[t.props.length - 1] as CST.SourceToken | undefined
        return (last === undefined ? t.offset : tokenEnd(last)) + t.source.length
      }
      case 'block-map':
      case 'block-seq':
        return maxEnd(t.offset, t.items)
      case 'flow-collection': {
        const ends = t.end.filter((x) => !TRIVIA.has(x.type))
        const last = ends[ends.length - 1]
        return last === undefined ? maxEnd(t.offset + 1, t.items) : tokenEnd(last)
      }
      case 'document':
        return t.value === undefined ? t.offset : significantEnd(t.value)
      default:
        return 'source' in t && !TRIVIA.has(t.type) ? tokenEnd(t) : t.offset
    }
  }
  let end = 0
  const see = (n: number): void => {
    if (n > end) end = n
  }
  for (const tok of t.start) if (!TRIVIA.has(tok.type)) see(tokenEnd(tok))
  if (t.key !== null && t.key !== undefined) see(significantEnd(t.key))
  for (const tok of t.sep ?? []) if (!TRIVIA.has(tok.type)) see(tokenEnd(tok))
  if (t.value !== undefined) see(significantEnd(t.value))
  return end
}
