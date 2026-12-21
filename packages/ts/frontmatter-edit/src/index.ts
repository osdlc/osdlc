/**
 * Set or remove top-level frontmatter keys and rewrite only their lines.
 *
 * A YAML library that parses and prints the block again changes lines no one edited: it re-indents
 * lists, re-quotes strings and folds long lines, so the note's diff shows every line. Here the
 * block is parsed only to find where each key's lines start and end. A changed key's lines are
 * replaced by the key printed on its own, in the block's list style and line ending; a removed
 * key's lines are cut; a new key is added at the end. Everything else is kept byte for byte.
 */

import { compose, split } from '@osdlc/frontmatter-lossless'
import { Document, isMap, parseDocument } from 'yaml'

/**
 * Why an edit was refused. `Unparseable` is YAML that does not parse, including a duplicate key.
 * `NotMapping` is a block whose top level is not a mapping of keys. A minor release may add a
 * code, so a `switch` over it needs a `default` branch.
 *
 * @experimental
 */
export type FrontmatterEditErrorCode = 'Unparseable' | 'NotMapping'

/**
 * The refusal of an edit: the frontmatter cannot be edited as it is. `code` says why, and `name`
 * mirrors it.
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
 * Apply `changes` to the YAML text of a frontmatter block (the text between the fences).
 * Throws {@link FrontmatterEditError} when the text does not parse or is not a mapping. The
 * comment lines above a removed key stay.
 *
 * @experimental
 */
export function editYaml(text: string, changes: FrontmatterChanges): string {
  // In a CRLF note the block ends in a bare `\r` (the fence's line ending); set it aside.
  const cr = text.endsWith('\r') ? '\r' : ''
  const yaml = cr ? text.slice(0, -1) : text
  const eol = yaml.includes('\r\n') || cr ? '\r\n' : '\n'
  const doc = parseDocument(yaml)
  if (doc.errors.length)
    throw new FrontmatterEditError(
      'Unparseable',
      `frontmatter does not parse: ${doc.errors[0]!.message}`,
    )
  if (doc.contents != null && !isMap(doc.contents))
    throw new FrontmatterEditError('NotMapping', 'frontmatter is not a mapping of keys')
  // A list written flush with its key (`- a` under `tags:`) stays flush.
  const indentSeq = !/^- /m.test(yaml)
  // A block that quotes with `'` and never `"` gets `'` for a new quoted value too.
  const singleQuote = /:\s+'|^\s*- '/m.test(yaml) && !/:\s+"|^\s*- "/m.test(yaml)
  const print = (key: string, value: unknown) =>
    new Document({ [key]: value })
      .toString({ indentSeq, lineWidth: 0, singleQuote })
      .replace(/\n$/, '')
      .replaceAll('\n', eol)

  const lineStart = (at: number) => yaml.lastIndexOf('\n', at - 1) + 1
  const lineEnd = (at: number) => {
    const nl = yaml.indexOf('\n', at)
    return nl === -1 ? yaml.length : nl + 1
  }

  // Each key's span: from the start of its line to the end of the line its value ends on.
  const spans = new Map<string, [number, number]>()
  for (const pair of isMap(doc.contents) ? doc.contents.items : []) {
    const key = (pair.key as { value?: unknown; range?: [number, number, number] } | null) ?? null
    if (!key?.range || typeof key.value !== 'string') continue
    const value = pair.value as { range?: [number, number, number] } | null
    const end = value?.range ? value.range[1] : key.range[1]
    // A value's range can end on the newline after it; step back so the span stays on its line.
    spans.set(key.value, [lineStart(key.range[0]), lineEnd(Math.max(key.range[0], end - 1))])
  }

  const edits: { from: number; to: number; text: string }[] = []
  const added: string[] = []
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) continue
    const span = spans.get(key)
    if (!span) {
      if (value !== null) added.push(print(key, value))
      continue
    }
    let [from, to] = span
    const tail = yaml.slice(from, to).endsWith('\n') ? eol : ''
    // The last key of a block with no final newline takes the line break before it when removed.
    if (value === null && !tail && from > 0) from -= yaml[from - 2] === '\r' ? 2 : 1
    edits.push({ from, to, text: value === null ? '' : print(key, value) + tail })
  }

  let out = yaml
  for (const e of edits.sort((a, b) => b.from - a.from))
    out = out.slice(0, e.from) + e.text + out.slice(e.to)
  if (added.length) {
    const sep = out === '' || out.endsWith('\n') ? '' : eol
    out += sep + added.join(eol)
  }
  return out + cr
}

/**
 * Apply `changes` to a whole note. A note with no frontmatter gets a block when a key is set.
 * Throws {@link FrontmatterEditError} when the block does not parse or is not a mapping.
 *
 * @experimental
 */
export function editFrontmatter(note: string, changes: FrontmatterChanges): string {
  const parts = split(note)
  if (parts.yaml == null) {
    const yaml = editYaml('', changes)
    if (!yaml) return note
    const eol = note.includes('\r\n') ? '\r\n' : '\n'
    // A byte-order mark stays at the start of the file, before the new block.
    const bom = note.startsWith('\uFEFF') ? '\uFEFF' : ''
    return `${bom}---${eol}${yaml}${eol}---${eol}${note.slice(bom.length)}`
  }
  const yaml = editYaml(parts.yaml, changes)
  // A block emptied of every key closes on the next line, with no blank line inside it.
  if (yaml === '' || yaml === '\r')
    return compose('', parts.body, { ...parts.shape, closeSep: false })
  return compose(yaml, parts.body, parts.shape)
}
