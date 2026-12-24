/**
 * The edit: a document and an ordered batch of edits give new bytes or a
 * refusal. A port of the Rust crate's `edit.rs`.
 *
 * Each edit runs on a fresh read of the result of the ones before it, and
 * rewrites only the bytes of the value or key it addresses. Before the result
 * is returned it is read again and compared with what the edit asked for, so
 * a wrong span or a neighbour that changes meaning is a refusal, never
 * damaged output.
 */
import { EditError, type EditSpan } from './errors.ts'
import { apply as applyPath, type Op } from './path.ts'
import { MAX_NESTING, YamlLoadError, countDocuments } from './read.ts'
import { keyToken } from './render.ts'
import { type KeySpan, type Parsed, type Range, isStringKey, parseWithSpans } from './spans.ts'
import { lineIndent, valueAssignment, valueEdit, withoutEntry } from './splice.ts'
import { byteLen, trimEndChars, trimStart } from './text.ts'
import { type YamlValue, nestsDeeperThan, sameValue, valueEq } from './value.ts'

const BOM = '\ufeff'

/** One step of a path: a mapping key, or a position in a sequence. */
export type Segment = string | number

/** One edit, checked and in the editor's own form. */
export type Edit =
  | { readonly op: 'set'; readonly key: string; readonly value: YamlValue }
  | { readonly op: 'remove'; readonly key: string }
  | { readonly op: 'rename'; readonly from: string; readonly to: string }
  | { readonly op: 'setPath'; readonly path: readonly Segment[]; readonly value: YamlValue }
  | { readonly op: 'removePath'; readonly path: readonly Segment[] }
  | { readonly op: 'renamePath'; readonly path: readonly Segment[]; readonly to: string }

export interface Options {
  /** Match keys exactly. The default matches them ignoring case. */
  readonly caseSensitive: boolean
}

/** The edited document's bytes and whether any changed. */
export interface Outcome {
  readonly bytes: Uint8Array
  readonly changed: boolean
}

/** Edits `source` (UTF-8, optionally led by a BOM) with `edits`, in order. */
export function edit(source: Uint8Array, edits: readonly Edit[], opts: Options): Outcome {
  const text = decodeUtf8(source)
  // The BOM is framing: it stays at byte zero, outside every span.
  const bomLen = text.startsWith(BOM) ? 3 : 0
  const body = bomLen > 0 ? text.slice(1) : text

  checkDocumentProfile(body, bomLen)
  const eol = detectEol(body)

  let current = body
  let changed = false
  for (const e of edits) {
    const [next, rewrote] = applyOne(current, e, opts, eol, bomLen)
    // A value that differs can be written as the bytes that are there: the
    // float `-0` over the integer `-0`.
    changed ||= rewrote && next !== current
    current = next
  }
  // An edit that changes nothing returns the input bytes, untouched.
  if (!changed) return { bytes: source.slice(), changed: false }

  validateOutput(asRead(current, bomLen))
  return { bytes: new TextEncoder().encode((bomLen > 0 ? BOM : '') + current), changed: true }
}

// --- reading the input -------------------------------------------------------------

/** `source` as text, or `InvalidUtf8` with the length of its longest valid prefix. */
function decodeUtf8(source: Uint8Array): string {
  const bad = invalidUtf8At(source)
  if (bad !== undefined) {
    throw new EditError('InvalidUtf8', `input is not valid UTF-8 (valid up to byte ${bad})`)
  }
  // `ignoreBOM` keeps a BOM in the text, where the edit sets it aside.
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(source)
}

/** The offset of the first byte that does not start a valid UTF-8 sequence, if any. */
export function invalidUtf8At(b: Uint8Array): number | undefined {
  let i = 0
  while (i < b.length) {
    const c = b[i] as number
    if (c < 0x80) {
      i++
      continue
    }
    let n: number
    let lo = 0x80
    let hi = 0xbf
    if (c >= 0xc2 && c <= 0xdf) n = 1
    else if (c >= 0xe0 && c <= 0xef) {
      n = 2
      if (c === 0xe0) lo = 0xa0
      if (c === 0xed) hi = 0x9f
    } else if (c >= 0xf0 && c <= 0xf4) {
      n = 3
      if (c === 0xf0) lo = 0x90
      if (c === 0xf4) hi = 0x8f
    } else return i
    for (let k = 1; k <= n; k++) {
      const x = b[i + k]
      if (x === undefined) return i
      if (k === 1 ? x < lo || x > hi : x < 0x80 || x > 0xbf) return i
    }
    i += n + 1
  }
  return undefined
}

