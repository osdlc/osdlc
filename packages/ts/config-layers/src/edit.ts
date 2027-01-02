/**
 * Edits a dotted key path in a config document, YAML (shaped like
 * `tooly.yaml`) or JSON, and keeps every byte outside the edited value. A
 * tool's `config set|unset` writes through this module. Text that is a JSON
 * object is edited as JSON (`json-edit.ts`). The rest of this comment is about
 * YAML.
 *
 * `@osdlc/yaml-splice` edits top-level fields only, and keeps every byte
 * outside the edited span. A nested path (`server.limits.timeout`) is reduced
 * to that by recursion. Find the parent key's block-mapping value with the
 * `yaml` package's source ranges. Cut exactly those lines out. Strip their
 * common indent so they form a top-level mapping of their own. Edit that
 * sub-document (recursing for deeper paths), re-indent it, and put the lines
 * back. Every byte outside the innermost edited field is left unchanged:
 * comments, blank lines, key order, and quoting in sibling sections.
 *
 * Fallbacks, each of which rewrites only the one section involved:
 *   - The parent key is absent: `Set` it to a new nested value.
 *   - The parent value is not a block mapping (a flow map `{a: 1}`, a bare
 *     `key:` null, a scalar), or its lines cannot be dedented (a comment
 *     indented less than the block): `Set` the top-level section to its
 *     merged plain value, which re-renders that section alone.
 *
 * Pure: text in, text out. The caller validates against the config schema.
 *
 * Imports the `yaml` package directly. It needs its node helpers (`isAlias`,
 * `isMap`, `isScalar`, `isSeq`, `parseDocument`, `visit`) to find and cut an exact
 * range out of the source text.
 */

import { isDeepStrictEqual } from 'node:util'

import { EditError, editYaml, type EditValue, type FieldEdit } from '@osdlc/yaml-splice'
import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  stringify as yamlStringify,
  visit,
  type Document,
  type Pair,
  type YAMLMap,
} from 'yaml'

import { setInJson, unsetInJson } from './json-edit.ts'
import { parseYamlText } from './loader.ts'
import { getIn, isPlainObject, nest } from './value.ts'

/**
 * An edit this module cannot make while keeping the bytes around it: a nested
 * edit under an anchor defined elsewhere, an intermediate text that no longer
 * parses, a result that does not read back as the target. Together with
 * yaml-splice's `EditError`, the only failure {@link rewriteMigrated} answers
 * by rendering the document again. Internal, not in the package index.
 */
