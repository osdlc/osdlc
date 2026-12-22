/**
 * Config scaffold: an annotated YAML file generated from a tool's Zod config
 * schema.
 *
 * The schema defines the config, and the annotated YAML is derived from it.
 * Every key, its default value, whether it is optional, and its `.describe()`
 * prose come from the schema. A new key, a changed default or a reworded
 * description shows up in the scaffold file with no edit, so the two cannot
 * disagree.
 *
 * The file parses to what `schema.parse({})` gives, so writing it changes no
 * behavior. It only documents the config. Two schemas cannot be written that
 * way: an object whose `.default()` value leaves out a key that has its own
 * default (zod fills that key once the object is present), and a `.default()`
 * after a transform, whose value the file's side of the schema may refuse. Optional keys with no default are
 * emitted commented out. Option `version` adds a live `version: <n>` line,
 * which a versioned loader reads and strips before the schema sees the file.
 *
 * The tool supplies the header comment (its name, how to regenerate, where the
 * prose lives) and any tool-specific notes. Nothing here names a tool. Reads
 * of Zod internals go through `./schema.ts`; `./secret.ts` also reads them.
 * The `.description` read is Zod's public getter, not an internal.
 */

import type { z } from 'zod'

import { assertKnownCategories, readConfigMeta } from './meta.ts'
import { enumValues, fieldInfo, kindOf, outerDefault, shapeOf, unwrapSchema } from './schema.ts'
import { isPlainObject } from './value.ts'

const WRAP_COL = 78

/**
 * Options for scaffolding a commented starter config file from a schema.
 * @experimental
 */
export interface ScaffoldOptions {
  /**
   * Extra commented lines to append directly under a leaf key, keyed by that
   * key's name (e.g. `{ docs_site: ["see also: ..."] }` renders each as a
   * `# see also: ...` suggestion under `docs_site:`). A record-valued key also
   * takes entries keyed `<key>.<name>` (`hooks.build`), also when the record
   * itself is commented out: each renders under the record as
   * `#   <name>: detected — uncomment any to use:`, followed by its lines, in
   * the order the keys appear. A tool uses this to offer values it detected.
   */
  extraCommentsByKey?: Record<string, string[]>
  /**
   * Verbatim comment lines (each already starting `#`, without indent) to
   * render under a record-valued key, before its `<key>.<name>` entries. A
   * tool uses this to show an example of the record's entries.
   */
  recordNotes?: Record<string, string[]>
  /**
   * The file's format version, written as a live `version: <n>` line under the
   * header. Pass a versioned handle's `currentVersion`, so a new file reads
   * as current and no migration runs on it. `null` or absent writes no line
   * (an unversioned file).
   */
  version?: number | null
}

/**
 * The `version` lines a new file opens with, under its header: none for an
 * unversioned file. Throws on a version that is not an integer of at least 1,
 * which the loader would reject.
 */
function versionLines(version: number | null | undefined): string[] {
  if (version === null || version === undefined) return []
  if (!Number.isInteger(version) || version < 1) {
    throw new Error(`version must be an integer of at least 1, got ${version}`)
  }
  return [`version: ${version}`, '']
}

/** Render a scalar/array/map default as its YAML value token. */
function renderValue(v: unknown): string {
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  if (typeof v === 'number') return String(v)
  if (Array.isArray(v)) {
    if (v.length === 0) return '[]'
    return '[' + v.map((e) => renderValue(e)).join(', ') + ']'
  }
  if (typeof v === 'string') return renderScalarString(v)
  // A record leaf (`z.record(…)`, e.g. `paths:`) reaches here with a
  // plain-object default. The `String(v)` fallback would render it as
  // `[object Object]`, which YAML reads back as a sequence. Render a flow map.
  if (v !== null && typeof v === 'object') {
    const entries = Object.entries(v as Record<string, unknown>)
    if (entries.length === 0) return '{}'
    const pairs = entries.map(([k, e]) => `${renderScalarString(k)}: ${renderValue(e)}`)
    return '{ ' + pairs.join(', ') + ' }'
  }
  // undefined should not reach a leaf. Handle it anyway.
  return v === null ? 'null' : String(v)
}

/**
 * Quote a YAML string only when bare would be ambiguous. One with a line break
 * or another control character is double-quoted, the only style that keeps it.
 *
 * @experimental
 */
