/**
 * Writing the config file: the keys a command answers are changed in the file
 * as the person wrote it, the whole result is checked, and the file is
 * replaced in one step. What is read here is the file's own JSON, not the
 * config with its defaults filled in, so a write adds nothing nobody chose.
 */

import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'

import { WriteConflictError, atomicWrite, etag, writeCas } from '@osdlc/etag-write'

import { ConfigError, checkConfig, parseConfigText } from './config.ts'
import { isObject } from './helpers.ts'
import type { PluginDefinition } from './types.ts'

/** A config file as it was read, for {@link writeConfig} to change. */
export interface ConfigFile {
  /** The path as it was named, which may be a symlink. */
  path: string
  /** The text, or null when there is no file. */
  text: string | null
  /** The JSON it holds, unchecked and with no defaults; `{}` when there is no file. */
  raw: Readonly<Record<string, unknown>>
}

/** One key to change: `value` replaces it, and no `value` removes it. */
export interface ConfigChange {
  /** One segment per level, such as `['plugins', 'cargo', 'idleHours']`. */
  path: readonly string[]
  value?: unknown
}

/** `path`'s bytes as text, or null when there is no file. Any other read error is thrown. */
function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/**
 * The file a write to `path` must replace: the one a symlink leads to, since
 * the write ends in a rename, which would replace the link.
 */
function realFile(path: string): string {
  try {
    return realpathSync(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true) {
    throw new Error(
      `${path} is a link to a file that does not exist; make that file, or remove the link`,
    )
  }
  return path
}

/**
 * The config file at `path`, to be changed by {@link writeConfig}.
 *
 * @throws ConfigError for a file that is not JSON, or whose JSON is not an object
 */
export function openConfig(path: string): ConfigFile {
  const text = readText(path)
  if (text === null) return { path, text, raw: {} }
  const raw = parseConfigText(text, path)
  if (!isObject(raw)) throw new ConfigError(`bad config ${path}: it is not a JSON object`)
  return { path, text, raw }
}

/** `raw` with `value` at `path`, its other keys in the order they had. */
function withValue(raw: Record<string, unknown>, path: readonly string[], value: unknown): void {
  const [key, ...rest] = path as [string, ...string[]]
  if (rest.length === 0) {
    raw[key] = value
    return
  }
  const at = Object.hasOwn(raw, key) && isObject(raw[key]) ? raw[key] : {}
  raw[key] = at
  withValue(at, rest, value)
}

/** `raw` without `path`, nor any object that removing it left empty. */
function withoutValue(raw: Record<string, unknown>, path: readonly string[]): void {
  const [key, ...rest] = path as [string, ...string[]]
  if (!Object.hasOwn(raw, key)) return
  if (rest.length > 0) {
    const at = raw[key]
    if (!isObject(at)) return
    const before = Object.keys(at).length
    withoutValue(at, rest)
    if (before === 0 || Object.keys(at).length > 0) return
  }
  delete raw[key]
}

/** `raw` as the file's text, indented and with the line ends as `old` has them; two spaces for a new file or one on a single line. */
function render(raw: unknown, old: string | null): string {
  const indent = /\n([ \t]+)\S/.exec(old ?? '')?.[1] ?? '  '
  const text = `${JSON.stringify(raw, null, indent)}\n`
  return old?.includes('\r\n') === true ? text.replaceAll('\n', '\r\n') : text
}

/** `raw` with `changes` made; `raw` itself stays as it is. */
export function changed(
  raw: ConfigFile['raw'],
  changes: readonly ConfigChange[],
): Record<string, unknown> {
  const next = structuredClone(raw) as Record<string, unknown>
  for (const c of changes) {
    if (c.value === undefined) withoutValue(next, c.path)
    else withValue(next, c.path, c.value)
  }
  return next
}

/**
 * `file` with `changes` made, and whether that wrote it. The keys keep their
 * order and the text its indent; other spacing is not kept, so the old text is
 * left beside the file as `<file>.bak`. Nothing is written when nothing
 * changes. A symlink stays, and the file it leads to is written.
 *
 * @param plugins - The plugins whose settings the result is checked with.
 * @throws ConfigError when the result is not a valid config
 * @throws WriteConflictError when the file is not as {@link openConfig} read it
 */
export function writeConfig(
  file: ConfigFile,
  changes: readonly ConfigChange[],
  plugins: readonly PluginDefinition[],
): boolean {
  const next = changed(file.raw, changes)
  checkConfig(next, file.path, plugins)
  if (isDeepStrictEqual(next, file.raw)) return false
  const target = realFile(file.path)
  // `writeCas` takes a file that is gone as free to create; here it was removed since it was read.
  if (file.text !== null && readText(target) === null) {
    throw new WriteConflictError(file.path, 'changed')
  }
  writeCas(target, render(next, file.text), file.text === null ? null : etag(file.text))
  // Only once the write went through, so a conflict leaves the last backup alone.
  if (file.text !== null) {
    atomicWrite(`${target}.bak`, file.text, { mode: statSync(target).mode & 0o777 })
  }
  return true
}
