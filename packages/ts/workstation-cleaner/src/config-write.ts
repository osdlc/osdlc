/**
 * Writing the config file: the keys a command answers are changed in the file
 * as the person wrote it, the whole result is checked, and the file is
 * replaced in one step. What is read here is the file's own JSON, not the
 * config with its defaults filled in, so a write adds nothing nobody chose.
 */

import { randomBytes } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'

import { WriteConflictError, atomicWrite, etag, writeCas } from '@osdlc/etag-write'

import { ConfigError, checkConfig, parseConfigText } from './config.ts'
import { errorText, isObject } from './helpers.ts'
import type { PluginDefinition } from './types.ts'

/** A config file as it was read, for {@link writeConfig} to change. */
export interface ConfigFile {
  /** The path as it was named, which may be a symlink. */
  path: string
  /** The text, or null when there is no file. */
  text: string | null
  /** The etag of the file's bytes, or null when there is no file. */
  etag: string | null
  /** The JSON it holds, unchecked and with no defaults; `{}` when there is no file. */
  raw: Readonly<Record<string, unknown>>
}

/** One key to change: `value` replaces it, and no `value` removes it. */
export interface ConfigChange {
  /** One segment per level, such as `['plugins', 'cargo', 'idleHours']`. */
  path: readonly string[]
  value?: unknown
}

/**
 * `path`'s bytes, or null when there is no file.
 *
 * @throws ConfigError for any other read error, as a run that reads the config does
 */
function read(path: string): Buffer | null {
  try {
    return readFileSync(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new ConfigError(`cannot read config ${path}: ${errorText(err)}`)
  }
}

/** `bytes` as text. Bytes that are not UTF-8 are refused: writing the text back would change them. */
function decode(bytes: Buffer, path: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new ConfigError(`cannot read config ${path}: it is not UTF-8 text`)
  }
}

/** The JSON number `source` as its digits and power of ten, so `100`, `1e2` and `100.0` are one; its sign is left out. */
function digitsOf(source: string): string {
  const [, whole = '', part = '', power = '0'] = /^-?(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(
    source,
  )!
  const all = (whole + part).replace(/^0+/, '')
  const digits = all.replace(/0+$/, '')
  if (digits === '') return '0'
  return `${digits}e${Number(power) - part.length + all.length - digits.length}`
}

/** In the place of a number that JavaScript does not keep as written. */
const LOSSY = Symbol('lossy')

/** `JSON.parse`'s reviver with its third argument, which TypeScript's own type for it lacks. */
type Reviver = (key: string, value: unknown, context: { source?: string }) => unknown

const markLossy: Reviver = (_key, value, { source }) =>
  typeof value === 'number' &&
  source !== undefined &&
  (!Number.isFinite(value) || digitsOf(source) !== digitsOf(String(value)))
    ? LOSSY
    : value

/** The path of the first {@link LOSSY} in `value`, or undefined when there is none. */
function lossyAt(value: unknown, path: readonly string[] = []): string | undefined {
  if (value === LOSSY) return path.join('.')
  if (typeof value !== 'object' || value === null) return undefined
  for (const [key, inner] of Object.entries(value)) {
    const found = lossyAt(inner, [...path, key])
    if (found !== undefined) return found
  }
  return undefined
}

/**
 * The file a write to `path` must replace: the one a symlink leads to, since
 * the write ends in a rename, which would replace the link.
 */
function realFile(path: string): string {
  try {
    return realpathSync(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new ConfigError(`cannot read config ${path}: ${errorText(err)}`)
    }
  }
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true) {
    throw new ConfigError(
      `${path} is a link to a file that does not exist; make that file, or remove the link`,
    )
  }
  return path
}

/**
 * The config file at `path`, to be changed by {@link writeConfig}.
 *
 * @throws ConfigError for a file that cannot be read, is not JSON, or whose JSON is not an object
 */