class UneditableError extends Error {
  override name = 'UneditableError'
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** Apply a batch of top-level yaml-splice edits to `text`. */
function splice(text: string, edits: FieldEdit[]): string {
  return decoder.decode(editYaml(encoder.encode(text), edits).bytes)
}

type Op = { kind: 'set'; value: unknown } | { kind: 'unset' }

/**
 * Set `path` (one segment per mapping level) to `value` in `text`, creating
 * missing parents. `value` must be JSON-shaped (what a YAML flow scalar or
 * collection parses to).
 *
 * Replacing a block value with a block list or mapping moves the old value's
 * trailing comment to the key's own line: `check:   # the gate`, then the new
 * items beneath it. A comment on a line of its own, and every byte outside
 * the edited value, stay where they were. `@osdlc/yaml-splice` defines this
 * placement.
 *
 * When `text` is a JSON object, the result is JSON, with the indent and line
 * ends `text` has. Start a new JSON file from `'{}\n'`: empty text is YAML.
 * JSON with comments or trailing commas is not JSON here.
 *
 * Throws when the edit cannot be made without changing another value, such as
 * one that removes an anchor an alias elsewhere uses, when a key is in `text`
 * twice, and when `value` is not JSON-shaped.
 * @experimental
 */
export function setPath(text: string, path: readonly string[], value: unknown): string {
  return editPath(text, path, { kind: 'set', value })
}

/**
 * Remove `path` from `text`. When the path was never set, the text comes back
 * unchanged. That covers an absent key, and a middle segment that is not a
 * mapping (a scalar, a sequence). A parent mapping left with no keys is
 * removed too, so the result never has a bare `key:` (which reads back as
 * `null`). The outermost object of JSON text stays, as `{}`.
 *
 * The edit ignores comments. A comment block just before the removed key (or
 * before the whole section, when the parent is removed too) is not part of the
 * key's span, so it stays. It then describes a setting that is no longer
 * there. A caller that cares removes that comment itself.
 *
 * Throws in the cases {@link setPath} does.
 * @experimental
 */
export function unsetPath(text: string, path: readonly string[]): string {
  return editPath(text, path, { kind: 'unset' })
}

/**
 * Edit `text` until it reads as `target`, keeping every byte outside the
 * values that differ. Each difference becomes one {@link setPath} or
 * {@link unsetPath}: a key `target` lacks is unset, a key it adds or changes
 * is set, and mappings on both sides are compared key by key. A list is
 * compared whole and replaced whole. A new key goes after its parent's last
 * key. So a migration written over plain data keeps the file's comments, blank
 * lines and key order everywhere it did not change.
 *
 * `target` must be JSON-shaped; an `undefined` value counts as absent. The
 * result is read back by the loader's rules and compared with `target`. Throws
 * when it does not match, when `text` is not a YAML mapping, or when an edit
 * cannot be made (a nested edit under a `<<: *anchor` defined elsewhere). A
 * caller that must write anyway can re-serialize `target`, which drops the
 * comments.
 * @experimental
 */
export function reconcileYaml(text: string, target: Record<string, unknown>): string {
  const want = JSON.parse(JSON.stringify(target)) as Record<string, unknown>
  const have = parseYamlText(text) ?? {}
  if (!isPlainObject(have)) throw new Error('the document is not a mapping')
  let out = text
  for (const op of diffOps(have, want, [])) {
    out = op.kind === 'set' ? setPath(out, op.path, op.value) : unsetPath(out, op.path)
  }
  let got: unknown
  try {
    got = parseYamlText(out) ?? {}
  } catch (err) {
    throw new UneditableError(`the edited document does not parse: ${(err as Error).message}`)
  }
  if (!isDeepStrictEqual(got, want)) {
    throw new UneditableError('the edited document does not read back as the target')
  }
  return out
}

/**
 * The text a migration writes: `text` edited into `target` by
 * {@link reconcileYaml}, or, when that fails, `target` rendered again. As
 * YAML that drops the comments; as JSON, when `text` is JSON, its indent, line
 * ends and byte order mark. Internal, not in the package index.
 */
export function rewriteMigrated(
  text: string,
  target: Record<string, unknown>,
): { text: string; rewrite: 'edited' | 'reserialized' } {
  try {
    return { text: reconcileYaml(text, target), rewrite: 'edited' }
  } catch (err) {
    // Anything else is a bug, here or in a migration step, not a document the edits cannot fit.
    if (!(err instanceof UneditableError || err instanceof EditError)) throw err
    const isJsonText = jsonObject(text.replace(/^\uFEFF/, '')) !== null
    return {
      text: isJsonText ? `${JSON.stringify(target, null, 2)}\n` : yamlStringify(target),
      rewrite: 'reserialized',
    }
  }
}

type DiffOp = { kind: 'set'; path: string[]; value: unknown } | { kind: 'unset'; path: string[] }

/**
 * The edits that turn `have` into `want`. Within one mapping the sets come
 * before the unsets: `unsetPath` removes a parent it leaves empty, so a key
 * replaced by a sibling would otherwise lose its parent's place and comments.
 */
function diffOps(
  have: Record<string, unknown>,
  want: Record<string, unknown>,
  path: string[],
): DiffOp[] {
  const sets: DiffOp[] = []
  for (const [key, value] of Object.entries(want)) {
    const at = [...path, key]
    if (!Object.hasOwn(have, key)) {
      sets.push({ kind: 'set', path: at, value })
      continue
    }
    const old = have[key]
    if (isDeepStrictEqual(old, value)) continue
    // An emptied mapping is set to `{}` outright: unsetting its last key would remove it.
    if (isPlainObject(old) && isPlainObject(value) && Object.keys(value).length > 0) {
      sets.push(...diffOps(old, value, at))
    } else {
      sets.push({ kind: 'set', path: at, value })
    }
  }
  const unsets: DiffOp[] = Object.keys(have)
    .filter((key) => !Object.hasOwn(want, key))
    .map((key) => ({ kind: 'unset', path: [...path, key] }))
  return [...sets, ...unsets]
}

function assertPath(path: readonly string[]): void {
  if (path.length === 0 || path.some((s) => s === '')) {
    throw new UneditableError(`invalid key path: '${path.join('.')}'`)
  }
}

function editPath(text: string, path: readonly string[], op: Op): string {
  assertPath(path)
  // `JSON.parse` takes no byte order mark, which a file's text can start with.
  const mark = text.startsWith('\uFEFF') ? '\uFEFF' : ''
  const body = text.slice(mark.length)
  const json = jsonObject(body)
  return json === null ? edit(text, path, op) : mark + editJson(body, json, path, op)
}

/** What `text` holds when it is a JSON object, else `null`. */
function jsonObject(text: string): Record<string, unknown> | null {
  if (!/^\s*\{/.test(text)) return null
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    return null
  }
}

/** {@link edit} for `text` that is the JSON object `before`. */
function editJson(
  text: string,
  before: Record<string, unknown>,
  path: readonly string[],
  op: Op,
): string {
  if (op.kind === 'set' && !isJson(op.value)) {
    throw new UneditableError(`cannot set '${path.join('.')}': JSON has no such value`)
  }
  const doc = parseDocument(text, { logLevel: 'error' })
  const problem = doc.errors[0]
  // Text that `JSON.parse` takes and `yaml` does not: a key written twice.
  // The message goes on, below its first line, to quote the text.
  if (problem) throw new UneditableError(problem.message.split(':\n')[0]!)
  const root = doc.contents as unknown as YAMLMap

  const old = getIn(before, path)
  if (op.kind === 'set' ? old.found && isDeepStrictEqual(old.value, op.value) : !old.found) {
    return text
  }
  const after =
    op.kind === 'set' ? setInJson(text, root, path, op.value) : unsetInJson(text, root, path)
  const want = jsonOf(applyPlain(before, path, op) ?? {})
  if (!isDeepStrictEqual(jsonOf(jsonObject(after)), want)) {
    throw new UneditableError(`the edit of '${path.join('.')}' does not read back as given`)
  }
  return after
}

/** Whether JSON holds `value` as it is: no `undefined`, `NaN`, bigint, `Date` or `Map` in it. */
function isJson(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(isJson)
  if (isPlainObject(value)) {
    return (
      Object.prototype.toString.call(value) === '[object Object]' &&
      Object.values(value).every(isJson)
    )
  }
  return value === null || ['string', 'boolean'].includes(typeof value) || Number.isFinite(value)
}

function edit(text: string, path: readonly string[], op: Op): string {
  const [head, ...rest] = path as [string, ...string[]]
  if (rest.length === 0) {
    return op.kind === 'set'
      ? splice(text, [{ Set: { key: head, value: op.value as EditValue } }])
      : splice(text, [{ Remove: { key: head } }])
  }

  const doc = parseDocument(text)
  if (doc.errors.length > 0) {
    throw new UneditableError(`YAML parse error: ${doc.errors.map((e) => e.message).join('; ')}`)
  }
  const root = doc.contents
  const pair = isMap(root) ? findPair(root, head) : undefined

  if (pair === undefined) {
    if (op.kind === 'unset') return text
    return splice(text, [{ Set: { key: head, value: nest(rest, op.value) as EditValue } }])
  }

  const node = pair.value
  if (isMap(node) && node.flow !== true && node.range) {
    const externalAnchor = externalAliasIn(node)
    if (externalAnchor !== null) {
      throw new UneditableError(
        `cannot edit nested key under '${head}': '<<: *${externalAnchor}' inside it refers to ` +
          `an anchor defined outside that block, which a byte-preserving nested edit cannot ` +
          `carry along; edit '${head}' as a whole (or the anchor's own section) instead`,
      )
    }
    const spliced = spliceBlock(text, node.range[0], node.range[1], (sub) => edit(sub, rest, op))
    if (spliced !== null) {
      if (op.kind === 'unset' && isEmptyMapping(spliced.inner)) {
        return splice(text, [{ Remove: { key: head } }])
      }
      assertOnlyPathChanged(text, spliced.text, path, op)
      return spliced.text
    }
  }

  // Fallback: re-render the whole top-level section from its merged value.
  const current = node === null || node === undefined ? undefined : resolvedValue(doc, head)
  if (op.kind === 'unset' && !getIn(current, rest).found) {
    // The nested path was never set. `applyPlain` would still drop `head` when
    // it ends up with no keys: `a: 1` or `a: {}` would lose `a` when unsetting
    // `a.x`. Return the text unchanged.
    return text
  }
  const next = applyPlain(current, rest, op)
  if (next === undefined) return splice(text, [{ Remove: { key: head } }])
  return splice(text, [{ Set: { key: head, value: next as EditValue } }])
}

/**
 * The name of an anchor that an alias or merge key (`<<: *anchor`) inside
 * `node`'s subtree points to, when that anchor is defined outside the
 * subtree. `null` when every alias in the subtree resolves inside it.
 * `spliceBlock` dedents a node's lines into a standalone document to edit it.
 * An alias whose anchor is outside that range would then point at nothing.
 * The YAML parser rejects that with an unclear message (or `doc.toJS()` throws
 * a `ReferenceError`). Checking here, before any splicing, lets `edit` fail
 * with a clear message. Nothing has been spliced yet, so the source text is
 * never changed.
 */
function externalAliasIn(node: object): string | null {
  const local = new Set<string>()
  const referenced = new Set<string>()
  visit(node as never, {
    Node(_key: unknown, n: unknown) {
      const anchor = (n as { anchor?: string }).anchor
      if (anchor) local.add(anchor)
      if (isAlias(n)) referenced.add(n.source)
    },
  })
  for (const name of referenced) if (!local.has(name)) return name
  return null
}

/**
 * Throw when a nested edit did more than change `path`. The block is edited
 * without sight of the lines around it, so an edit can remove an anchor
 * (`x: &a 1`) that a `*a` outside the block names, or leave a line of spaces
 * where a block scalar above takes it in. `@osdlc/yaml-splice` makes the same
 * check on a top-level edit.
 */
function assertOnlyPathChanged(
  before: string,
  after: string,
  path: readonly string[],
  op: Op,
): void {
  const old = parseDocument(before, { logLevel: 'error' })
  const next = parseDocument(after, { logLevel: 'error' })
  const first = next.errors[0]
  if (first) throw new UneditableError(`the edited document no longer parses: ${first.message}`)
  const symbols = new Map<string, symbol>()
  const oldKept = keepAliases(old, symbols)
  const nextKept = keepAliases(next, symbols)
  for (const [name, count] of nextKept.dangling) {
    if (count <= (oldKept.dangling.get(name) ?? 0)) continue
    throw new UneditableError(
      `the edited document no longer parses: the edit removes the anchor '&${name}', ` +
        `which '*${name}' elsewhere in the file refers to`,
    )
  }
  // Two readings of each document, with aliases kept and with aliases resolved. An edit inside
  // an anchored mapping changes what its aliases resolve to; re-rendering a section replaces
  // its aliases with plain values. A key the edit left alone is equal in one of the two.
  let readings: [old: unknown, next: unknown][] = [[oldKept.value, nextKept.value]]
  try {
    readings.push([old.toJS(), next.toJS()])
  } catch {
    // An alias that was dangling before, or more aliases than `yaml` resolves. The loader
    // refuses such a file; the first reading still checks the edit.
  }
  for (const [depth, seg] of path.entries()) {
    const maps = readings.map(([a, b]) => [mappingOrEmpty(a), mappingOrEmpty(b)] as const)
    for (const key of new Set(maps.flatMap(([a, b]) => [...Object.keys(a), ...Object.keys(b)]))) {
      if (key === seg) continue
      const kept = maps.some(
        ([a, b]) =>
          Object.hasOwn(a, key) === Object.hasOwn(b, key) && isDeepStrictEqual(a[key], b[key]),
      )
      if (kept) continue
      const changed = [...path.slice(0, depth), key].join('.')
      throw new UneditableError(
        `cannot edit '${path.join('.')}': the edit would change '${changed}' as well`,
      )
    }
    readings = maps.map(([a, b]) => [ownValue(a, seg), ownValue(b, seg)])
  }
  const want = jsonOf(op.kind === 'set' ? op.value : undefined)
  // An alias kept as a symbol has no value to compare; the resolved reading has.
  const readsBack = readings.some(
    ([, got]) => typeof got !== 'symbol' && isDeepStrictEqual(jsonOf(got), want),
  )
  if (!readsBack) {
    throw new UneditableError(`the edit of '${path.join('.')}' does not read back as given`)
  }
}

/**
 * `doc` as plain data, with each alias as a symbol that equals only an alias to
 * an anchor of the same name in the same place, and how many aliases of each
 * name no anchor before them defines. Two documents compare when they share
 * `symbols`.
 */
function keepAliases(
  doc: Document,
  symbols: Map<string, symbol>,
): { value: unknown; dangling: Map<string, number> } {
  const anchors = new Map<string, string>()
  const dangling = new Map<string, number>()
  const read = (node: unknown, at: string): unknown => {
    if (isAlias(node)) {
      const place = anchors.get(node.source)
      if (place === undefined) dangling.set(node.source, (dangling.get(node.source) ?? 0) + 1)
      const id = `*${node.source} ${place ?? ''}`
      if (!symbols.has(id)) symbols.set(id, Symbol(id))
      return symbols.get(id)
    }
    const anchor = (node as { anchor?: string } | null | undefined)?.anchor
    if (anchor) anchors.set(anchor, at)
    if (isMap(node)) {
      return Object.fromEntries(
        node.items.map((pair) => {
          const key = keyOf(pair)
          read(pair.key, `${at}\0?${key}`)
          return [key, read(pair.value, `${at}\0${key}`)]
        }),
      )
    }
    if (isSeq(node)) return node.items.map((item, i) => read(item, `${at}\0${i}`))
    return isScalar(node) ? node.value : node
  }
  return { value: read(doc.contents, ''), dangling }
}

function mappingOrEmpty(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? value : {}
}

/** The value at `key`, or `undefined` when `key` is only inherited (`constructor`). */
function ownValue(map: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(map, key) ? map[key] : undefined
}

/** `value` as JSON holds it, so `-0`, a bigint and an `undefined` member compare as the file reads. */
function jsonOf(value: unknown): unknown {
  if (value === undefined) return undefined
  return JSON.parse(JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? Number(v) : v)))
}

