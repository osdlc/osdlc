/**
 * `scanFile`: the kind of every line of one file.
 *
 * The table scanner reads the whole file once, tracking block comments
 * (nested where the language nests them) and strings with the language's own
 * delimiters and escape rules, so a `//` inside a string is not a comment and
 * code after a closing `*\/` is code. A line is:
 *
 * - `blank` when it is whitespace only;
 * - `logic` when any of it is code outside a comment (string contents count as
 *   code), unless it is boilerplate (`./boilerplate.ts`);
 * - `doc` when its comment text is a doc comment (`/**`, `///`, `//!`, a
 *   Python docstring);
 * - `comment` otherwise.
 *
 * In a prose-type file (Markdown, plain text) every non-blank line is `doc`,
 * or `logic` when the file's role is `instructions`. A file with no known
 * language, or one the scanner fails on, falls back to the one-line heuristic
 * in `./heuristic.ts`, and the result says so in `note`.
 *
 * Known limits, shared with scc and tokei: a regex literal holding a quote or a
 * comment opener can mislead the scanner for the rest of that line; plain
 * `"`/`'` strings are closed at the end of a line (except in the languages
 * that allow them to run on), which keeps one stray quote from swallowing a
 * file.
 */

import {
  DELIMITERS,
  IMPORT_RULES,
  LICENSE_HEADER,
  MAX_STATEMENT_LINES,
  type BoilerplateReason,
} from './boilerplate.ts'
import { lineClassifier } from './heuristic.ts'
import { languageOf, type Language } from './language.ts'
import type { FileRole } from './role.ts'

/** @experimental */
export const CONTENT_KINDS = ['blank', 'comment', 'doc', 'boilerplate', 'logic'] as const
/** @experimental */
export type ContentKind = (typeof CONTENT_KINDS)[number]

/** @experimental */
export interface ScannedLine {
  kind: ContentKind
  /** Set when `kind` is `boilerplate`. */
  reason?: BoilerplateReason
}

/** @experimental */
export type ScannerId = 'table' | 'prose' | 'heuristic'

/** @experimental */
export interface ScanOptions {
  /** The file's language; looked up from `path` (and its `#!` line) when absent. */
  language?: Language | null | undefined
  /** The file's role; only `instructions` changes how lines are read. */
  role?: FileRole | undefined
}

/**
 * Line kinds as small integers, the compact form `scanKinds` returns.
 *
 * @experimental
 */
export const BLANK = 0
/** @experimental */
export const COMMENT = 1
/** @experimental */
export const DOC = 2
/** @experimental */
export const BOILERPLATE = 3
/** @experimental */
export const LOGIC = 4

/** `reasons[i]` for a boilerplate line: 1 + its index in BOILERPLATE_REASONS. */
const REASON = { import: 1, license: 2, delimiter: 3, shebang: 4 } as const
const REASON_NAMES = [undefined, 'import', 'license', 'delimiter', 'shebang'] as const

/** @experimental */
export interface ScanResult {
  /** One `CONTENT_KINDS` index per line. */
  kinds: Uint8Array
  /** Per line: 0, or 1 + the boilerplate reason's index in BOILERPLATE_REASONS. */
  reasons: Uint8Array
  scanner: ScannerId
  note?: string
}

const enum Tok {
  Line,
  Block,
  Quote,
}

interface Token {
  kind: Tok
  open: string
  close: string
  doc: boolean
  ignoreEscape: boolean
  multiline: boolean
  /** A doc block opener that, followed straight by its closer, is an empty plain block (`/**\/`). */
  plainLength: number
  /** The opener that nests inside this block (the plain opener, for a doc block). */
  nestOpen: string
}

interface Compiled {
  tokens: Token[]
  first: Set<number>
  /** Matches a line that holds no token's first character, for the fast path. */
  plain: RegExp
  nested: boolean
}

const cache = new Map<string, Compiled>()

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')
}

function compile(lang: Language): Compiled {
  const hit = cache.get(lang.name)
  if (hit) return hit
  const tokens: Token[] = []
  const base = {
    close: '',
    doc: false,
    ignoreEscape: false,
    multiline: false,
    plainLength: 0,
    nestOpen: '',
  }
  for (const open of lang.docLine) tokens.push({ ...base, kind: Tok.Line, open, doc: true })
  for (const open of lang.lineComment) tokens.push({ ...base, kind: Tok.Line, open })
  for (const [open, close] of lang.docBlock) {
    const plain = lang.blockComment.find(([o, c]) => open.startsWith(o) && c === close)
    tokens.push({
      ...base,
      kind: Tok.Block,
      open,
      close,
      doc: true,
      plainLength: plain?.[0].length ?? 0,
      nestOpen: plain?.[0] ?? open,
    })
  }
  for (const [open, close] of lang.blockComment) {
    tokens.push({ ...base, kind: Tok.Block, open, close, nestOpen: open })
  }
  for (const q of lang.quotes) {
    tokens.push({
      ...base,
      kind: Tok.Quote,
      open: q.start,
      close: q.end,
      doc: q.doc === true,
      ignoreEscape: q.ignoreEscape === true,
      multiline: lang.multilineStrings || q.start.length > 1 || q.start === '`',
    })
  }
  tokens.sort((a, b) => b.open.length - a.open.length)
  const first = new Set(tokens.map((t) => t.open.charCodeAt(0)))
  const chars = [...new Set(tokens.map((t) => t.open[0]!))].map(escape).join('')
  const out: Compiled = {
    tokens,
    first,
    plain: chars === '' ? /^/ : new RegExp(`^[^${chars}]*$`),
    nested: lang.nestedBlock,
  }
  cache.set(lang.name, out)
  return out
}

