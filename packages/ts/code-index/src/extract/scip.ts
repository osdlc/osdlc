/**
 * Loads a SCIP index (`index.scip`, as scip-typescript, rust-analyzer and scip-python
 * write it) into a code index: symbols with their kind and documentation, every
 * occurrence, and for each reference the callable whose body holds it, which is what
 * the `calls` table is derived from.
 *
 * The protobuf is read by hand: SCIP's messages need only varints and length-delimited
 * fields, so a hand-written reader spares a generated-bindings dependency. Field
 * numbers follow `scip.proto` (github.com/scip-code/scip).
 */
import { readFileSync } from 'node:fs'
import type { IndexWriter, OccurrenceRow } from '../store.ts'
import { parseSymbol } from '../store.ts'

/** SCIP's `SymbolInformation.Kind` numbers, for the kinds worth naming. */
const KINDS: Record<number, string> = {
  7: 'class',
  8: 'constant',
  9: 'constructor',
  11: 'enum',
  12: 'enum-member',
  15: 'field',
  17: 'function',
  18: 'method', // getter
  21: 'interface',
  25: 'macro',
  26: 'method',
  29: 'module',
  30: 'namespace',
  37: 'parameter',
  41: 'property',
  45: 'method', // setter
  49: 'struct',
  53: 'trait',
  54: 'type',
  55: 'type',
  58: 'type-parameter',
  61: 'variable',
  66: 'method',
  70: 'method',
  72: 'method',
  76: 'method',
  80: 'method',
}

const CALLABLE = new Set(['function', 'method', 'constructor'])

/** A position in the buffer and how to read fields from it. */
class Reader {
  pos: number
  constructor(
    readonly buf: Uint8Array,
    start = 0,
    readonly end = buf.length,
  ) {
    this.pos = start
  }
  done(): boolean {
    return this.pos >= this.end
  }
  varint(): number {
    let result = 0
    let shift = 0
    for (;;) {
      const b = this.buf[this.pos++]!
      result += (b & 0x7f) * 2 ** shift
      if (b < 0x80) return result
      shift += 7
    }
  }
  /** The next field: its number, wire type, and for length-delimited a sub-range. */
  field(): { no: number; wire: number } {
    const key = this.varint()
    return { no: Math.floor(key / 8), wire: key & 7 }
  }
  bytes(): [number, number] {
    const len = this.varint()
    const start = this.pos
    this.pos += len
    return [start, start + len]
  }
  string(): string {
    const [s, e] = this.bytes()
    return DECODER.decode(this.buf.subarray(s, e))
  }
  sub(): Reader {
    const [s, e] = this.bytes()
    return new Reader(this.buf, s, e)
  }
  /** Repeated int32, packed or not. */
  int32s(wire: number, into: number[]): void {
    if (wire === 2) {
      const r = this.sub()
      while (!r.done()) into.push(toInt32(r.varint()))
    } else into.push(toInt32(this.varint()))
  }
  skip(wire: number): void {
    if (wire === 0) this.varint()
    else if (wire === 1) this.pos += 8
    else if (wire === 2) this.bytes()
    else if (wire === 5) this.pos += 4
    else throw new Error(`unsupported wire type ${wire}`)
  }
}

const DECODER = new TextDecoder()
const toInt32 = (n: number) => (n > 0x7fffffff ? n - 0x100000000 : n)

interface Range {
  line: number
  col: number
  endLine: number
  endCol: number
}

/** `[line, col, endCol]` or `[line, col, endLine, endCol]`, 0-based. */
function fromArray(a: number[]): Range | undefined {
  if (a.length === 3) return { line: a[0]!, col: a[1]!, endLine: a[0]!, endCol: a[2]! }
  if (a.length === 4) return { line: a[0]!, col: a[1]!, endLine: a[2]!, endCol: a[3]! }
  return undefined
}

function typedRange(r: Reader, multi: boolean): Range {
  const v: number[] = []
  while (!r.done()) {
    const f = r.field()
    if (f.wire === 0) v[f.no - 1] = toInt32(r.varint())
    else r.skip(f.wire)
  }
  return multi
    ? { line: v[0] ?? 0, col: v[1] ?? 0, endLine: v[2] ?? 0, endCol: v[3] ?? 0 }
    : { line: v[0] ?? 0, col: v[1] ?? 0, endLine: v[0] ?? 0, endCol: v[2] ?? 0 }
}

interface ScipOccurrence {
  symbol: string
  roles: number
  range: Range
  enclosing?: Range | undefined
}

interface ScipSymbol {
  symbol: string
  kind?: string | undefined
  displayName?: string | undefined
  documentation?: string | undefined
}

function readOccurrence(r: Reader): ScipOccurrence {
  let symbol = ''
  let roles = 0
  const range: number[] = []
  const enclosing: number[] = []
  let typed: Range | undefined
  let typedEnclosing: Range | undefined
  while (!r.done()) {
    const f = r.field()
    if (f.no === 1) r.int32s(f.wire, range)
    else if (f.no === 2 && f.wire === 2) symbol = r.string()
    else if (f.no === 3 && f.wire === 0) roles = r.varint()
    else if (f.no === 7) r.int32s(f.wire, enclosing)
    else if ((f.no === 8 || f.no === 9) && f.wire === 2) typed = typedRange(r.sub(), f.no === 9)
    else if ((f.no === 10 || f.no === 11) && f.wire === 2)
      typedEnclosing = typedRange(r.sub(), f.no === 11)
    else r.skip(f.wire)
  }
  return {
    symbol,
    roles,
    range: typed ?? fromArray(range) ?? { line: 0, col: 0, endLine: 0, endCol: 0 },
    enclosing: typedEnclosing ?? fromArray(enclosing),
  }
}

