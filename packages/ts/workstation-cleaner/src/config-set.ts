/**
 * What `workstation-cleaner config set` and `config unset` may change: the
 * config's top-level settings and each plugin's own, by the names its schema
 * gives them. `package` is not one of them, since it decides which code runs;
 * a person changes that in the file.
 */

import { ConfigUsageError } from '@osdlc/cli-tool/config-command'
import { closestMatches, getIn } from '@osdlc/config-layers'

import { changedText, type ConfigChange, type ConfigFile } from './config-file.ts'
import { ConfigSchema } from './config.ts'
import { settingPaths, settingsIssues } from './settings.ts'
import { pathProblem, targetProblem, type Places } from './setup.ts'
import type { PluginDefinition } from './types.ts'

/** The plugins whose settings can be named. */
export interface Install {
  definitions: readonly PluginDefinition[]
  /** The plugins the config or a descriptor file names that cannot be used, so their settings are not known. */
  unusable: readonly string[]
}

const TOP_LEVEL = Object.keys(ConfigSchema.shape).filter((key) => key !== 'plugins')

/** Refuses `typed`, naming the `known` name closest to it, or all of them; `prefix` is what stands before each. */
function unknownName(typed: string, known: readonly string[], what: string, prefix = ''): never {
  // Matched without the prefix: the longer the name, the more typos would pass for it.
  const close = closestMatches(typed, known)
  const names = (close.length > 0 ? close : known).map((name) => prefix + name).join(', ')
  throw new ConfigUsageError(
    `${prefix}${typed} is not ${what}; ${close.length > 0 ? `did you mean: ${names}?` : `have ${names}`}`,
  )
}

/**
 * The path in the config of the setting `key` names, such as `idleHours` or
 * `plugins.cargo.idleHours`. A plugin that cannot be used has only `enabled`,
 * so it can still be switched off.
 *
 * @throws ConfigUsageError for a name that is no setting, or that is changed only in the file
 */
export function settingPath(key: string, { definitions, unusable }: Install): string[] {
  const [first, name, ...rest] = key.split('.') as [string, ...string[]]
  if (first !== 'plugins') {
    if (!TOP_LEVEL.includes(key)) unknownName(key, [...TOP_LEVEL, 'plugins'], 'a setting')
    return [key]
  }
  const setting = rest.join('.')
  if (name === undefined || setting === '') {
    throw new ConfigUsageError(`${key} is not one setting; name it plugins.<name>.<setting>`)
  }
  if (setting === 'package') {
    throw new ConfigUsageError(
      `${key} decides which code runs, so it is changed only in the config file itself`,
    )
  }
  if (unusable.includes(name)) {
    if (setting === 'enabled') return ['plugins', name, setting]
    throw new ConfigUsageError(
      `${name} cannot be used here, so its settings are not known; only plugins.${name}.enabled can be changed`,
    )
  }
  const paths = settingPaths(name, definitions)
  if (paths === undefined) {
    unknownName(name, [...definitions.map((d) => d.name), ...unusable], 'a plugin')
  }
  const path = paths.find((p) => p.join('.') === setting)
  if (path === undefined) {
    const names = paths.map((p) => p.join('.')).filter((n) => n !== 'package')
    unknownName(setting, names, 'a setting', `plugins.${name}.`)
  }
  return ['plugins', name, ...path]
}

/**
 * The path `config unset` removes: a setting's, or `plugins.<name>`, a whole
 * entry, also one that names no plugin, unless it names a package.
 *
 * @throws ConfigUsageError as {@link settingPath} does, and for an entry with a `package`
 */
export function removablePath(key: string, install: Install, raw: ConfigFile['raw']): string[] {
  const path = key.split('.')
  if (path.length !== 2 || path[0] !== 'plugins') return settingPath(key, install)
  if (getIn(raw, [...path, 'package']).found) {
    throw new ConfigUsageError(
      `${key} names a package, which decides which code runs, so it is removed only in the config file itself`,
    )
  }
  return path
}

/**
 * Refuses `change` when the config it makes of `file` is not valid, or when it
 * sets a folder that is not given in full.
 *
 * @throws ConfigUsageError naming the setting and what is wrong with it
 * @throws ConfigError when the change cannot be made in the file
 */
export function checkChange(
  file: ConfigFile,
  change: ConfigChange,
  { definitions, unusable }: Install,
  places: Pick<Places, 'expand'>,
): void {
  const [first, name] = change.path
  const parsed = ConfigSchema.safeParse(JSON.parse(changedText(file, [change])))
  const issues = parsed.success
    ? []
    : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
  if (parsed.success && first === 'plugins') {
    const entry = parsed.data.plugins[name!] ?? {}
    issues.push(...settingsIssues({ [name!]: entry }, 'plugins', definitions))
    if (unusable.includes(name!) && !['boolean', 'undefined'].includes(typeof entry.enabled)) {
      issues.push(`plugins.${name}.enabled: Invalid input: expected true or false`)
    }
  }
  if (issues.length > 0) {
    const list = typeof change.value === 'string' && issues.some((i) => i.includes('array'))
    throw new ConfigUsageError(
      `${issues.join('; ')}${list ? `; give a list as JSON, such as '["~/dev", "~/src"]'` : ''}`,
    )
  }
  if (!parsed.success || change.value === undefined) return
  const { targets, ignore, agentFolders } = parsed.data
  const folders =
    first === 'targets'
      ? targets.map((f) => [f, targetProblem(f, places)] as const)
      : first === 'ignore' || first === 'agentFolders'
        ? { ignore, agentFolders }[first].map((f) => [f, pathProblem(f, places)] as const)
        : []
  for (const [folder, problem] of folders) {
    if (problem !== null) throw new ConfigUsageError(`${first}: ${folder}: ${problem}`)
  }
}
