/**
 * The emitter for the bytes an edit writes: what `stringify` of the npm `yaml`
 * package, version 2, writes at line width 0, with departures the Rust crate's
 * `render.rs` makes too. Two are there so a value read back is the value
 * written: a string that starts with U+FEFF is double quoted, and U+FEFF inside
 * a double-quoted string is escaped. The third is a known gap in the family's
 * SPEC.md: whether a double-quoted string is long enough to break at its line
 * breaks counts code points, where `yaml` counts UTF-16 units.
 *
 * It is a port of `render.rs`, not a call into `yaml`'s own `stringify`: the
 * splice renders a value under a key or item it already has, at a column it
 * chooses, and needs the same bytes from both implementations of the family.
 * Line width 0 turns folding off, so no fold logic is ported.
 */
import { plainIsNonString } from './resolve.ts'
import { type YamlValue, floatText, isCollection, isEmptyCollection } from './value.ts'

interface Ctx {
  readonly indent: string
  readonly implicitKey: boolean
  readonly inFlow: boolean
}

/** `indent`: spaces per level. */
const STEP = '  '

/** `doubleQuotedMinMultiLineLength`. */
const MIN_MULTI = 40

/** A value as `YAML.stringify(value, { lineWidth: 0 })` writes it, final line break included. */
export function renderValue(value: YamlValue): string {
  return stringify(value, { indent: '', implicitKey: false, inFlow: false }) + '\n'
}

/**
 * Everything that follows a key's `:` for a `Set` or an append, the separator
 * included, with the value indented one level under a key at `keyIndent`. A
 * scalar renders as `" v"` and stays on the key's line; a non-empty
 * collection renders as `"\n  - v"` and moves to the next.
 */
export function assignment(value: YamlValue, keyIndent: string): string {
  const rendered = renderValue(new Map([['k', value]]))
  let body = rendered.startsWith('k:') ? rendered.slice(2) : rendered
  // Only the final line break is the emitter's: more are the content of a
  // keep-chomped (`|+`) scalar.
  if (body.endsWith('\n')) body = body.slice(0, -1)
  if (!body.startsWith('\n')) {
    const raw = body.startsWith(' ') ? body.slice(1) : body
    if (keyIndent === '') return ` ${raw}`
    // A multi-line scalar was rendered from column 0, so each continuation
    // line gets the key's indent too.
    return (
      ' ' +
      raw
        .split('\n')
        .map((line, i) => (i > 0 && line !== '' ? keyIndent + line : line))
        .join('\n')
    )
  }
  let out = ''
  for (const line of body.slice(1).split('\n')) {
    out += '\n'
    if (line !== '') out += keyIndent + line
  }
  return out
}

/**
 * A value in flow style, as written inside `{...}` or `[...]`: on one line, but
 * for a long string with a line break in it. That is written over several lines
 * from column 0, which the check of the result refuses (`InvalidResult`), a
 * known gap in the family's SPEC.md.
 */
export const flowText = (value: YamlValue): string => flow(value, flowCtx(false))

/** A key in flow style: quoted where a flow context needs it. */
export const flowKey = (key: string): string => stringifyString(key, flowCtx(true))

/**
 * A key's token alone, quoted where the emitter would quote it, for an
 * appended entry or a `Rename`: `key: null` rendered, cut at the last `:`.
 */
export function keyToken(key: string): string {
  const rendered = renderValue(new Map([[key, null]]))
  const colon = rendered.lastIndexOf(':')
  return colon < 0 ? rendered : rendered.slice(0, colon)
}

const flowCtx = (implicitKey: boolean): Ctx => ({ indent: '', implicitKey, inFlow: true })

function flow(value: YamlValue, ctx: Ctx): string {
  if (Array.isArray(value)) return `[${value.map((v) => flow(v, ctx)).join(', ')}]`
  if (value instanceof Map) {
    return `{${[...value].map(([k, v]) => `${flowKey(k)}: ${flow(v, ctx)}`).join(', ')}}`
  }
  if (typeof value === 'string' && value.includes('\n')) return doubleQuoted(value, ctx)
  return stringify(value, ctx)
}

function stringify(value: YamlValue, ctx: Ctx): string {
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'number') return floatText(value)
  if (typeof value === 'string') return stringifyString(value, ctx)
  if (Array.isArray(value)) return stringifySeq(value, ctx)
  return stringifyMap(value, ctx)
}

// --- collections ---------------------------------------------------------------

function stringifyMap(map: Map<string, YamlValue>, ctx: Ctx): string {
  if (map.size === 0) return '{}'
  // A block map's items sit at the map's own indent; the extra level is on
  // the value side, in stringifyPair.
  return joinBlockLines(
    [...map].map(([k, v]) => stringifyPair(k, v, ctx)),
    ctx.indent,
  )
}