/** A span of `text` in bytes, BOM included. */
export function byteSpan(text: string, range: Range, bomLen: number): EditSpan {
  return {
    start: byteLen(text.slice(0, range.start)) + bomLen,
    end: byteLen(text.slice(0, range.end)) + bomLen,
  }
}

function checkDocumentProfile(body: string, bomLen: number): void {
  const directive = leadingDirective(body)
  if (directive !== undefined) {
    throw new EditError(
      'UnsupportedDocument',
      'unsupported document: YAML directives are not supported',
      byteSpan(body, directive, bomLen),
    )
  }
  let docs: number
  try {
    docs = countDocuments(body)
  } catch (e) {
    throw malformed(e)
  }
  if (docs > 1) {
    throw new EditError(
      'UnsupportedDocument',
      'unsupported document: multi-document stream: exactly one document is supported',
    )
  }
  const parsed = read(body)
  const root = parsed.root
  if (root === null || root instanceof Map) return
  const found = Array.isArray(root) ? 'a sequence' : 'a scalar'
  throw new EditError(
    'RootNotMapping',
    `the document root is ${found}, not a mapping`,
    byteSpan(body, { start: 0, end: body.length }, bomLen),
  )
}

/**
 * A `%` line before any content: the first line that is not blank or a
 * comment decides it. A top-level key cannot start with an unquoted `%`.
 */
function leadingDirective(body: string): Range | undefined {
  let offset = 0
  for (const line of splitInclusive(body)) {
    const trimmed = trimStart(line)
    if (trimmed === '' || trimmed.startsWith('#')) {
      offset += line.length
      continue
    }
    if (line.startsWith('%'))
      return { start: offset, end: offset + trimEndChars(line, '\n\r').length }
    return undefined
  }
  return undefined
}

/** Rust's `split_inclusive('\n')`: lines with their line breaks. */
export function splitInclusive(s: string): string[] {
  const out = s.split(/(?<=\n)/)
  return out.length === 1 && out[0] === '' ? [] : out
}

/** Reads `src`, a refusal being `MalformedYaml`. */
export function read(src: string): Parsed {
  try {
    return parseWithSpans(src)
  } catch (e) {
    throw malformed(e)
  }
}

function malformed(e: unknown): unknown {
  if (!(e instanceof YamlLoadError)) return e
  const message =
    e.kind === 'invalid_yaml'
      ? `malformed YAML: yaml parse error: ${e.message}`
      : `malformed YAML: ${e.message}`
  return new EditError('MalformedYaml', message)
}

// --- one edit -------------------------------------------------------------------------

/**
 * Refuses a set whose value would nest too deep to be read back, before anything
 * recurses into it: each segment of the path is one level.
 */
function checkNesting(e: Edit): void {
  if (e.op !== 'set' && e.op !== 'setPath') return
  const levels = e.op === 'set' ? 1 : e.path.length
  if (levels > MAX_NESTING || nestsDeeperThan(e.value, MAX_NESTING - levels)) {
    throw invalid(`collections would nest more than ${MAX_NESTING} levels deep`)
  }
}

function applyOne(
  current: string,
  e: Edit,
  opts: Options,
  eol: string,
  bomLen: number,
): [string, boolean] {
  const parsed = read(current)
  const one = singleKeyEdit(e) ?? e
  checkNesting(one)
  let result: [string, boolean]
  switch (one.op) {
    case 'set':
      result = set(current, parsed, one.key, one.value, opts, eol, bomLen)
      break
    case 'remove':
      result = remove(current, parsed, one.key, opts, bomLen)
      break
    case 'rename':
      result = rename(current, parsed, one.from, one.to, opts, bomLen)
      break
    case 'setPath':
      return applyPath(
        current,
        parsed,
        one.path,
        { kind: 'set', value: one.value } satisfies Op,
        opts,
        eol,
        bomLen,
      )
    case 'removePath':
      return applyPath(current, parsed, one.path, { kind: 'remove' }, opts, eol, bomLen)
    case 'renamePath':
      return applyPath(current, parsed, one.path, { kind: 'rename', to: one.to }, opts, eol, bomLen)
  }
  if (result[1]) checkResult(parsed.root, asRead(result[0], bomLen), one, opts)
  return result
}