function readSymbolInfo(r: Reader): ScipSymbol {
  const out: ScipSymbol = { symbol: '' }
  const docs: string[] = []
  while (!r.done()) {
    const f = r.field()
    if (f.no === 1 && f.wire === 2) out.symbol = r.string()
    else if (f.no === 3 && f.wire === 2) docs.push(r.string())
    else if (f.no === 5 && f.wire === 0) out.kind = KINDS[r.varint()]
    else if (f.no === 6 && f.wire === 2) out.displayName = r.string()
    else r.skip(f.wire)
  }
  if (docs.length) out.documentation = docs.join('\n\n').slice(0, 2000)
  return out
}

interface ScipDocument {
  path: string
  occurrences: ScipOccurrence[]
  symbols: ScipSymbol[]
}

function readDocument(r: Reader): ScipDocument {
  const d: ScipDocument = { path: '', occurrences: [], symbols: [] }
  while (!r.done()) {
    const f = r.field()
    if (f.no === 1 && f.wire === 2) d.path = r.string()
    else if (f.no === 2 && f.wire === 2) d.occurrences.push(readOccurrence(r.sub()))
    else if (f.no === 3 && f.wire === 2) d.symbols.push(readSymbolInfo(r.sub()))
    else r.skip(f.wire)
  }
  return d
}

/**
 * Reads a whole SCIP index: its project root and documents.
 *
 * @experimental
 */
export function readScip(buf: Uint8Array): {
  projectRoot: string
  documents: ScipDocument[]
  external: ScipSymbol[]
} {
  const r = new Reader(buf)
  let projectRoot = ''
  const documents: ScipDocument[] = []
  const external: ScipSymbol[] = []
  while (!r.done()) {
    const f = r.field()
    if (f.no === 1 && f.wire === 2) {
      const m = r.sub()
      while (!m.done()) {
        const g = m.field()
        if (g.no === 3 && g.wire === 2) projectRoot = m.string()
        else m.skip(g.wire)
      }
    } else if (f.no === 2 && f.wire === 2) documents.push(readDocument(r.sub()))
    else if (f.no === 3 && f.wire === 2) external.push(readSymbolInfo(r.sub()))
    else r.skip(f.wire)
  }
  return { projectRoot, documents, external }
}

const contains = (outer: Range, l: number, c: number) =>
  (l > outer.line || (l === outer.line && c >= outer.col)) &&
  (l < outer.endLine || (l === outer.endLine && c <= outer.endCol))
const size = (r: Range) => (r.endLine - r.line) * 10_000 + (r.endCol - r.col)

/**
 * Adds one SCIP index to a writer. `docIds` maps repository paths to the documents the
 * writer already holds; `prefix` is where the SCIP project root sits in the repository
 * (an indexer run inside `packages/x` writes paths relative to it).
 *
 * @experimental
 */
export function loadScip(
  file: string,
  w: IndexWriter,
  docIds: Map<string, number>,
  prefix = '',
  /** Documents already loaded from another SCIP file, which overlapping projects share. */
  loaded: Set<number> = new Set(),
): { documents: number; symbols: number; occurrences: number } {
  const scip = readScip(readFileSync(file))
  const symbols = new Set<string>()
  let occurrences = 0
  let documents = 0
  const kindOf = new Map<string, string | undefined>()
  const upsert = (s: ScipSymbol) => {
    if (!s.symbol || s.symbol.startsWith('local ')) return
    const parsed = parseSymbol(s.symbol)
    w.upsertSymbol({
      ...parsed,
      symbol: s.symbol,
      kind: s.kind,
      displayName: s.displayName || parsed.displayName,
      documentation: s.documentation,
    })
    kindOf.set(s.symbol, s.kind)
    symbols.add(s.symbol)
  }
  for (const s of scip.external) upsert(s)
  for (const d of scip.documents) for (const s of d.symbols) upsert(s)
  const callable = (symbol: string) => {
    const k = kindOf.get(symbol)
    return k ? CALLABLE.has(k) : symbol.endsWith(').')
  }
  for (const d of scip.documents) {
    const path = prefix ? `${prefix}/${d.path}` : d.path
    const doc = docIds.get(path)
    if (doc === undefined || loaded.has(doc)) continue
    loaded.add(doc)
    documents++
    // The callables defined here, with the range of their bodies, innermost first.
    const bodies = d.occurrences
      .filter((o) => o.roles & 1 && o.enclosing && callable(o.symbol))
      .map((o) => ({ symbol: o.symbol, range: o.enclosing! }))
      .sort((a, b) => size(a.range) - size(b.range))
    const rows: OccurrenceRow[] = []
    for (const o of d.occurrences) {
      if (!o.symbol || o.symbol.startsWith('local ')) continue
      if (o.roles & 1) w.defineSymbol(o.symbol, doc, o.range.line + 1)
      const enclosing = bodies.find(
        (b) => b.symbol !== o.symbol && contains(b.range, o.range.line, o.range.col),
      )?.symbol
      rows.push({
        symbol: o.symbol,
        line: o.range.line + 1,
        col: o.range.col,
        endLine: o.range.endLine + 1,
        endCol: o.range.endCol,
        roles: o.roles,
        enclosing,
      })
      symbols.add(o.symbol)
    }
    w.addOccurrences(doc, rows)
    occurrences += rows.length
  }
  return { documents, symbols: symbols.size, occurrences }
}
