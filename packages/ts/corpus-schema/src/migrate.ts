/**
 * The `migrate` verb: move a corpus's schema files from the folders of their records into
 * `_schema/`, the layout the corpus-schema spec (packages/conformance/corpus-schema/SPEC.md) asks
 * for. `tasks/tasks.schema.md` becomes `_schema/tasks/tasks.schema.md`.
 */
import { mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, posix, resolve as resolvePath } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { split } from '@osdlc/frontmatter-lossless'
import { stringify } from 'yaml'

import {
  entries,
  hasRootFile,
  REFERENCES,
  rootName,
  SCHEMA,
  skipped,
  whyFailed,
} from './inherit.ts'
import { destinationSpan, encodePath, extractLinks, RECORD_EXTENSIONS } from './links.ts'
import { type Data, readData, withoutProse } from './validate.ts'

/** What `migrateCorpus` did to one corpus. */
export interface MigrateReport {
  /** The corpus folder, as passed to `migrateCorpus`. */
  root: string
  /** The corpus's name: the `<name>` of its root file, or its folder name when it has none. */
  name: string
  /** Each schema file moved, as corpus-relative paths. */
  moved: { from: string; to: string }[]
  /** The corpus-relative paths of the files whose links were rewritten, where they are now. */
  rewritten: string[]
  /** The schema files given `x-abstract: true`, since their type's folder held no other file. */
  abstract: string[]
  /** One line per problem, as `<file>: <field>: <message>`. */
  errors: string[]
}

/** The corpus's files, relative and with `/`. Nested corpora and `_references/` are left out. */
function listCorpus(root: string, errors: string[]): string[] {
  const files: string[] = []
  const visit = (rel: string): void => {
    let names
    try {
      names = entries(join(root, rel))
    } catch (e) {
      errors.push(`${rel === '' ? '.' : rel}: (folder): cannot read (${whyFailed(e)})`)
      return
    }
    if (rel !== '' && hasRootFile(names)) return
    for (const d of names) {
      if (skipped(d.name) || (rel === '' && d.name === REFERENCES)) continue
      const path = rel === '' ? d.name : `${rel}/${d.name}`
      if (d.isFile()) files.push(path)
      else if (d.isDirectory()) visit(path)
    }
  }
  visit('')
  return files.sort()
}

// Paths that climb out of the corpus keep their `..` parts when both sit this deep.
const BASE = '/0/1/2/3/4/5/6/7/8/9'
const relativePath = (fromFile: string, to: string): string =>
  posix.relative(posix.dirname(posix.join(BASE, fromFile)), posix.join(BASE, to))
const URL = /^[a-z][a-z0-9+.-]*:/i

/**
 * `text`, the content of the file that was at `from` and is now at `to`, with each relative link
 * rewritten to name the same file as before the move. In a schema file, only the links in its body
 * and its prose keywords are links.
 *
 * @param moves where each moved file went, by where it was.
 * @param files every file of the corpus, before the move.
 */