function stringifySeq(items: YamlValue[], ctx: Ctx): string {
  if (items.length === 0) return '[]'
  const itemCtx: Ctx = { indent: ctx.indent + STEP, implicitKey: false, inFlow: false }
  return joinBlockLines(
    items.map((item) => `- ${stringify(item, itemCtx)}`),
    ctx.indent,
  )
}

/** The first line bare, the rest after the collection's indent; an empty line gets none. */
function joinBlockLines(lines: string[], indent: string): string {
  return lines
    .map((line, i) => (i === 0 ? line : line === '' ? '\n' : `\n${indent}${line}`))
    .join('')
}

function stringifyPair(key: string, value: YamlValue, ctx: Ctx): string {
  const childIndent = ctx.indent + STEP
  const keyStr = stringifyString(key, {
    indent: childIndent,
    implicitKey: true,
    inFlow: ctx.inFlow,
  })
  // `stringifyPair`'s own escape hatch: a key over 1024 characters is explicit.
  const explicitKey = !ctx.inFlow && keyStr.length > 1024
  const head = explicitKey ? `? ${keyStr}\n${ctx.indent}:` : `${keyStr}:`
  const valueStr = stringify(value, { indent: childIndent, implicitKey: false, inFlow: ctx.inFlow })
  let ws: string
  if (isCollection(value)) {
    // An empty collection is flow (`{}`, `[]`), so it stays on the key's line.
    ws = valueStr.includes('\n') || !isEmptyCollection(value) ? `\n${childIndent}` : ' '
  } else {
    ws = valueStr === '' || valueStr.startsWith('\n') ? '' : ' '
  }
  return head + ws + valueStr
}

// --- strings ---------------------------------------------------------------------

/** Control characters force double quotes (`stringifyString`'s first branch). */
// oxlint-disable-next-line no-control-regex
const FORCES_DOUBLE = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/

function stringifyString(value: string, ctx: Ctx): string {
  // A departure from `yaml@2`, which writes such a string plain: at the start
  // of a document a leading U+FEFF reads back as a byte-order mark and is
  // dropped.
  if (FORCES_DOUBLE.test(value) || value.startsWith('\ufeff')) return doubleQuoted(value, ctx)
  return plainString(value, ctx)
}

function containsDocumentMarker(s: string): boolean {
  return s.split('\n').some((l) => l.startsWith('%') || l.startsWith('---') || l.startsWith('...'))
}

