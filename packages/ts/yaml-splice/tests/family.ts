// The yaml-splice conformance family's runner, shared by the test that runs
// it on the source (conformance.test.ts) and the one that runs it on the
// built package (corpus-dist.test.ts).
//
// The sections are in packages/conformance/yaml-splice/:
//
// - load_accept and load_value, imported from the YAML test suite, run through
//   `parseYaml`;
// - edit (top-level edits) and edit_path (edits by path), through `editYaml`.
//
// A case with a `skip.ts` is one this package fails today: it still runs, and
// the run reports it as stale if it passes, so the skip is removed with the
// fix. Every other case must pass. An unknown case key is a failure.
import { readFileSync } from 'node:fs'

import type * as Api from '@osdlc/yaml-splice'

const read = (url: URL): string => readFileSync(url, 'utf8')

/** Each section and its file's text. Literal paths, so the conformance checker sees which sections run here. */
export const FILES: readonly (readonly [string, string])[] = [
  [
    'load_accept',
    read(new URL('../../../conformance/yaml-splice/load_accept.json', import.meta.url)),
  ],
  [
    'load_value',
    read(new URL('../../../conformance/yaml-splice/load_value.json', import.meta.url)),
  ],
  ['edit', read(new URL('../../../conformance/yaml-splice/edit.json', import.meta.url))],
  ['edit_path', read(new URL('../../../conformance/yaml-splice/edit_path.json', import.meta.url))],
]

/** The keys a case may have. */
const CASE_KEYS = new Set(['name', 'input', 'expect', 'error', 'skip'])

/** A JSON value as read here: integers are `bigint`, and a value may be a `Map`. */
export type Json =
  null | boolean | number | bigint | string | Json[] | Map<string, Json> | { [key: string]: Json }

/** A case of a section. */
export type Case = Record<string, Json>

/** What the runner needs of the package: the source's exports or dist/'s. */
export type Package = Pick<typeof Api, 'EditError' | 'YamlLoadError' | 'editYaml' | 'parseYaml'>

/**
 * `text` parsed with every integer literal as a `bigint`, so a value an edit
 * case writes keeps its exact digits, as the Rust runner's `serde_json` reads
 * them. A path segment is turned back into a `number` by {@link caseEdits}.
 */
export function withBigInts(text: string): Json {
  return JSON.parse(text, (_key, value: unknown, context?: { source?: string }) =>
    typeof value === 'number' && context?.source !== undefined && /^-?\d+$/.test(context.source)
      ? BigInt(context.source)
      : value,
  ) as Json
}

/** The cases of `section`, from its file. */
export function casesOf(section: string): Case[] {
  const text = FILES.find(([s]) => s === section)?.[1]
  if (text === undefined) throw new Error(`unknown section ${section}`)
  const suite = withBigInts(text) as Record<string, Json>
  if (suite['family'] !== 'yaml-splice')
    throw new Error(`${section}.json is not of the yaml-splice family`)
  const sections = suite['sections'] as Record<string, { cases: Case[] }>
  const names = Object.keys(sections)
  if (names.length !== 1 || names[0] !== section) {
    throw new Error(`${section}.json holds the sections ${names.join(', ')}, not only its own`)
  }
  return (sections[section] as { cases: Case[] }).cases
}

/** A case's `input.edits`, with path segments as numbers. */
export function caseEdits(edits: Json): Api.FieldEdit[] {
  return (edits as Record<string, Record<string, Json>>[]).map((edit) => {
    const out: Record<string, Record<string, Json>> = {}
    for (const [tag, body] of Object.entries(edit)) {
      const path = body['path']
      out[tag] = Array.isArray(path)
        ? { ...body, path: path.map((s) => (typeof s === 'bigint' ? Number(s) : s)) }
        : body
    }
    return out as unknown as Api.FieldEdit
  })
}

/** An edit case's source: a string as UTF-8, or `{"hex": …}` as its bytes. */
export function sourceBytes(source: Json): Uint8Array {
  if (typeof source === 'string') return new TextEncoder().encode(source)
  const hex = (source as Record<string, Json>)['hex']
  if (typeof hex !== 'string' || hex.length % 2 !== 0)
    throw new Error('a source is a string or {"hex": …}')
  return Uint8Array.from({ length: hex.length / 2 }, (_, i) =>
    Number.parseInt(hex.slice(2 * i, 2 * i + 2), 16),
  )
}

/** An edit case's options. */
export const caseOptions = (input: Json): Api.EditOptions => ({
  caseSensitive: (input as Record<string, Json>)['caseSensitive'] === true,
})

const isNumber = (v: unknown): v is number | bigint =>
  typeof v === 'number' || typeof v === 'bigint'