/** The top-level edit a one-key path stands for, so both give the same bytes. */
function singleKeyEdit(e: Edit): Edit | undefined {
  if (e.op !== 'setPath' && e.op !== 'removePath' && e.op !== 'renamePath') return undefined
  const [key, ...rest] = e.path
  if (typeof key !== 'string' || rest.length > 0) return undefined
  if (e.op === 'setPath') return { op: 'set', key, value: e.value }
  if (e.op === 'removePath') return { op: 'remove', key }
  return { op: 'rename', from: key, to: e.to }
}

const asMapping = (v: YamlValue): Map<string, YamlValue> => (v instanceof Map ? v : new Map())

/**
 * Refuses a result that is not what the edit asked for: the addressed key
 * holds the new value (`set`), is gone (`remove`), or holds its old value
 * under the new name (`rename`), and every other key keeps its value and
 * order. YAML has corners where bytes left in place change meaning once a
 * neighbour moves (blank lines after a keep-chomped `|+` scalar belong to it),
 * and this turns them into refusals.
 */
function checkResult(beforeRoot: YamlValue, afterSrc: string, e: Edit, opts: Options): void {
  let afterRoot: YamlValue
  try {
    afterRoot = parseWithSpans(afterSrc).root
  } catch (err) {
    throw invalidFrom(err)
  }
  const before = asMapping(beforeRoot)
  const after = asMapping(afterRoot)
  const addressed =
    e.op === 'rename' ? [e.from, e.to] : e.op === 'set' || e.op === 'remove' ? [e.key] : []
  const others = (m: Map<string, YamlValue>): [string, YamlValue][] =>
    [...m].filter(([k]) => !addressed.some((a) => keyEq(k, a, opts)))
  const b = others(before)
  const a = others(after)
  const othersKept =
    b.length === a.length &&
    b.every(([kb, vb], i) => kb === a[i]?.[0] && sameValue(vb, a[i]?.[1] as YamlValue))
  const matching = (m: Map<string, YamlValue>, key: string): YamlValue[] =>
    [...m].filter(([k]) => keyEq(k, key, opts)).map(([, v]) => v)
  let addressedOk = true
  if (e.op === 'set') {
    const got = matching(after, e.key)
    addressedOk = got.length === 1 && valueEq(got[0] as YamlValue, e.value, true)
  } else if (e.op === 'remove') {
    addressedOk = matching(after, e.key).length === 0
  } else if (e.op === 'rename') {
    const old = matching(before, e.from)
    const now = [...after].filter(([k]) => k === e.to).map(([, v]) => v)
    const fromGone = keyEq(e.from, e.to, opts) || matching(after, e.from).length === 0
    addressedOk =
      fromGone &&
      old.length === 1 &&
      now.length === 1 &&
      sameValue(old[0] as YamlValue, now[0] as YamlValue)
  }
  if (!othersKept) throw invalid('the edit would change a key it does not address')
  if (!addressedOk) throw invalid('the edited key would not read back as the edit asked')
}

export function invalid(message: string): EditError {
  return new EditError('InvalidResult', `the edited document no longer parses: ${message}`)
}

/** A read of an edited document that failed, as `InvalidResult`. */
export function invalidFrom(err: unknown): unknown {
  return err instanceof YamlLoadError ? invalid(`yaml parse error: ${err.message}`) : err
}

export function set(
  current: string,
  parsed: Parsed,
  key: string,
  value: YamlValue,
  opts: Options,
  eol: string,
  bomLen: number,
): [string, boolean] {
  const hits = findKeys(current, parsed.topLevel, key, opts)
  const [first] = hits
  if (first === undefined) return [appendEntry(current, key, value, eol), true]
  if (hits.length > 1) throw ambiguous(current, key, first, bomLen)
  const existing = asMapping(parsed.root).get(first.key)
  // A `set` of an equal value changes no byte: no quoting normalised, no
  // scalar re-spelled.
  if (existing !== undefined && sameValue(existing, value)) return [current, false]
  return [replaceValue(current, first, value, eol), true]
}

