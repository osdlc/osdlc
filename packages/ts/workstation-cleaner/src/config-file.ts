/**
 * The config file as a command changes it. `@osdlc/config-layers` edits the
 * text, keeping everything but the keys named, and does the write; the whole
 * result is checked here first, with the plugins' settings.
 */

import { lstatSync } from 'node:fs'

import { machineConfigFile, setPath, unsetPath } from '@osdlc/config-layers'
import { WriteConflictError, etag as etagOf } from '@osdlc/etag-write'

import { ConfigError, ConfigSchema, VENDOR_DIRS, checkConfig, parseConfigText } from './config.ts'
import { errorText, isObject } from './helpers.ts'
import type { PluginDefinition } from './types.ts'

/** A config file as it was read, for {@link writeConfig} to change. */
export interface ConfigFile {
  /** The path as it was named, which may be a symlink. */
  path: string
  /** Its text; an empty object when there is no file. */
  text: string
  /** The etag of the file, or null when there is none. */
  etag: string | null
  /** The JSON it holds, unchecked and with no defaults. */
  raw: Readonly<Record<string, unknown>>
}

/** One key to change: `value` replaces it, and no `value` removes it. */
export interface ConfigChange {
  /** One segment per level, such as `['plugins', 'cargo', 'idleHours']`. */
  path: readonly string[]
  value?: unknown
}

const fileAt = (path: string) =>
  machineConfigFile({
    tool: 'workstation-cleaner',
    schema: ConfigSchema,
    vendorDirs: VENDOR_DIRS,
    path,
  })

/**
 * The config file at `path`, to be changed by {@link writeConfig}. A file that
 * cannot be changed is refused here, before anyone is asked for an answer.
 *
 * @throws ConfigError for a file that cannot be read, is not UTF-8, is not a
 *   JSON object or has a key written twice, and for a link to a file that does not exist
 */
export function openConfig(path: string): ConfigFile {
  let seen: { text: string; etag: string } | null
  try {
    seen = fileAt(path).read()
  } catch (err) {
    throw new ConfigError(`cannot read config ${path}: ${errorText(err)}`)
  }
  // Made through a link, the default config would pass the check for one under the old name only.
  if (seen === null && lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true) {
    throw new ConfigError(
      `${path} is a link to a file that does not exist; write {} to that file, or remove the link`,
    )
  }
  // Bytes that are not UTF-8 are read as a mark, so the text has another etag than they have.
  if (seen !== null && etagOf(seen.text) !== seen.etag) {
    throw new ConfigError(`cannot read config ${path}: it is not UTF-8 text`)
  }
  const { text, etag } = seen ?? { text: '{}\n', etag: null }
  const raw = parseConfigText(text, path)
  if (!isObject(raw)) throw new ConfigError(`bad config ${path}: it is not a JSON object`)
  const file = { path, text, etag, raw }
  // A change that is thrown away: a text that cannot be edited throws for any.
  changedText(file, [{ path: ['targets'] }])
  return file
}

/**
 * `file`'s text with `changes` made.
 *
 * @throws ConfigError when they cannot be made, such as in a file with a key written twice
 */
export function changedText(file: ConfigFile, changes: readonly ConfigChange[]): string {
  try {
    return changes.reduce(
      (text, { path, value }) =>
        value === undefined ? unsetPath(text, path) : setPath(text, path, value),
      file.text,
    )
  } catch (err) {
    throw new ConfigError(`cannot change config ${file.path}: ${errorText(err)}`)
  }
}

/**
 * Writes `file` with `changes` made, and says whether it did: nothing is
 * written when nothing changes. How a symlink, the old text (`<file>.bak`) and
 * an edit made meanwhile are treated is `machineConfigFile`'s `write`, except
 * that it makes a file again that was removed meanwhile, which is refused here.
 *
 * @param plugins - The plugins whose settings the result is checked with.
 * @throws ConfigError when the result is not a valid config
 * @throws WriteConflictError when something else changed, made or removed the file since {@link openConfig} read it
 */
export function writeConfig(
  file: ConfigFile,
  changes: readonly ConfigChange[],
  plugins: readonly PluginDefinition[],
): boolean {
  const text = changedText(file, changes)
  checkConfig(parseConfigText(text, file.path), file.path, plugins)
  if (text === file.text) return false
  const at = fileAt(file.path)
  if (file.etag !== null && at.read() === null) throw new WriteConflictError(file.path, 'changed')
  at.write(text, { etag: file.etag })
  return true
}