function relink(
  text: string,
  from: string,
  to: string,
  moves: Map<string, string>,
  files: Set<string>,
): string {
  // Each region's offset in the file. In a Markdown file the data and the body are read apart.
  const regions: [number, string][] = []
  if (extname(from) === '.md') {
    const { yaml, yamlRange, body, bodyStart } = split(text)
    if (yaml !== null) regions.push([yamlRange.start, yaml])
    regions.push([bodyStart, body])
  } else regions.push([0, text])
  const edits: { start: number; end: number; with: string }[] = []
  // A schema's links sit only in its prose. A link in another string, such as the `default` of an
  // `x-ref` field, is text a record would hold, so it stays.
  const ext = extname(from)
  const isSchema = basename(from, ext) === `${basename(posix.dirname(from))}.schema`
  const data = isSchema ? parses(text, ext) : undefined
  const edit = (start: number, end: number, replacement: string): void => {
    if (data !== undefined) {
      const after = parses(`${text.slice(0, start)}${replacement}${text.slice(end)}`, ext)
      if (after !== undefined && !isDeepStrictEqual(withoutProse(after), withoutProse(data))) return
    }
    edits.push({ start, end, with: replacement })
  }
  for (const [offset, region] of regions)
    for (const link of extractLinks(region)) {
      const t = link.target
      if (t === '' || t.startsWith('/') || URL.test(t)) continue
      const source = region.slice(link.start, link.end)
      if (link.kind === 'wiki') {
        const old = posix.normalize(posix.join(posix.dirname(from), t))
        const hit = [old, ...RECORD_EXTENSIONS.map((e) => `${old}${e}`)].find((f) => files.has(f))
        if (hit === undefined) continue
        const now = moves.get(hit) ?? hit
        if (to === from && now === hit) continue
        const path = relativePath(to, now)
        const at = source.indexOf(t)
        const start = offset + link.start + at
        edit(start, start + t.length, hit === old ? path : path.slice(0, -extname(hit).length))
        continue
      }
      const span = destinationSpan(source)
      if (span === undefined) continue
      let decoded: string
      try {
        decoded = decodeURIComponent(t)
      } catch {
        continue
      }
      const old = posix.normalize(posix.join(posix.dirname(from), decoded)).replace(/\/$/, '')
      const now = moves.get(old) ?? old
      if (to === from && now === old) continue
      const raw = source.slice(span.start, span.end)
      const angle = raw.startsWith('<')
      const hash = raw.indexOf('#')
      const fragment = hash < 0 ? '' : raw.slice(hash, angle ? -1 : undefined)
      const path = `${relativePath(to, now) || '.'}${decoded.endsWith('/') ? '/' : ''}`
      const dest = `${encodePath(path)}${fragment}`
      const start = offset + link.start
      edit(start + span.start, start + span.end, angle ? `<${dest}>` : dest)
    }
  let out = text
  for (const e of edits.sort((a, b) => b.start - a.start))
    out = `${out.slice(0, e.start)}${e.with}${out.slice(e.end)}`
  return out
}

const parses = (text: string, ext: string): Data | undefined => {
  try {
    return readData(text, ext)
  } catch {
    return undefined
  }
}

/**
 * `text`, a schema file's content, with `x-abstract: true` added at the schema root. Undefined
 * when the file does not parse or the line cannot be added without changing its other data.
 */
