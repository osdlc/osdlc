/**
 * What each plugin's entry in the config's `plugins` may hold: the settings
 * schema of its definition, a built-in's, a package's or a descriptor's, made
 * strict, with the core's `enabled` added (and `outsideHome`, for a plugin
 * that reads state outside the home folder) and its own refinements kept (a
 * package's definition already holds `package`; see `checked` in ./load.ts).
 * It is validated when the config loads with
 * `@osdlc/config-layers`' `validateStandard`, so a misspelt key or a wrong type
 * is a config error that names the plugin and the key. `workstation-cleaner config`
 * prints the same schemas' fields and defaults through `configFields`.
 */

import { configFields, getIn, validateStandard } from '@osdlc/config-layers'
import { z } from 'zod'

import { DEFAULT_IDLE_HOURS } from './kit.ts'
import { BUILT_IN_PLUGINS } from './builtins.ts'
import type { PartIdleHours, PluginDefinition, SettingSource } from './types.ts'

const enabled = z
  .boolean()
  .default(true)
  .describe('Run this plugin. `--plugin <name>` runs it even when this is false.')

const outsideHome = z
  .boolean()
  .default(false)
  .describe(
    'Run this plugin although HOME is not your real home. It reads state outside the home folder, which a throwaway HOME does not move. `--plugin <name>` runs it too.',
  )

type Entries = Readonly<Record<string, Record<string, unknown>>>

type Definitions = readonly PluginDefinition[]

/**
 * The settings schema of the plugin `name` in `defs`, with the core's
 * `enabled` added (and `outsideHome`, when it `readsOutsideHome`), made
 * strict, its refinements kept; undefined for a name no
 * definition has.
 */
const schemaOf = (name: string, defs: Definitions = BUILT_IN_PLUGINS): z.ZodObject | undefined => {
  const def = defs.find((d) => d.name === name)
  if (def === undefined) return undefined
  const withEnabled = def.settings.safeExtend({ enabled })
  return (
    def.readsOutsideHome === true ? withEnabled.safeExtend({ outsideHome }) : withEnabled
  ).strict()
}

/** One line per problem in `plugins`, each starting `<prefix>.<name>[.<key>]`; `defs` are the plugins it knows. */
export function settingsIssues(
  plugins: Entries,
  prefix = 'plugins',
  defs: Definitions = BUILT_IN_PLUGINS,
): string[] {
  return Object.entries(plugins).flatMap(([name, raw]) => {
    const schema = schemaOf(name, defs)
    if (schema === undefined) return []
    const result = validateStandard(schema, raw)
    if (result.ok) return []
    return result.issues.map((i) => `${[prefix, name, ...i.path].join('.')}: ${i.message}`)
  })
}

/** The path of each setting of the plugin `name` in its entry, such as `['idleHours']`; undefined for a name no definition has. */
export function settingPaths(name: string, defs: Definitions): string[][] | undefined {
  const schema = schemaOf(name, defs)
  return schema && configFields({ [name]: schema }).map((f) => f.path.slice(1))
}

/** What every plugin inherits when it does not set its own: the config's top-level settings. */
export interface Shared {
  idleHours?: number | undefined
}

/**
 * `name`'s settings and where each came from, resolved once. `settings` has
 * the defaults filled in, and `idleHours` taken from `shared` when the plugin
 * has that setting and does not set it; it is `raw` as given for a plugin with
 * no schema. `sources` names, by key, `config` for a key its entry `raw` sets
 * and `shared` for an `idleHours` the top-level setting gave; a key from the
 * default is left out. `defs` are the plugins it knows.
 */
export function resolveSettings(
  name: string,
  raw: Record<string, unknown>,
  shared: Shared = {},
  defs: Definitions = BUILT_IN_PLUGINS,
): { settings: Record<string, unknown>; sources: Record<string, SettingSource> } {
  const sources: Record<string, SettingSource> = {}
  for (const [key, value] of Object.entries(raw)) if (value !== undefined) sources[key] = 'config'
  const schema = schemaOf(name, defs)
  if (schema === undefined) return { settings: raw, sources }
  const parsed = schema.parse(raw) as Record<string, unknown>
  if (!('idleHours' in schema.shape)) return { settings: parsed, sources }
  if (parsed.idleHours === undefined && shared.idleHours !== undefined) {
    sources.idleHours ??= 'shared'
  }
  return {
    settings: { ...parsed, idleHours: parsed.idleHours ?? shared.idleHours ?? DEFAULT_IDLE_HOURS },
    sources,
  }
}

/** Whether the config runs `name` although HOME is not the account's, with `outsideHome: true`. */
export const outsideHomeByConfig = (name: string, plugins: Entries): boolean =>
  plugins[name]?.outsideHome === true

/** Whether the config switches `name` off with `enabled: false`. */
export const disabledByConfig = (name: string, plugins: Entries): boolean =>
  plugins[name]?.enabled === false

export interface SettingRow {
  key: string
  value: unknown
  default: unknown
  /** `config` when the plugin's entry sets it, `shared` when the top-level setting gave it, else `default`. */
  source: SettingSource
  description: string
  /** For `idleHours`: the parts of the plugin that apply another threshold, with the one the run uses. */
  parts?: PartIdleHours[]
}

/** Every setting of every plugin in `defs`: its effective value, its default and where the value came from. */
export function effectiveSettings(
  plugins: Entries,
  shared: Shared = {},
  defs: Definitions = BUILT_IN_PLUGINS,
): Record<string, SettingRow[]> {
  const out: Record<string, SettingRow[]> = {}
  for (const def of defs) {
    const { name } = def
    const raw = plugins[name] ?? {}
    const { settings: value, sources } = resolveSettings(name, raw, shared, defs)
    const fields = configFields({ [name]: schemaOf(name, defs)! })
    // The core's `enabled`, then `outsideHome`, ahead of the plugin's own settings.
    const rank = (key: unknown): number => (key === 'enabled' ? 0 : key === 'outsideHome' ? 1 : 2)
    fields.sort((a, b) => rank(a.path[1]) - rank(b.path[1]))
    out[name] = fields.map((f) => {
      const at = f.path.slice(1)
      const key = at.join('.')
      // A nested key, such as `vars.GOMODCACHE`, is set by the config or left at its default.
      const source = sources[key] ?? (getIn(raw, at).found ? 'config' : 'default')
      const parts =
        key === 'idleHours' ? def.idleHoursOf?.(value[key] as number, source) : undefined
      return {
        key,
        value: getIn(value, at).value,
        default: key === 'idleHours' ? DEFAULT_IDLE_HOURS : f.default,
        source,
        description: f.description,
        ...(parts !== undefined && parts.length > 0 ? { parts } : {}),
      }
    })
  }
  return out
}