function keyOf(pair: Pair): string {
  return isScalar(pair.key) ? String(pair.key.value) : String(pair.key)
}

/**
 * The value at `head`, aliases resolved. An alias `yaml` cannot resolve makes
 * the section uneditable. A file that loads can hold one here: the cut-out
 * block has lost an anchor outside it, when the block defines the name again
 * after the alias.
 */
function resolvedValue(doc: Document, head: string): unknown {
  try {
    return ownValue(mappingOrEmpty(doc.toJS()), head)
  } catch (err) {
    throw new UneditableError(`cannot render '${head}' again: ${(err as Error).message}`)
  }
}

function findPair(map: YAMLMap, key: string): Pair | undefined {
  return map.items.find((p) => keyOf(p) === key) as Pair | undefined
}

/** Set/unset `path` on a plain value; `undefined` when nothing is left. */
function applyPlain(current: unknown, path: readonly string[], op: Op): unknown {
  const [head, ...rest] = path as [string, ...string[]]
  const base =
    current !== null && typeof current === 'object' && !Array.isArray(current)
      ? { ...(current as Record<string, unknown>) }
      : {}
  const isLeaf = rest.length === 0
  const next = isLeaf
    ? op.kind === 'set'
      ? op.value
      : undefined
    : applyPlain(ownValue(base, head), rest, op)
  // Setting `undefined` is not an unset: it stays in, for yaml-splice to refuse.
  if (next === undefined && !(isLeaf && op.kind === 'set')) {
    delete base[head]
  } else {
    // Not an assignment: `base.__proto__ = next` would set no key.
    Object.defineProperty(base, head, {
      value: next,
      configurable: true,
      enumerable: true,
      writable: true,
    })
  }
  return Object.keys(base).length === 0 ? undefined : base
}