/** `v`'s entries when it is a mapping: a `Map` or a plain object. */
function entriesOf(v: unknown): [string, unknown][] | undefined {
  if (v instanceof Map) return [...(v as Map<string, unknown>)]
  if (v !== null && typeof v === 'object' && !Array.isArray(v)) return Object.entries(v)
  return undefined
}

/**
 * Whether two values are equal, numbers by value (an integer and a float of
 * the same value are equal) and mappings in any order.
 */
export function sameJson(a: unknown, b: unknown): boolean {
  if (isNumber(a) && isNumber(b)) {
    if (typeof a === 'bigint' && typeof b === 'bigint') return a === b
    return Number(a) === Number(b)
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((x, i) => sameJson(x, b[i]))
    )
  }
  const ea = entriesOf(a)
  const eb = entriesOf(b)
  if (ea !== undefined || eb !== undefined) {
    if (ea === undefined || eb === undefined || ea.length !== eb.length) return false
    const mb = new Map(eb)
    return ea.every(([k, v]) => mb.has(k) && sameJson(v, mb.get(k)))
  }
  return a === b
}

/** An edit error's code as the family spells it: `AmbiguousKey` is `ambiguous_key`. */
export const errorKind = (code: string): string =>
  code.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()

const decode = (bytes: Uint8Array): string =>
  new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)

/** What `pkg` gives for `input` in `section`: the `expect`, or an error kind. */
function run(pkg: Package, section: string, input: Json): { ok: Json } | { kind: string } {
  const i = input as Record<string, Json>
  if (section === 'load_accept' || section === 'load_value') {
    try {
      const value = pkg.parseYaml(i['yaml'] as string)
      return { ok: section === 'load_accept' ? { loads: true } : { value: value as Json } }
    } catch (e) {
      if (!(e instanceof pkg.YamlLoadError)) throw e
      // The family has no kind of its own for a stream of documents.
      return { kind: e.kind === 'multiple_documents' ? 'invalid_yaml' : e.kind }
    }
  }
  try {
    const out = pkg.editYaml(
      sourceBytes(i['source'] as Json),
      caseEdits(i['edits'] as Json),
      caseOptions(input),
    )
    return { ok: { changed: out.changed, bytes: decode(out.bytes) } }
  } catch (e) {
    if (!(e instanceof pkg.EditError)) throw e
    return { kind: errorKind(e.code) }
  }
}

const show = (v: Json): string =>
  JSON.stringify(v, (_, x: unknown) => (typeof x === 'bigint' ? String(x) : x))

/** `undefined` when `pkg` gives the case's `expect` or `error`, else what went wrong. */
function check(pkg: Package, section: string, c: Case): string | undefined {
  const got = run(pkg, section, c['input'] as Json)
  const want = (c['error'] as Record<string, Json> | undefined)?.['kind']
  if (typeof want === 'string') {
    if ('kind' in got) return got.kind === want ? undefined : `error ${got.kind}, want ${want}`
    return `gave ${show(got.ok)}, want error ${want}`
  }
  if ('kind' in got) return `error ${got.kind}`
  return sameJson(got.ok, c['expect'] as Json)
    ? undefined
    : `gave ${show(got.ok)}, want ${show(c['expect'] as Json)}`
}

/** A run of every section. */
export interface FamilyRun {
  /** Cases run, by section. */
  readonly total: Record<string, number>
  /** Cases that pass, by section. */
  readonly passed: Record<string, number>
  /** Cases that fail and have no `skip.ts`. */
  readonly failures: string[]
  /** Cases that pass but have a `skip.ts`. */
  readonly stale: string[]
}

/** Runs every case of every section through `pkg`. */
export function runFamily(pkg: Package): FamilyRun {
  const total: Record<string, number> = {}
  const passed: Record<string, number> = {}
  const failures: string[] = []
  const stale: string[] = []
  for (const [section] of FILES) {
    total[section] = 0
    passed[section] = 0
    for (const c of casesOf(section)) {
      total[section] += 1
      const unknown = Object.keys(c).find((k) => !CASE_KEYS.has(k))
      if (unknown !== undefined) {
        failures.push(`  ${section}: unknown case key ${unknown}`)
        continue
      }
      const name = c['name'] as string
      const reason = (c['skip'] as Record<string, Json> | undefined)?.['ts']
      const msg = check(pkg, section, c)
      if (msg === undefined) passed[section] += 1
      if (msg === undefined && typeof reason === 'string') {
        stale.push(`  ${section} [${name}] skipped as "${reason}"`)
      } else if (msg !== undefined && reason === undefined) {
        failures.push(`  ${section} [${name}] ${msg}`)
      }
    }
  }
  return { total, passed, failures, stale }
}