export function openConfig(path: string): ConfigFile {
  const bytes = read(path)
  if (bytes === null) return { path, text: null, etag: null, raw: {} }
  const text = decode(bytes, path)
  const raw = parseConfigText(text, path)
  if (!isObject(raw)) throw new ConfigError(`bad config ${path}: it is not a JSON object`)
  return { path, text, etag: etag(bytes), raw }
}

/** Sets `raw`'s own `key`, also one named `__proto__`, which `raw[key] = value` would not. */
const put = (raw: Record<string, unknown>, key: string, value: unknown): void => {
  Object.defineProperty(raw, key, { value, enumerable: true, writable: true, configurable: true })
}

/** `raw` with `value` at `path`, its other keys in the order they had. */
function withValue(raw: Record<string, unknown>, path: readonly string[], value: unknown): void {
  const [key, ...rest] = path as [string, ...string[]]
  if (rest.length === 0) {
    put(raw, key, value)
    return
  }
  const at = Object.hasOwn(raw, key) && isObject(raw[key]) ? raw[key] : {}
  put(raw, key, at)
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

/** Makes `changes` in `raw`. */
function apply(raw: Record<string, unknown>, changes: readonly ConfigChange[]): void {
  for (const c of changes) {
    if (c.value === undefined) withoutValue(raw, c.path)
    // A copy, or a later change inside it would reach the caller's value, and any tree that shares it.
    else withValue(raw, c.path, structuredClone(c.value))
  }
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
  apply(next, changes)
  return next
}

/**
 * The file a write of `changes` to `file` replaces.
 *
 * @throws ConfigError when no write is made to it: its path is a link that
 * leads nowhere, or it holds a number, not among `changes`, that a write would change
 */
export function checkWritable(file: ConfigFile, changes: readonly ConfigChange[] = []): string {
  if (file.text !== null) {
    const marked = JSON.parse(file.text, markLossy as Parameters<typeof JSON.parse>[1])
    apply(marked, changes)
    const at = lossyAt(marked)
    if (at !== undefined) {
      throw new ConfigError(
        `${file.path} holds a number that saving would change, at ${at}; make this change in the file by hand`,
      )
    }
  }
  return realFile(file.path)
}

/**
 * `file` with `changes` made, and whether that wrote it. The keys keep their
 * order and the text its indent; other spacing is not kept, so the old text is
 * left beside the file as `<file>.bak`. Nothing is written when nothing
 * changes. A symlink stays, and the file it leads to is written.
 *
 * An edit that lands between the last look at the file and the write, a moment
 * later, is overwritten: nothing here locks the file.
 *
 * @param plugins - The plugins whose settings the result is checked with.
 * @throws ConfigError when the result is not a valid config, or the file holds a number a write would change
 * @throws WriteConflictError when the file is not as {@link openConfig} read it
 * @throws Error when the file was written and the backup could not be put in its place
 */
export function writeConfig(
  file: ConfigFile,
  changes: readonly ConfigChange[],
  plugins: readonly PluginDefinition[],
): boolean {
  const next = changed(file.raw, changes)
  checkConfig(next, file.path, plugins)
  if (isDeepStrictEqual(next, file.raw)) return false
  const target = checkWritable(file, changes)
  const old = read(target)
  if (file.etag === null || old === null) {
    // `writeCas` takes a file that is gone as free to create; here it was removed since it was read.
    if (file.etag !== null) throw new WriteConflictError(file.path, 'changed')
    writeCas(target, render(next, file.text), null)
    return true
  }
  // The old text is on disk before the file is replaced, and becomes the backup only once it is,
  // so a full disk changes nothing and a conflict leaves the last backup alone.
  const kept = `${target}.${randomBytes(6).toString('hex')}.bak`
  atomicWrite(kept, old, { mode: statSync(target).mode & 0o777 })
  try {
    writeCas(target, render(next, file.text), file.etag)
  } catch (err) {
    rmSync(kept, { force: true })
    throw err
  }
  try {
    renameSync(kept, `${target}.bak`)
  } catch (err) {
    throw new Error(
      `${file.path} was saved, but its old text is in ${kept}, since ${target}.bak cannot be replaced: ${errorText(err)}`,
    )
  }
  return true
}