/** Where `close` ends a string starting at `from`, honouring backslash escapes; -1 if it does not. */
function stringEnd(line: string, from: number, t: Token): number {
  for (let k = from; ;) {
    const j = line.indexOf(t.close, k)
    if (j === -1) return -1
    if (!t.ignoreEscape) {
      let slashes = 0
      for (let b = j - 1; b >= from && line.charCodeAt(b) === 92; b--) slashes++
      if (slashes % 2 === 1) {
        k = j + 1
        continue
      }
    }
    return j + t.close.length
  }
}

const DELIMITER_SET = new Set([...DELIMITERS].map((c) => c.charCodeAt(0)))

function isDelimiterOnly(line: string): boolean {
  let seen = false
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i)
    if (c === 32 || c === 9 || c === 13) continue
    if (!DELIMITER_SET.has(c)) return false
    seen = true
  }
  return seen
}

function splitLines(text: string): string[] {
  if (text.length === 0) return []
  const body = text.endsWith('\n') ? text.slice(0, -1) : text
  return body.split('\n')
}

function tableScan(lines: readonly string[], lang: Language): ScanResult {
  const c = compile(lang)
  const kinds = new Uint8Array(lines.length)
  const reasons = new Uint8Array(lines.length)
  let mode: Tok | null = null
  let cur: Token | null = null
  let depth = 0

  for (let n = 0; n < lines.length; n++) {
    const line = lines[n]!
    if (line.trim() === '') {
      kinds[n] = BLANK
      if (mode === Tok.Quote && !cur!.multiline) mode = null
      continue
    }
    if (mode === null && c.plain.test(line)) {
      kinds[n] = LOGIC
      if (isDelimiterOnly(line)) {
        kinds[n] = BOILERPLATE
        reasons[n] = REASON.delimiter
      }
      continue
    }
    // What the line held: code outside strings and comments, plain string
    // text, docstring text, doc-comment text. A line with none of them is a
    // comment.
    let outside = false
    let strPlain = false
    let strDoc = false
    let doc = false
    let onlyDelims = true
    let i = 0
    const len = line.length
    while (i < len) {
      if (mode === Tok.Block) {
        const t = cur!
        if (t.doc) doc = true
        let j = line.indexOf(t.close, i)
        if (c.nested) {
          let o = line.indexOf(t.nestOpen, i)
          while (o !== -1 && (j === -1 || o < j)) {
            depth++
            i = o + t.nestOpen.length
            o = line.indexOf(t.nestOpen, i)
            j = line.indexOf(t.close, i)
          }
        }
        if (j === -1) break
        i = j + t.close.length
        if (--depth <= 0) {
          mode = null
          depth = 0
        }
        continue
      }
      if (mode === Tok.Quote) {
        const t = cur!
        if (t.doc) strDoc = true
        else strPlain = true
        const end = stringEnd(line, i, t)
        if (end === -1) break
        i = end
        mode = null
        continue
      }
      const ch = line.charCodeAt(i)
      if (c.first.has(ch)) {
        let matched: Token | null = null
        for (const t of c.tokens) {
          if (line.startsWith(t.open, i)) {
            matched = t
            break
          }
        }
        if (matched !== null) {
          if (matched.kind === Tok.Line) {
            if (matched.doc) doc = true
            break
          }
          if (matched.kind === Tok.Block) {
            // `/**/` is an empty plain block, not a doc block left open.
            if (
              matched.plainLength > 0 &&
              line.startsWith(matched.close, i + matched.plainLength)
            ) {
              i += matched.plainLength + matched.close.length
              continue
            }
            if (matched.doc) doc = true
            mode = Tok.Block
            cur = matched
            depth = 1
            i += matched.open.length
            continue
          }
          mode = Tok.Quote
          cur = matched
          if (matched.doc) strDoc = true
          else strPlain = true
          i += matched.open.length
          continue
        }
      }
      if (ch !== 32 && ch !== 9 && ch !== 13) {
        outside = true
        if (!DELIMITER_SET.has(ch)) onlyDelims = false
      }
      i++
    }
    if (mode === Tok.Quote && !cur!.multiline && !line.endsWith('\\')) mode = null
    if (strPlain) kinds[n] = LOGIC
    else if (outside) {
      if (onlyDelims) {
        kinds[n] = BOILERPLATE
        reasons[n] = REASON.delimiter
      } else kinds[n] = LOGIC
    } else kinds[n] = doc || strDoc ? DOC : COMMENT
  }
  markBoilerplate(lines, kinds, reasons, lang)
  return { kinds, reasons, scanner: 'table' }
}

