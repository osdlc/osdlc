/**
 * The machine config file. It holds values that describe this machine, not a
 * project.
 *
 * The project file is committed, so it is the wrong place for a path like
 * `~/Developer` that only means something on one laptop. The machine file
 * lives in the tool's standalone config home (`<config>/<tool>/config.yaml`),
 * or in an app's directory under it (`<config>/<tool>/<app>/config.yaml`) for a
 * tool that shares a family root. It is never committed and holds only
 * machine-specific keys.
 *
 * A Standard Schema validator defines the file, and every key has a default.
 * The loader never throws. `loadWithIssues()` reports what it dropped. The result is
 * memoised per path. The path is computed on each call, so a test or a one-off
 * run can move the file with an environment variable and not write into the
 * developer's real config home. The YAML is read by the same rules as a
 * project file (`parseYamlText` in `./loader.ts`), so the Rust crate reads it
 * the same way.
 */

import { isUtf8 } from 'node:buffer'
import { copyFileSync, existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { atomicWrite, etag, WriteConflictError, writeCas } from '@osdlc/etag-write'

import { rewriteMigrated } from './edit.ts'
import { followLinks } from './links.ts'
import { parseYamlText } from './loader.ts'
import {
  configVersionOf,
  currentConfigVersion,
  migrateConfigRaw,
  type ConfigMigration,
  type MigrationWarning,
} from './migrate.ts'
import { isZodSchema, validateStandard, type StandardSchemaV1 } from './standard.ts'
import { stripUnknownKeys } from './unknown-keys.ts'
import { isPlainObject } from './value.ts'
import { envStem, systemDirs, type TieredDirs, type VendorDirs } from './dirs.ts'

/**
 * Options for describing a tool's machine file: the tool name, its schema, and where it lives.
 * @experimental
 */
export interface MachineConfigFileOptions<S extends StandardSchemaV1> {
  /** The tool's standalone name: the directory segment under the config home. */
  tool: string
  /**
   * One app's directory under {@link tool}'s: the file is then
   * `<config>/<tool>/<app>/<fileName>`. For a tool that keeps its files under
   * a family root, such as `tool: 'osdlc', app: 'pr-update'`. It changes only
   * the directory, not the default {@link env}. A value that is not a single
   * path segment throws `TieredDirsError` (`INVALID_KEY`) from
   * {@link MachineConfigFile.path}, as a bad `tool` does. Default none.
   */
  app?: string
  /**
   * Every key with a default; the loader parses `{}` to get the defaults.
   * Unknown keys are reported only for a zod schema whose objects are all
   * `.strict()`; another validator drops the whole top-level section an
   * unknown key sits in, as `invalid`.
   */
  schema: S
  /**
   * Env var that relocates the file. Default `<STEM>_MACHINE_CONFIG`, with
   * the stem from {@link tool}. A tool under a family root passes its own,
   * such as `PR_UPDATE_MACHINE_CONFIG`, because the default would be shared
   * by every tool in the family.
   */
  env?: string
  /** The file's name inside the tool's config dir, or the app's. Default `config.yaml`. */
  fileName?: string
  /**
   * The file itself, for a tool that has its path already, such as from
   * `--config <file>`. {@link app}, {@link env}, {@link fileName},
   * {@link vendorDirs} and {@link dirs} then have no say in where it is.
   */
  path?: string
  /** Whose config home the file lives in: the vendor and its override variables. */
  vendorDirs: VendorDirs
  /** Resolve the directories per call instead: tests inject a rooted one. */
  dirs?: () => TieredDirs
  /**
   * Ordered steps from older file versions to the current one, run on the raw
   * document before validation ({@link defineMigrations} builds them from
   * declarative moves). The schema should declare an optional integer
   * `version`. Default none: every file is version 1.
   */
  migrations?: readonly ConfigMigration[]
}

/**
 * The codes a machine file load can report an issue under.
 * @experimental
 */
export const MACHINE_CONFIG_ISSUE_CODES = [
  'unknown_key',
  'invalid',
  'unreadable',
  'yaml',
  'not_mapping',
  'newer_version',
] as const

/**
 * One thing the loader dropped. `path` is the key path inside the file; `[]` for the whole file.
 *
 * @experimental
 */
export interface MachineConfigIssue {
  path: string[]
  code: (typeof MACHINE_CONFIG_ISSUE_CODES)[number]
  message: string
}

/**
 * The result of loading a machine file: the value and any issues found.
 * @experimental
 */
export interface MachineConfigLoad<T> {
  value: T
  issues: MachineConfigIssue[]
}

/**
 * What {@link MachineConfigFile.migrate} did. `applied` lists the version each step produced.
 *
 * `text` is the file as the migration rewrites it, `null` when no step
 * applied. `rewrite` says how it was made: `edited` when only the values
 * that changed were edited, so every comment outside them is kept;
 * `reserialized` when the change could not be made as edits and the whole
 * document was rendered again, which drops its comments; `null` when no step
 * applied.
 *
 * @experimental
 */
export interface MachineMigrateResult {
  path: string
  from: number
  to: number
  applied: number[]
  written: boolean
  warnings: MigrationWarning[]
  rewrite: 'edited' | 'reserialized' | null
  text: string | null
}

/**
 * Options for {@link MachineConfigFile.write}.
 *
 * @experimental
 */
export interface MachineWriteOptions {
  /**
   * The etag of the file as the caller read it ({@link MachineConfigFile.read}),
   * or `null` when it read no file. The write is then a compare-and-swap: it
   * throws `WriteConflictError` from `@osdlc/etag-write`, and writes nothing,
   * when the file changed since. Leave it out to replace the file whatever is
   * on disk.
   */
  etag?: string | null
}

/**
 * A handle on a tool's machine file: its path, load, write and migrate.
 * @experimental
 */
export interface MachineConfigFile<S extends StandardSchemaV1> {
  readonly tool: string
  readonly schema: S
  /** The env var that relocates the file (tests, one-off runs). */
  readonly env: string
  /**
   * `<config-home>/<tool>/<fileName>` (default `config.yaml`), or
   * `<config-home>/<tool>/<app>/<fileName>` given an `app`, unless {@link env}
   * says otherwise. The `path` option, when given, whatever {@link env} says.
   */
  path(): string
  /**
   * The file, all defaults filled. An unknown key is dropped; an invalid
   * section takes its default. A missing or unreadable file, a YAML error, a
   * non-mapping document and a migration step that throws give the defaults. Never throws. Memoised per
   * path, so a run that swaps {@link env} is read fresh.
   */
  load(): StandardSchemaV1.InferOutput<S>
  /** {@link load}'s value plus one issue per thing it dropped. Shares its cache. */
  loadWithIssues(): MachineConfigLoad<StandardSchemaV1.InferOutput<S>>
  /** Drop the memoised value. Call from tests between runs. */
  clearCache(): void
  /** The version the last migration produces; 1 when there are none. */
  readonly currentVersion: number
  /**
   * The file's text and its etag, to edit and hand back to {@link write}
   * with `{ etag }`. `null` when there is no file. Throws when it cannot be
   * read.
   */
  read(): { text: string; etag: string } | null
  /**
   * The load issues `raw` would have that the file on disk does not. A
   * problem already in the file does not block an unrelated edit.
   */
  check(raw: Record<string, unknown>): MachineConfigIssue[]
  /**
   * Replace the file with `text` and return its new etag. Throws, writing
   * nothing, when `text` is not a YAML mapping or {@link check} finds a new
   * issue, and, given `etag`, when the file changed since it was read. Copies
   * the old file to `<path>.bak`, writes atomically and clears the cache.
   * When {@link path} is a symlink, the write and the `.bak` go to the file
   * it points to, and the link is left in place.
   * Given `etag`, the copy is made only once the swap went through, so a
   * conflict leaves the old `.bak` as it was. When that copy then fails, the
   * error says that the file was saved.
   * Also throws, writing nothing, when `text` has the mark U+FFFD and the
   * file's bytes are not UTF-8: {@link read} puts that mark in the place of
   * what it cannot read, and the write would make it permanent.
   */
  write(text: string, opts?: MachineWriteOptions): string
  /**
   * Run the migrations on the file and write the result when any applied,
   * unless `dryRun`. Only the values that changed are edited, so the file's
   * comments are kept (`rewrite: 'edited'`); when that cannot be done, the
   * document is rendered again (`rewrite: 'reserialized'`) and the `.bak`
   * keeps the comments. The write is a compare-and-swap against the text the
   * migration read: an edit saved in between makes it throw
   * `WriteConflictError` and write nothing. Throws when the file cannot be
   * read or parsed, and as {@link write} does when it is not UTF-8.
   */
  migrate(opts?: { dryRun?: boolean }): MachineMigrateResult
}

/**
 * Describe a tool's machine file and return a handle that finds, loads, writes and migrates it.
 * @experimental
 */
export function machineConfigFile<S extends StandardSchemaV1>(
  opts: MachineConfigFileOptions<S>,
): MachineConfigFile<S> {
  const { tool, app, schema } = opts
  const env = opts.env ?? `${envStem(tool)}_MACHINE_CONFIG`
  const fileName = opts.fileName ?? 'config.yaml'
  const dirs = opts.dirs ?? (() => systemDirs(opts.vendorDirs))
  const migrations = opts.migrations ?? []
  const currentVersion = currentConfigVersion(migrations)
  let cache: { path: string; result: MachineConfigLoad<StandardSchemaV1.InferOutput<S>> } | null =
    null

  const path = (): string => {
    if (opts.path !== undefined) return opts.path
    const override = process.env[env]
    if (override !== undefined && override.trim() !== '') return override
    const config = dirs().standalone(tool).config()
    return join((app === undefined ? config : config.app(app)).path, fileName)
  }

  const loadUncached = (file: string): MachineConfigLoad<StandardSchemaV1.InferOutput<S>> => {
    const defaults = (): StandardSchemaV1.InferOutput<S> => parseDefaults(schema)
    const fail = (code: MachineConfigIssue['code'], err: unknown) => {
      const message = err instanceof Error ? err.message : String(err)
      return { value: defaults(), issues: [{ path: [], code, message }] }
    }
    let text: string
    try {
      text = readFileSync(file, 'utf-8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { value: defaults(), issues: [] }
      return fail('unreadable', err)
    }
    let raw: unknown
    try {
      raw = parseYamlText(text)
    } catch (err) {
      return fail('yaml', err)
    }
    if (raw === null || raw === undefined) raw = {}
    if (!isPlainObject(raw)) {
      const message = 'the document is not a mapping; using defaults'
      return { value: defaults(), issues: [{ path: [], code: 'not_mapping', message }] }
    }
    const version = configVersionOf(raw)
    if (version > currentVersion) {
      const result = salvage(schema, raw)
      const message = `version ${version} is newer than this tool's ${currentVersion}; read as-is`
      result.issues.unshift({ path: ['version'], code: 'newer_version', message })
      return result
    }
    let migrated: Record<string, unknown>
    try {
      migrated = migrateConfigRaw(raw, migrations).raw
    } catch (err) {
      // A step can trip over a shape it did not expect in a hand-edited file.
      const reason = err instanceof Error ? err.message : String(err)
      return fail('invalid', `the file could not be migrated: ${reason}; using defaults`)
    }
    return salvage(schema, migrated)
  }

  const loadWithIssues = (): MachineConfigLoad<StandardSchemaV1.InferOutput<S>> => {
    const file = path()
    if (cache !== null && cache.path === file) return cache.result
    const result = loadUncached(file)
    cache = { path: file, result }
    return result
  }

  const issuesOf = (raw: Record<string, unknown>): MachineConfigIssue[] =>
    salvage(schema, migrateConfigRaw(raw, migrations).raw).issues

  const issueKey = (i: MachineConfigIssue): string => `${i.code}:${i.path.join('.')}`

  const check = (raw: Record<string, unknown>): MachineConfigIssue[] => {
    const file = path()
    const known = new Set<string>()
    let current: unknown = null
    try {
      current = parseYamlText(readFileSync(file, 'utf-8')) ?? {}
      if (isPlainObject(current)) current = migrateConfigRaw(current, migrations).raw
    } catch {
      // A file that is missing, does not parse or cannot be migrated has no issue a replacement
      // could keep.
      current = null
    }
    if (isPlainObject(current)) {
      for (const issue of salvage(schema, current).issues) known.add(issueKey(issue))
    }
    return issuesOf(raw).filter((i) => !known.has(issueKey(i)))
  }

  const read = (): { text: string; etag: string } | null => {
    const bytes = readOrNull(path())
    if (bytes === null) return null
    // The etag is of the bytes, so text that does not round-trip through UTF-8 still matches.
    return { text: bytes.toString('utf-8'), etag: etag(bytes) }
  }

  const write = (text: string, o: MachineWriteOptions = {}): string => {
    const file = path()
    const raw: unknown = parseYamlText(text) ?? {}
    if (!isPlainObject(raw)) throw new Error(`${file}: the document is not a mapping`)
    const added = check(raw)
    if (added.length > 0) {
      const lines = added.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      throw new Error(`refusing to write ${file}:\n  ${lines.join('\n  ')}`)
    }
    // A rename would replace a symlink with a regular file, so write to the file it points to.
    const target = followLinks(file)
    if (o.etag === undefined) {
      assertKeepsBytes(file, readOrNull(target), text)
      if (existsSync(target)) copyFileSync(target, `${target}.bak`)
      cache = null
      atomicWrite(target, text)
      return etag(text)
    }
    // The backup is taken only once the swap went through, so a conflict, however late it
    // lands, leaves the old `.bak` alone. It is made from these bytes: they match the etag
    // `writeCas` checked, so they are what the swap replaced.
    const before = readOrNull(target)
    if (before !== null && etag(before) !== o.etag) {
      throw new WriteConflictError(file, o.etag === null ? 'exists-without-etag' : 'changed')
    }
    assertKeepsBytes(file, before, text)
    cache = null
    const next = writeCas(target, text, o.etag)
    if (before !== null) {
      try {
        atomicWrite(`${target}.bak`, before, { mode: statSync(target).mode & 0o777 })
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        throw new Error(
          `${file} was saved, but its old text could not be kept in ${target}.bak: ${reason}`,
          { cause: err },
        )
      }
    }
    return next
  }

  const migrate = (o: { dryRun?: boolean } = {}): MachineMigrateResult => {
    const file = path()
    const current = read()
    if (current === null) {
      return {
        path: file,
        from: currentVersion,
        to: currentVersion,
        applied: [],
        written: false,
        warnings: [],
        rewrite: null,
        text: null,
      }
    }
    const raw: unknown = parseYamlText(current.text) ?? {}
    if (!isPlainObject(raw)) throw new Error(`${file}: the document is not a mapping`)
    const from = configVersionOf(raw)
    const migrated = migrateConfigRaw(raw, migrations)
    const to = configVersionOf(migrated.raw)
    const base = { path: file, from, to, applied: migrated.applied, warnings: migrated.warnings }
    if (migrated.applied.length === 0) {
      return { ...base, written: false, rewrite: null, text: null }
    }
    const next = rewriteMigrated(current.text, migrated.raw)
    const written = o.dryRun !== true
    if (written) write(next.text, { etag: current.etag })
    return { ...base, written, rewrite: next.rewrite, text: next.text }
  }

  return {
    tool,
    schema,
    env,
    path,
    load: () => loadWithIssues().value,
    loadWithIssues,
    clearCache() {
      cache = null
    },
    currentVersion,
    read,
    check,
    write,
    migrate,
  }
}

/** The file's bytes, or `null` when it does not exist. Any other read error is thrown. */
function readOrNull(file: string): Buffer | null {
  try {
    return readFileSync(file)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/**
 * Throw when `text` would save U+FFFD over bytes of `before` that are not
 * UTF-8. {@link MachineConfigFile.read} gives that mark for such bytes, so an
 * edit of the text it gave would lose them. Text without the mark replaces the
 * file.
 */
function assertKeepsBytes(file: string, before: Buffer | null, text: string): void {
  if (before === null || isUtf8(before) || !text.includes('\uFFFD')) return
  throw new Error(
    `refusing to write ${file}: it is not UTF-8 text, and saving it would lose the characters that could not be read`,
  )
}

/** The schema's defaults: what it makes of `{}`. Throws when the schema rejects `{}`, which a machine schema must accept. */
function parseDefaults<S extends StandardSchemaV1>(schema: S): StandardSchemaV1.InferOutput<S> {
  const result = validateStandard(schema, {})
  if (result.ok) return result.value
  const lines = result.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
  throw new Error(`the machine schema rejects an empty file:\n  ${lines.join('\n  ')}`)
}

/**
 * Parse `raw`, dropping what fails: first every unknown key, then the
 * top-level section of each remaining issue. Full defaults only if that still
 * fails. Unknown keys are found only for a zod schema; with another validator
 * they are issues like any other, and drop their top-level section.
 */
function salvage<S extends StandardSchemaV1>(
  schema: S,
  raw: Record<string, unknown>,
): MachineConfigLoad<StandardSchemaV1.InferOutput<S>> {
  type Out = StandardSchemaV1.InferOutput<S>
  const first = validateStandard(schema, raw)
  if (first.ok) return { value: first.value as Out, issues: [] }

  const stripped = isZodSchema(schema)
    ? stripUnknownKeys(schema, raw)
    : { value: raw, unknown: [] as string[][] }
  const { unknown } = stripped
  // The deletes below must not reach the caller's object, which `stripped.value`
  // still is when nothing was stripped.
  const draft = stripped.value === raw ? { ...raw } : stripped.value
  const issues: MachineConfigIssue[] = unknown.map((path) => ({
    path,
    code: 'unknown_key',
    message: 'unknown key; ignored',
  }))

  const second = validateStandard(schema, draft)
  if (second.ok) return { value: second.value as Out, issues }

  for (const issue of second.issues) {
    const path = issue.path
    const top = path[0]
    if (top !== undefined) delete draft[top]
    const fallback = top === undefined ? 'using defaults' : `using the default for '${top}'`
    issues.push({ path, code: 'invalid', message: `${issue.message}; ${fallback}` })
  }

  const third = validateStandard(schema, draft)
  if (third.ok) return { value: third.value as Out, issues }
  issues.push({
    path: [],
    code: 'invalid',
    message: 'the file could not be salvaged; using defaults',
  })
  return { value: parseDefaults(schema), issues }
}