function renderScalarString(s: string): string {
  if (/[^\P{Cc}\t]|[\u2028\u2029\ufeff]/u.test(s)) {
    // JSON's escapes are YAML's. It leaves the later control characters bare, so escape those too.
    return JSON.stringify(s).replace(
      /\p{Cc}|[\u2028\u2029\ufeff]/gu,
      (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
    )
  }
  const needsQuote =
    s === '' ||
    s !== s.trim() ||
    /^(true|false|null|~|-|\+|\.|\?|\d)/i.test(s) ||
    /[:#{}\[\]&*!|>'"%@,`]/.test(s)
  return needsQuote ? `'${s.replace(/'/g, "''")}'` : s
}

/** A schema key as YAML: bare when it is a word YAML reads as text, otherwise by {@link renderScalarString}. */
function renderKey(key: string): string {
  return /^[a-z_][\w.-]*$/i.test(key) && !/^(null|true|false)$/i.test(key)
    ? key
    : renderScalarString(key)
}

/**
 * Wrap `text` into `<indent># <chunk>` comment lines at WRAP_COL, breaking on spaces.
 *
 * @experimental
 */
function commentLines(text: string, indent: string): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ')
  const out: string[] = []
  let cur = ''
  for (const w of words) {
    const candidate = cur === '' ? w : `${cur} ${w}`
    if ((indent + '# ' + candidate).length > WRAP_COL && cur !== '') {
      out.push(`${indent}# ${cur}`)
      cur = w
    } else {
      cur = candidate
    }
  }
  if (cur !== '') out.push(`${indent}# ${cur}`)
  return out
}

/**
 * What an enclosing object's default gives its keys. `runsInner` is true when
 * zod still parses `value` with the object's schema (`.prefault()`), so a key
 * it lacks takes its own default; a `.default()` value is final, so a key it
 * lacks stays unset. Both hold the value as the file would, before a transform.
 */
interface GivenDefaults {
  value: Record<string, unknown>
  runsInner: boolean
}

/** The {@link GivenDefaults} an object field's own wrappers set, or undefined when none does. */
function objectDefault(sub: z.ZodTypeAny): GivenDefaults | undefined {
  const outer = outerDefault(sub)
  return outer !== null && isPlainObject(outer.value)
    ? { value: outer.value, runsInner: outer.runsInner }
    : undefined
}

/**
 * Render `shape`'s keys. `defaults`, when given, is what the enclosing object's
 * default gives them: a key it holds renders that value, whatever the key's own
 * schema default. A key it lacks renders commented out, unless `runsInner` says
 * the key's own default applies.
 */
function renderShape(
  shape: Record<string, z.ZodTypeAny>,
  indent: string,
  lines: string[],
  opts: ScaffoldOptions,
  topLevel: boolean,
  defaults?: GivenDefaults,
): void {
  let first = true
  for (const [key, sub] of Object.entries(shape)) {
    if (topLevel && !first) lines.push('')
    first = false

    const desc = String((sub as { description?: unknown }).description ?? '').trim()
    if (desc !== '') lines.push(...commentLines(desc, indent))

    const kind = kindOf(sub)
    // Optional with no default (e.g. a reserved section): the all-defaults
    // object has no such key, so the section renders commented out. An
    // uncommented `key: {}` would parse back as `{}`, not absent.
    const holds = defaults !== undefined && Object.hasOwn(defaults.value, key)
    const given = holds || (defaults !== undefined && !defaults.runsInner) ? defaults : undefined
    const unfield =
      given === undefined
        ? fieldInfo(sub)
        : { optional: true, defaultValue: holds ? given.value[key] : undefined }
    const name = renderKey(key)
    const absent = unfield.optional && unfield.defaultValue === undefined
    if (kind === 'object') {
      const subLines: string[] = []
      const childDefaults =
        given === undefined
          ? objectDefault(sub)
          : isPlainObject(unfield.defaultValue)
            ? { value: unfield.defaultValue, runsInner: given.runsInner }
            : undefined
      renderShape(shapeOf(unwrapSchema(sub)), indent + '  ', subLines, opts, false, childDefaults)
      if (absent) {
        lines.push(`${indent}# ${name}:`)
        lines.push(...commentOutLines(subLines))
        continue
      }
      // When every field in the object is optional with no default (or the
      // object has no fields), the body is comment lines only. A bare `key:`
      // with only comments beneath it parses back as `null`, not `{}`. So
      // write `key: {}` to keep the round trip, with the comments below it.
      const hasContent = subLines.some((l) => {
        const t = l.trim()
        return t !== '' && !t.startsWith('#')
      })
      lines.push(hasContent ? `${indent}${name}:` : `${indent}${name}: {}`)
      lines.push(...subLines)
      continue
    }

    if (kind === 'record') {
      lines.push(
        absent
          ? `${indent}# ${name}:`
          : `${indent}${name}: ${renderValue(unfield.defaultValue ?? {})}`,
      )
      for (const note of opts.recordNotes?.[key] ?? []) lines.push(`${indent}${note}`)
      const entryPrefix = `${key}.`
      for (const [extraKey, extra] of Object.entries(opts.extraCommentsByKey ?? {})) {
        if (extraKey.startsWith(entryPrefix)) {
          if (extra.length === 0) continue
          lines.push(
            `${indent}#   ${extraKey.slice(entryPrefix.length)}: detected — uncomment any to use:`,
          )
          for (const line of extra) lines.push(`${indent}#     - ${line}`)
        }
      }
      for (const line of opts.extraCommentsByKey?.[key] ?? []) lines.push(`${indent}# ${line}`)
      continue
    }

    const choices = enumValues(sub)
    if (choices) lines.push(`${indent}# one of: ${choices.join(' | ')}`)

    if (unfield.defaultValue !== undefined) {
      lines.push(`${indent}${name}: ${renderValue(unfield.defaultValue)}`)
    } else {
      // Optional with no default: show it commented out, so a reader finds the key.
      lines.push(`${indent}# ${name}:`)
    }

    const extra = opts.extraCommentsByKey?.[key]
    if (extra && extra.length > 0) {
      for (const line of extra) lines.push(`${indent}# ${line}`)
    }
  }
}

/**
 * The fully annotated file for a fresh project: `header` lines, then every key
 * at its schema default with its description as a comment.
 * @experimental
 */
export function scaffoldYaml(
  schema: z.ZodTypeAny,
  header: readonly string[],
  opts: ScaffoldOptions = {},
): string {
  const lines: string[] = [...header, '', ...versionLines(opts.version)]
  renderShape(shapeOf(unwrapSchema(schema)), '', lines, opts, true)
  return lines.join('\n') + '\n'
}

/**
 * Comment out every non-blank line of a rendered scaffold body, preserving indentation.
 *
 * @experimental
 */
function commentOutLines(lines: string[]): string[] {
  return lines.map((line) => {
    if (line.trim() === '') return line
    const indent = /^\s*/.exec(line)?.[0] ?? ''
    const rest = line.slice(indent.length)
    return rest.startsWith('#') ? line : `${indent}# ${rest}`
  })
}

/**
 * A commented override template: the same output as {@link scaffoldYaml} with
 * every key commented out, under `header` (and the live `version` line, when
 * given). It is for the gitignored overlay
 * file, where a key overrides the committed file once uncommented. Maps merge
 * recursively, and lists and scalars replace (see `deepMergeConfig`).
 * @experimental
 */
export function scaffoldLocalYaml(
  schema: z.ZodTypeAny,
  header: readonly string[],
  opts: ScaffoldOptions = {},
): string {
  const body: string[] = []
  renderShape(shapeOf(unwrapSchema(schema)), '', body, opts, true)
  const head = [...header, '', ...versionLines(opts.version)]
  return head.join('\n') + '\n' + commentOutLines(body).join('\n') + '\n'
}

/**
 * Input to {@link starterYaml}.
 *
 * @experimental
 */
export interface StarterOptions {
  /** The commented header lines the file opens with. */
  header: readonly string[]
  /**
   * The tool's categories, in banner order. Every key's category must be one
   * of them (a vocabulary's `spec.categories`, `./vocabulary.ts`).
   */
  categories: readonly string[]
  /**
   * Record-valued keys to set live, by key then entry name:
   * `{ workflows: { check: ['just ci'] } }`. Empty lists are dropped. A key with
   * none left renders commented out like every other section.
   */
  live?: Record<string, Record<string, string[]>>
  /** Notes and detected entries for the commented skeletons, as for {@link scaffoldYaml}. */
  scaffold?: ScaffoldOptions
  /** The live `version` line under the header, as {@link ScaffoldOptions.version}. */
  version?: number | null
}

/**
 * The starter file written for a fresh project. The `live` entries are set
 * under their keys. Every other top-level key is commented out: its schema
 * description, then its default block. Keys are grouped under a banner per
 * meta `category`. {@link scaffoldYaml} writes every key uncommented at its
 * default. The starter's only uncommented values are the `live` ones, so it
 * parses to the all-defaults object plus those entries.
 * @experimental
 */
export function starterYaml(schema: z.ZodTypeAny, opts: StarterOptions): string {
  const shape = shapeOf(unwrapSchema(schema))
  const metas = readConfigMeta(shape)
  assertKnownCategories(metas, opts.categories)
  const live = Object.fromEntries(
    Object.entries(opts.live ?? {})
      .map(([key, entries]) => [
        key,
        Object.fromEntries(Object.entries(entries).filter(([, list]) => list.length > 0)),
      ])
      .filter(([, entries]) => Object.keys(entries as object).length > 0),
  ) as Record<string, Record<string, string[]>>
  const lines: string[] = [...opts.header]
  const version = versionLines(opts.version)
  if (version.length > 0) lines.push('', version[0]!)
  for (const category of opts.categories) {
    const keys = Object.keys(shape).filter((k) => metas[k]!.category === category)
    if (keys.length === 0) continue
    lines.push('', `# ── ${category} ${'─'.repeat(Math.max(0, WRAP_COL - category.length - 6))}`)
    for (const key of keys) {
      const sub = shape[key]!
      lines.push('')
      const entries = live[key]
      if (entries !== undefined) {
        const desc = String(sub.description ?? '').trim()
        if (desc !== '') lines.push(...commentLines(desc, ''))
        lines.push(`${renderKey(key)}:`)
        for (const [name, list] of Object.entries(entries)) {
          lines.push(`  ${renderScalarString(name)}:`)
          for (const v of list) lines.push(`    - ${renderScalarString(v)}`)
        }
        continue
      }
      const body: string[] = []
      renderShape({ [key]: sub }, '', body, opts.scaffold ?? {}, true)
      lines.push(...commentOutLines(body))
    }
  }
  return lines.join('\n') + '\n'
}