function addAbstract(text: string, ext: string): string | undefined {
  const data = parses(text, ext)
  if (data === undefined) return undefined
  if (data['x-abstract'] === true) return text
  const want = { ...data, 'x-abstract': true }
  const tries: string[] = []
  // `x-abstract: false` says nothing, so its value is replaced where it stands.
  if (data['x-abstract'] !== undefined)
    for (const m of text.matchAll(/(x-abstract["']?\s*:\s*)false\b/gi))
      tries.push(`${text.slice(0, m.index)}${m[1]}true${text.slice(m.index + m[0].length)}`)
  else if (ext === '.json') {
    const brace = text.indexOf('{')
    if (brace >= 0)
      tries.push(`${text.slice(0, brace + 1)}\n  "x-abstract": true,${text.slice(brace + 1)}`)
    tries.push(`${JSON.stringify(want, null, 2)}\n`)
  } else if (ext === '.yaml') {
    tries.push(
      `x-abstract: true\n${text}`,
      text.replace(/^---[ \t]*\r?\n/, (m) => `${m}x-abstract: true\n`),
      stringify(want),
    )
  } else {
    const { yaml, yamlRange } = split(text)
    if (yaml !== null)
      tries.push(
        `${text.slice(0, yamlRange.start)}x-abstract: true\n${text.slice(yamlRange.start)}`,
      )
    tries.push(
      `---\nx-abstract: true\n---\n${text === '' || text.startsWith('\n') ? '' : '\n'}${text}`,
    )
  }
  return tries.find((t) => isDeepStrictEqual(parses(t, ext), want))
}

/** Whether the folder at `abs` holds no file, at any depth. A folder that cannot be read holds one. */
function holdsNoFile(abs: string): boolean {
  try {
    return readdirSync(abs, { withFileTypes: true }).every(
      (d) => d.isDirectory() && holdsNoFile(join(abs, d.name)),
    )
  } catch {
    return false
  }
}

/**
 * Move the schema files of the corpus at `root` into `_schema/`: each
 * `<type>/<type>.schema.{md,yaml,json}` at the corpus root becomes
 * `_schema/<type>/<type>.schema.<ext>`. Relative links keep naming the same files: those a moved
 * schema file holds in its body and its prose keywords, and those any .md, .yaml or .json file of
 * the corpus holds to a moved file. A type whose folder held only its schema file loses the folder
 * and gets `x-abstract: true`.
 *
 * Nested corpora and the copies under `_references/` are not touched: migrate each corpus, then
 * run `sync`. A corpus already in the new layout is left as it is. Every problem is a line in the
 * report, and a schema file whose place in `_schema/` is taken is not moved.
 */
export function migrateCorpus(root: string): MigrateReport {
  const errors: string[] = []
  const all = listCorpus(root, errors)
  const files = new Set(all)
  const rootFile = all.find((f) => !f.includes('/') && rootName(f) !== undefined)
  const report: MigrateReport = {
    root,
    name: rootFile === undefined ? basename(resolvePath(root)) : (rootName(rootFile) as string),
    moved: [],
    rewritten: [],
    abstract: [],
    errors,
  }
  const moves = new Map<string, string>()
  for (const from of all) {
    const [name, file, ...rest] = from.split('/') as [string, string | undefined, ...string[]]
    if (file === undefined || rest.length > 0 || name === SCHEMA) continue
    if (!RECORD_EXTENSIONS.some((ext) => file === `${name}.schema${ext}`)) continue
    const to = `${SCHEMA}/${name}/${file}`
    if (files.has(to)) errors.push(`${to}: (file): already exists, so ${from} is not moved`)
    else moves.set(from, to)
  }
  if (moves.size === 0) return report

  const writes = new Map<string, string>()
  for (const from of all) {
    const to = moves.get(from) ?? from
    const ext = extname(from)
    if (!RECORD_EXTENSIONS.includes(ext)) {
      // A moved file is a schema file, so it has a record extension.
      continue
    }
    let text: string
    try {
      text = readFileSync(join(root, from), 'utf8')
    } catch (e) {
      errors.push(`${from}: (file): cannot read (${whyFailed(e)})`)
      if (to !== from) moves.delete(from)
      continue
    }
    let out = relink(text, from, to, moves, files)
    if (out !== text && parses(text, ext) !== undefined && parses(out, ext) === undefined) {
      errors.push(`${to}: (file): links not rewritten, since the file would no longer parse`)
      out = text
    }
    if (out !== text) report.rewritten.push(to)
    if (out !== text || to !== from) writes.set(to, out)
  }
  for (const [to, text] of writes)
    try {
      mkdirSync(dirname(join(root, to)), { recursive: true })
      writeFileSync(join(root, to), text)
    } catch (e) {
      errors.push(`${to}: (file): cannot write (${whyFailed(e)})`)
      for (const [from, dest] of moves) if (dest === to) moves.delete(from)
    }
  for (const [from, to] of moves) {
    try {
      rmSync(join(root, from))
      report.moved.push({ from, to })
    } catch (e) {
      errors.push(`${from}: (file): cannot remove (${whyFailed(e)})`)
    }
  }

  // The first schema file of a type is the one the validator reads.
  const firstOf = new Map<string, string>()
  for (const ext of RECORD_EXTENSIONS)
    for (const { to } of report.moved) {
      const name = to.split('/')[1] as string
      if (extname(to) === ext && !firstOf.has(name)) firstOf.set(name, to)
    }
  for (const [name, schemaFile] of firstOf) {
    const folder = join(root, name)
    if (!holdsNoFile(folder)) continue
    const text = writes.get(schemaFile) as string
    const out = addAbstract(text, extname(schemaFile))
    if (out === undefined) {
      errors.push(
        `${schemaFile}: x-abstract: not added; write x-abstract: true, since the type has no folder of records`,
      )
      continue
    }
    try {
      if (out !== text) writeFileSync(join(root, schemaFile), out)
      const empty = (abs: string): void => {
        for (const d of readdirSync(abs)) empty(join(abs, d))
        rmdirSync(abs)
      }
      empty(folder)
      report.abstract.push(schemaFile)
    } catch (e) {
      errors.push(`${schemaFile}: (file): cannot write (${whyFailed(e)})`)
    }
  }
  report.rewritten.sort()
  return report
}
