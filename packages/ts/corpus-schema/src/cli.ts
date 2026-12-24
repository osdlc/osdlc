/**
 * The corpus-schema command line, for the corpus-schema spec
 * (packages/conformance/corpus-schema/SPEC.md).
 *
 *   corpus-schema validate [--fix] [--strict] [--no-rules] <folder>...
 *   corpus-schema sync [<folder>...]
 *   corpus-schema migrate [<folder>...]
 *   corpus-schema new [--folder] [--json <data>] <corpus> <type> <id>
 *   corpus-schema types [--out <file>] <folder>
 *
 * `validate` checks every corpus at or below each folder. `sync` writes each one's `_references/`
 * copies, the folder defaulting to `.`. `migrate` moves each one's schema files into `_schema/`, the
 * folder defaulting to `.`. After a corpus passes, `validate` runs the rules of the corpora it
 * extends, unless `--no-rules`. `new` writes a record skeleton, or with `--json` the
 * record those fields fill, which must validate (`--json -` reads them from stdin). `types` writes
 * the TypeScript types of the one corpus at or below the folder to stdout or `--out`. Exits 1 on
 * any error, or with `--strict` on any warning, and 2 on bad usage.
 */
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { loadCorpus } from './load.ts'
import { migrateCorpus } from './migrate.ts'
import { runRules } from './rules.ts'
import { newRecord } from './skeleton.ts'
import { namedRoots, syncCorpus } from './sync.ts'
import { generateTypes } from './types.ts'
import { findCorpora, validateCorpus } from './validate.ts'

const USAGE =
  'usage: corpus-schema validate [--fix] [--strict] [--no-rules] <folder>...\n       corpus-schema sync [<folder>...]\n       corpus-schema migrate [<folder>...]\n       corpus-schema new [--folder] [--json <data>] <corpus> <type> <id>\n       corpus-schema types [--out <file>] <folder>\n'
const usage = (): never => {
  process.stderr.write(USAGE)
  process.exit(2)
}