function markBoilerplate(
  lines: readonly string[],
  kinds: Uint8Array,
  reasons: Uint8Array,
  lang: Language,
): void {
  // Shebang (not a Rust `#![inner_attribute]`).
  if (lines.length > 0 && lines[0]!.startsWith('#!') && !lines[0]!.startsWith('#![')) {
    kinds[0] = BOILERPLATE
    reasons[0] = REASON.shebang
  }
  // Licence header: the first comment block, when it names a licence.
  let h = 0
  while (h < lines.length && (kinds[h] === BLANK || reasons[h] === REASON.shebang)) h++
  let end = h
  while (end < lines.length && (kinds[end] === COMMENT || kinds[end] === DOC)) end++
  if (end > h && lines.slice(h, end).some((l) => LICENSE_HEADER.test(l))) {
    for (let k = h; k < end; k++) {
      kinds[k] = BOILERPLATE
      reasons[k] = REASON.license
    }
  }
  // Import statements.
  const rules = IMPORT_RULES[lang.name]
  if (rules === undefined) return
  for (let n = 0; n < lines.length; n++) {
    if (kinds[n] !== LOGIC) continue
    const s = lines[n]!.trim()
    const rule = rules.find((r) => r.start.test(s))
    if (rule === undefined) continue
    let last = -1
    for (let m = n; m < lines.length && m < n + MAX_STATEMENT_LINES; m++) {
      if (rule.end(lines[m]!, m === n)) {
        last = m
        break
      }
    }
    if (last === -1 || (rule.require && !rule.require.test(lines[last]!))) continue
    for (let m = n; m <= last; m++) {
      if (kinds[m] === LOGIC || (kinds[m] === BOILERPLATE && reasons[m] === REASON.delimiter)) {
        kinds[m] = BOILERPLATE
        reasons[m] = REASON.import
      }
    }
    n = last
  }
}

function heuristicScan(path: string, lines: readonly string[]): ScanResult {
  const classify = lineClassifier(path)
  const kinds = new Uint8Array(lines.length)
  lines.forEach((l, n) => {
    const k = classify(l)
    kinds[n] = k === 'blank' ? BLANK : k === 'comment' ? COMMENT : k === 'prose' ? DOC : LOGIC
  })
  return { kinds, reasons: new Uint8Array(lines.length), scanner: 'heuristic' }
}

/**
 * The compact form of `scanFile`, for callers that count lines rather than read them.
 *
 * @experimental
 */
export function scanKinds(path: string, text: string, opts: ScanOptions = {}): ScanResult {
  const lines = splitLines(text)
  const lang = opts.language !== undefined ? opts.language : languageOf(path, lines[0])
  if (lang === null) {
    return { ...heuristicScan(path, lines), note: 'no known language; one-line heuristic used' }
  }
  if (lang.type === 'prose') {
    const kinds = new Uint8Array(lines.length)
    const nonBlank = opts.role === 'instructions' ? LOGIC : DOC
    lines.forEach((l, n) => {
      kinds[n] = l.trim() === '' ? BLANK : nonBlank
    })
    return { kinds, reasons: new Uint8Array(lines.length), scanner: 'prose' }
  }
  try {
    return tableScan(lines, lang)
  } catch (e) {
    return {
      ...heuristicScan(path, lines),
      note: `table scanner failed (${String(e)}); one-line heuristic used`,
    }
  }
}

/**
 * The kind of every line of `text`, the content of `path`. A final newline does not start another line.
 *
 * @experimental
 */
export function scanFile(
  path: string,
  text: string,
  opts: ScanOptions = {},
): { lines: ScannedLine[]; scanner: ScannerId; note?: string } {
  const r = scanKinds(path, text, opts)
  const lines: ScannedLine[] = Array.from(r.kinds, (k, n) => {
    const reason = REASON_NAMES[r.reasons[n]!]
    return reason === undefined ? { kind: CONTENT_KINDS[k]! } : { kind: CONTENT_KINDS[k]!, reason }
  })
  return r.note === undefined
    ? { lines, scanner: r.scanner }
    : { lines, scanner: r.scanner, note: r.note }
}