export function remove(
  current: string,
  parsed: Parsed,
  key: string,
  opts: Options,
  bomLen: number,
): [string, boolean] {
  const hits = findKeys(current, parsed.topLevel, key, opts)
  const [first] = hits
  if (first === undefined) return [current, false]
  if (hits.length > 1) throw ambiguous(current, key, first, bomLen)
  return [withoutEntry(current, first), true]
}

export function rename(
  current: string,
  parsed: Parsed,
  from: string,
  to: string,
  opts: Options,
  bomLen: number,
): [string, boolean] {
  const hits = findKeys(current, parsed.topLevel, from, opts)
  const [span] = hits
  if (span === undefined)
    throw new EditError('MissingKey', `key ${JSON.stringify(from)} is not present`)
  if (hits.length > 1) throw ambiguous(current, from, span, bomLen)
  // A destination that matches another key is a conflict; one that folds to
  // the source key itself (`title` to `Title`) is a re-spelling.
  const conflict = parsed.topLevel.find(
    (k) =>
      isStringKey(current, k) && keyEq(k.key, to, opts) && k.keyRange.start !== span.keyRange.start,
  )
  if (conflict !== undefined) {
    throw new EditError(
      'KeyConflict',
      `rename destination key ${JSON.stringify(to)} already exists`,
      byteSpan(current, conflict.keyRange, bomLen),
    )
  }
  const keyText = keyToken(to)
  const changed = current.slice(span.keyRange.start, span.keyRange.end) !== keyText
  return [
    current.slice(0, span.keyRange.start) + keyText + current.slice(span.keyRange.end),
    changed,
  ]
}

export function ambiguous(current: string, key: string, at: KeySpan, bomLen: number): EditError {
  return new EditError(
    'AmbiguousKey',
    `key ${JSON.stringify(key)} is ambiguous: it resolves to more than one existing key`,
    byteSpan(current, at.keyRange, bomLen),
  )
}

function replaceValue(current: string, span: KeySpan, value: YamlValue, eol: string): string {
  const text = valueAssignment(value, lineIndent(current, span.keyRange.start), eol)
  const fit = valueEdit(current, span, text)
  return current.slice(0, fit.range.start) + fit.text + current.slice(fit.range.end)
}

/**
 * A new top-level entry at the end of the document, after any comments and
 * blank lines there, and before a `...` line if there is one. It always ends
 * in a line break, also when the document did not.
 */
function appendEntry(current: string, key: string, value: YamlValue, eol: string): string {
  const entry = `${keyToken(key)}:${valueAssignment(value, '', eol)}`
  const at = docEndMarkerStart(current) ?? current.length
  const head = current.slice(0, at)
  const sep = head !== '' && !head.endsWith('\n') ? eol : ''
  return head + sep + entry + eol + current.slice(at)
}

/** The offset of a line that is exactly `...`, bar its line ending. */
function docEndMarkerStart(s: string): number | undefined {
  let offset = 0
  for (const line of splitInclusive(s)) {
    if (trimEndChars(line, '\n\r') === '...') return offset
    offset += line.length
  }
  return undefined
}

// --- keys ---------------------------------------------------------------------------

export function findKeys(
  src: string,
  top: readonly KeySpan[],
  key: string,
  opts: Options,
): KeySpan[] {
  return top.filter((k) => isStringKey(src, k) && keyEq(k.key, key, opts))
}

/** Exact, or with `toLowerCase` on both sides and no other normalisation. */
export function keyEq(a: string, b: string, opts: Options): boolean {
  return opts.caseSensitive ? a === b : a.toLowerCase() === b.toLowerCase()
}

// --- the output ---------------------------------------------------------------------

function validateOutput(current: string): void {
  let root: YamlValue
  try {
    root = parseWithSpans(current).root
  } catch (err) {
    throw invalidFrom(err)
  }
  if (root !== null && !(root instanceof Map))
    throw invalid('edited document no longer has a mapping root')
}

/**
 * The body as a reader of the output bytes sees it: without a BOM of its own,
 * a body an edit leaves starting with U+FEFF reads with it taken as a BOM.
 */
export function asRead(body: string, bomLen: number): string {
  return bomLen === 0 && body.startsWith(BOM) ? body.slice(1) : body
}

/** The document's line ending, from its first line break. */
function detectEol(body: string): string {
  const i = body.indexOf('\n')
  return i > 0 && body[i - 1] === '\r' ? '\r\n' : '\n'
}