/** `plainString`'s reject expression. */
const PLAIN_DISALLOWED =
  /^[\n\t ,[\]{}#&*!|>'"%@`]|^[?-]$|^[?-][ \t]|[\n:][ \t]|[ \t]\n|[\n\t ]#|[\n\t :]$/

function plainString(value: string, ctx: Ctx): string {
  if (ctx.implicitKey && value.includes('\n')) return quoted(value, ctx)
  if (ctx.inFlow && /[[\]{},]/.test(value)) return quoted(value, ctx)
  if (PLAIN_DISALLOWED.test(value)) {
    return ctx.implicitKey || ctx.inFlow || !value.includes('\n')
      ? quoted(value, ctx)
      : blockString(value, ctx)
  }
  // Where allowed, a multi-line string is a block scalar.
  if (!ctx.implicitKey && !ctx.inFlow && value.includes('\n')) return blockString(value, ctx)
  if (containsDocumentMarker(value)) {
    if (ctx.indent === '') return blockString(value, ctx)
    if (ctx.implicitKey && ctx.indent === STEP) return quoted(value, ctx)
  }
  const str = replaceNewlineRuns(value, `\n${ctx.indent}`)
  if (plainIsNonString(str)) return quoted(value, ctx)
  return str
}

/** `value.replace(/\n+/g, '$&' + suffix)`. */
const replaceNewlineRuns = (value: string, suffix: string): string =>
  value.replace(/\n+/g, (run) => run + suffix)

function quoted(value: string, ctx: Ctx): string {
  // `singleQuote` is unset: single quotes only for a `"` and no `'`.
  return value.includes('"') && !value.includes("'")
    ? singleQuoted(value, ctx)
    : doubleQuoted(value, ctx)
}

function singleQuoted(value: string, ctx: Ctx): string {
  // A single-quoted scalar cannot carry whitespace next to a line break.
  if ((ctx.implicitKey && value.includes('\n')) || /[ \t]\n|\n[ \t]/.test(value)) {
    return doubleQuoted(value, ctx)
  }
  const indent = ctx.indent === '' && containsDocumentMarker(value) ? STEP : ctx.indent
  return `'${replaceNewlineRuns(value.replace(/'/g, "''"), `\n${indent}`)}'`
}

/** `JSON.stringify` of a string, then `yaml@2`'s escape rewrites. */
function doubleQuoted(value: string, ctx: Ctx): string {
  const json = jsonString(value)
  const indent = ctx.indent === '' && containsDocumentMarker(value) ? STEP : ctx.indent
  // Code points, as the crate counts them.
  const j = Array.from(json)
  const at = (k: number): string | undefined => j[k]
  const slice = (a: number, b: number): string => j.slice(a, b).join('')
  let out = ''
  let start = 0
  for (let i = 0; i < j.length; i++) {
    let ch = j[i] as string
    // A space before a line break is escaped so it is not folded away.
    if (ch === ' ' && at(i + 1) === '\\' && at(i + 2) === 'n') {
      out += slice(start, i) + '\\ '
      i += 1
      start = i
      ch = '\\'
    }
    if (ch !== '\\') continue
    const next = at(i + 1)
    if (next === 'u') {
      out += slice(start, i)
      const code = slice(i + 2, i + 6)
      const short = SHORT_ESCAPES[code]
      if (short !== undefined) out += short
      else if (code.startsWith('00')) out += '\\x' + code.slice(2)
      else out += slice(i, i + 6)
      i += 5
      start = i + 1
    } else if (next === 'n') {
      if (ctx.implicitKey || at(i + 2) === '"' || j.length < MIN_MULTI) {
        i += 1
      } else {
        out += slice(start, i) + '\n\n'
        while (at(i + 2) === '\\' && at(i + 3) === 'n' && at(i + 4) !== '"') {
          out += '\n'
          i += 2
        }
        out += indent
        if (at(i + 2) === ' ') out += '\\'
        i += 1
        start = i + 1
      }
    } else {
      i += 1
    }
  }
  return start > 0 ? out + slice(start, j.length) : json
}

const SHORT_ESCAPES: Readonly<Record<string, string>> = {
  '0000': '\\0',
  '0007': '\\a',
  '000b': '\\v',
  '001b': '\\e',
  '0085': '\\N',
  '00a0': '\\_',
  '2028': '\\L',
  '2029': '\\P',
}

/** The part of `JSON.stringify` that applies to a string, and U+FEFF escaped. */
function jsonString(value: string): string {
  let out = '"'
  for (const c of value) {
    switch (c) {
      case '"':
        out += '\\"'
        break
      case '\\':
        out += '\\\\'
        break
      case '\b':
        out += '\\b'
        break
      case '\f':
        out += '\\f'
        break
      case '\n':
        out += '\\n'
        break
      case '\r':
        out += '\\r'
        break
      case '\t':
        out += '\\t'
        break
      // Not `JSON.stringify`: YAML allows no byte-order mark inside a scalar.
      case '\ufeff':
        out += '\\ufeff'
        break
      default: {
        const code = c.codePointAt(0) as number
        out += code < 0x20 ? '\\u' + code.toString(16).padStart(4, '0') : c
      }
    }
  }
  return out + '"'
}

function blockString(value: string, ctx: Ctx): string {
  // A block cannot end in whitespace unless its last line has content.
  const lastNl = value.lastIndexOf('\n')
  if (lastNl >= 0) {
    const tail = value.slice(lastNl + 1)
    if (tail !== '' && /^[ \t]+$/.test(tail)) return quoted(value, ctx)
  }
  const indent = ctx.indent === '' && containsDocumentMarker(value) ? STEP : ctx.indent
  if (value === '') return '|\n'

  const chars = Array.from(value)
  // The chomping indicator, from the whitespace at the end.
  let endStart = chars.length
  while (endStart > 0 && ['\n', '\t', ' '].includes(chars[endStart - 1] as string)) endStart--
  let end = chars.slice(endStart).join('')
  const endNl = end.indexOf('\n')
  let chomp: string
  if (endNl < 0) chomp = '-'
  else chomp = end.length === chars.length || endNl !== end.length - 1 ? '+' : ''

  let body = chars
  if (end !== '') {
    body = chars.slice(0, chars.length - end.length)
    if (end.endsWith('\n')) end = end.slice(0, -1)
    end = indentInnerNewlineRuns(end, indent)
  }

  // The indentation indicator, from the whitespace at the start.
  let startWithSpace = false
  let startEnd = 0
  let startNl = -1
  while (startEnd < body.length) {
    const ch = body[startEnd]
    if (ch === ' ') startWithSpace = true
    else if (ch === '\n') startNl = startEnd
    else break
    startEnd++
  }
  const take = startNl < startEnd ? startNl + 1 : startEnd
  let start = body.slice(0, take).join('')
  if (start !== '') {
    body = body.slice(take)
    start = replaceNewlineRuns(start, indent)
  }
  const header = (startWithSpace ? (indent === '' ? '1' : '2') : '') + chomp
  return `|${header}\n${indent}${start}${replaceNewlineRuns(body.join(''), indent)}${end}`
}

/** `blockEndNewlines`: indent after each run of line breaks that is not at the end. */
function indentInnerNewlineRuns(s: string, indent: string): string {
  return s.replace(/\n+/g, (run, offset: number) =>
    offset + run.length < s.length ? run + indent : run,
  )
}