const parse = () => {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        fix: { type: 'boolean' },
        strict: { type: 'boolean' },
        'no-rules': { type: 'boolean' },
        folder: { type: 'boolean' },
        json: { type: 'string' },
        out: { type: 'string' },
      },
    })
  } catch {
    return usage()
  }
}
const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch (e) {
    throw new Error(`--json: ${(e as Error).message}`)
  }
}
const parsed = parse()
const fix = parsed.values.fix === true
const strict = parsed.values.strict === true
const noRules = parsed.values['no-rules'] === true
const [verb, ...args] = parsed.positionals
const { folder, json, out } = parsed.values
if (verb === 'types') {
  if (args.length !== 1 || fix || strict || noRules || folder === true || json !== undefined)
    usage()
  const [dir] = args as [string]
  let found: string[] = []
  try {
    found = existsSync(dir) && statSync(dir).isDirectory() ? findCorpora(dir) : []
  } catch (e) {
    // An unreadable folder: findCorpora's message is one line.
    process.stderr.write(`${(e as Error).message}\n`)
    process.exit(1)
  }
  if (found.length !== 1) {
    const how = found.length === 0 ? 'no' : 'more than one'
    process.stderr.write(`${dir}: ${how} corpus root file at or below it\n`)
    process.exit(1)
  }
  const model = loadCorpus(found[0] as string, { bodies: false })
  for (const e of model.errors) process.stderr.write(`${e}\n`)
  const text = generateTypes(model)
  if (model.errors.length > 0) process.exit(1)
  try {
    if (out === undefined)
      await new Promise<void>((done, fail) =>
        process.stdout.write(text, (e) => (e ? fail(e) : done())),
      )
    else writeFileSync(out, text)
  } catch (e) {
    process.stderr.write(`${out ?? 'stdout'}: cannot write (${(e as Error).message})\n`)
    process.exit(1)
  }
  process.exit(0)
}
if (out !== undefined) usage()
if (verb === 'new') {
  if (fix || strict || noRules || args.length !== 3) usage()
  const [corpus, type, id] = args as [string, string, string]
  try {
    const text = json === '-' ? readFileSync(0, 'utf8') : json
    const values = text === undefined ? undefined : (parseJson(text) as unknown)
    if (
      values !== undefined &&
      (values === null || typeof values !== 'object' || Array.isArray(values))
    )
      throw new Error('--json: must be a JSON object')
    const file = newRecord(resolve(corpus), type, id, {
      folder: folder === true,
      ...(values === undefined ? {} : { values: values as Record<string, unknown> }),
    })
    process.stdout.write(`wrote: ${file}\n`)
    process.exitCode = 0
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`)
    process.exitCode = 1
  }
} else {
  if (folder === true || json !== undefined) usage()
  if (
    verb === 'validate'
      ? args.length === 0
      : (verb !== 'sync' && verb !== 'migrate') || fix || strict || noRules
  )
    usage()
  const dirs = args.length === 0 ? ['.'] : args

  let failed = false
  const roots = new Set<string>()
  for (const dir of dirs) {
    let found: string[] = []
    try {
      found = existsSync(dir) && statSync(dir).isDirectory() ? findCorpora(dir) : []
    } catch (e) {
      // An unreadable folder: findCorpora's message is one line.
      process.stderr.write(`${(e as Error).message}\n`)
      failed = true
      continue
    }
    if (found.length === 0) {
      process.stderr.write(
        `${dir}: no root file (<name>.corpus-schema.md, .yaml or .json) at or below it\n`,
      )
      failed = true
    }
    for (const root of found) roots.add(resolve(root))
  }

  const where = (root: string): string => relative(process.cwd(), root) || '.'

  if (verb === 'migrate') {
    for (const root of roots) {
      const report = migrateCorpus(root)
      if (roots.size > 1) process.stderr.write(`${where(root)}:\n`)
      for (const m of report.moved) process.stdout.write(`moved: ${m.from} -> ${m.to}\n`)
      for (const f of report.rewritten) process.stdout.write(`relinked: ${f}\n`)
      for (const f of report.abstract) process.stdout.write(`abstract: ${f}\n`)
      for (const e of report.errors) process.stderr.write(`${e}\n`)
      if (report.errors.length > 0) {
        failed = true
        process.stderr.write(`${report.name}: ${report.errors.length} error(s)\n`)
        continue
      }
      process.stdout.write(
        `migrated: ${report.name}: ${report.moved.length} moved, ${report.rewritten.length} relinked\n`,
      )
    }
  } else if (verb === 'sync') {
    // A corpus syncs after the corpora found here that it extends or references, so it reads their
    // fresh copies.
    const byReal = new Map([...roots].map((r) => [realpathSync(r), r]))
    const seen = new Set<string>()
    const order: string[] = []
    const visit = (real: string): void => {
      if (seen.has(real)) return
      seen.add(real)
      for (const p of namedRoots(byReal.get(real) as string)) if (byReal.has(p)) visit(p)
      order.push(real)
    }
    for (const real of byReal.keys()) visit(real)
    for (const root of order.map((r) => byReal.get(r) as string)) {
      const report = syncCorpus(root)
      if (roots.size > 1) process.stderr.write(`${where(root)}:\n`)
      for (const f of report.removed) process.stdout.write(`removed: ${f}\n`)
      for (const f of report.written) process.stdout.write(`wrote: ${f}\n`)
      for (const e of report.errors) process.stderr.write(`${e}\n`)
      if (report.errors.length > 0) {
        failed = true
        process.stderr.write(`${report.name}: ${report.errors.length} error(s)\n`)
        continue
      }
      const { name, written, removed } = report
      process.stdout.write(
        `synced: ${name}: ${written.length} written, ${removed.length} removed\n`,
      )
    }
  } else {
    const ids = new Map<string, string>()
    for (const root of roots) {
      const report = validateCorpus(root, { fix })
      if (!noRules && report.errors.length === 0) {
        const rules = await runRules(loadCorpus(root))
        report.errors.push(...rules.errors)
        report.warnings.push(...rules.warnings)
      }
      if (roots.size > 1) process.stderr.write(`${where(root)}:\n`)
      for (const f of report.fixed) process.stdout.write(`fixed: ${f}\n`)
      for (const w of report.warnings) process.stderr.write(`warning: ${w}\n`)
      for (const e of report.errors) process.stderr.write(`${e}\n`)
      let warnings = report.warnings.length
      if (report.id !== undefined) {
        const other = ids.get(report.id)
        if (other !== undefined) {
          process.stderr.write(
            `warning: ${where(root)}: id: "${report.id}" is also ${other}'s id\n`,
          )
          warnings += 1
        }
        ids.set(report.id, where(root))
      }
      if (report.errors.length > 0) {
        failed = true
        process.stderr.write(`${report.name}: ${report.errors.length} error(s)\n`)
        continue
      }
      if (strict && warnings > 0) {
        failed = true
        process.stderr.write(`${report.name}: ${warnings} warning(s), and --strict fails on them\n`)
        continue
      }
      const counts = [...report.records].map(([type, m]) => `${m.size} ${type}`).join(', ')
      process.stdout.write(`ok: ${report.name}: ${counts === '' ? 'no types' : counts}\n`)
    }
  }
  // Set the code and let stdout drain: process.exit can cut off output to a pipe.
  process.exitCode = failed ? 1 : 0
}