function isEmptyMapping(text: string): boolean {
  const doc = parseDocument(text)
  const v = doc.contents
  return v === null || (isMap(v) && v.items.length === 0)
}

/**
 * Cut the whole lines spanning `[start, end)` out of `text`, dedent them by
 * the column of `start`, hand the dedented sub-document to `transform`, then
 * re-indent its result and splice it back. A line `transform` left alone gets
 * its original bytes back: a line of spaces has no text to tell its indent
 * from its content, and inside a block scalar the difference is part of the
 * value. `null` when the lines cannot be
 * dedented cleanly (the caller falls back to re-rendering the section).
 */
function spliceBlock(
  text: string,
  start: number,
  end: number,
  transform: (sub: string) => string,
): { text: string; inner: string } | null {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1
  const indent = start - lineStart
  if (indent === 0 || !/^ *$/.test(text.slice(lineStart, start))) return null
  // `end` is the value end: just past the last value's newline for a block
  // map, or mid-line when the document has no trailing newline.
  let lineEnd = end
  if (lineEnd > 0 && text[lineEnd - 1] !== '\n') {
    const nl = text.indexOf('\n', lineEnd)
    lineEnd = nl === -1 ? text.length : nl + 1
  }
  const pad = ' '.repeat(indent)
  const block = text.slice(lineStart, lineEnd)

  const original = splitLines(block)
  const dedented: string[] = []
  for (const line of original) {
    if (line.startsWith(pad)) dedented.push(line.slice(indent))
    else if (line.trim() === '') dedented.push(line.replace(/^ +/, ''))
    else return null
  }
  const inner = transform(dedented.join(''))
  const lines = splitLines(inner)
  const shared = Math.min(lines.length, dedented.length)
  let head = 0
  while (head < shared && lines[head] === dedented[head]) head++
  let foot = 0
  while (foot < shared - head && lines.at(-1 - foot) === dedented.at(-1 - foot)) foot++
  const reindented = [
    ...original.slice(0, head),
    ...lines
      .slice(head, lines.length - foot)
      .map((line) => (/^\r?\n?$/.test(line) ? line : pad + line)),
    ...original.slice(original.length - foot),
  ].join('')
  // Keep the block newline-terminated when it was, so the next key stays on
  // its own line.
  const tail = block.endsWith('\n') && reindented !== '' && !reindented.endsWith('\n') ? '\n' : ''
  return { text: text.slice(0, lineStart) + reindented + tail + text.slice(lineEnd), inner }
}

/** Split into lines, each keeping its terminator (the last may have none). */
function splitLines(text: string): string[] {
  const out: string[] = []
  let i = 0
  while (i < text.length) {
    const nl = text.indexOf('\n', i)
    if (nl === -1) {
      out.push(text.slice(i))
      break
    }
    out.push(text.slice(i, nl + 1))
    i = nl + 1
  }
  return out
}
