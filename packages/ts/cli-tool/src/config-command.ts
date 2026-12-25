/**
 * `config list/get/set/unset/path`, the same in every tool. The tool supplies
 * a {@link ConfigStore} over its own files and schema. This module parses the
 * command line, picks the exit code and renders the answer.
 */

import { isDeepStrictEqual } from 'node:util'

import { z } from 'zod'

import { closestMatches } from '@osdlc/config-layers/did-you-mean'
import { controlPattern } from '@osdlc/ux'

import {
  CommandError,
  UsageError,
  commandKit,
  outcome,
  type CommandContext,
  type Group,
} from './command/index.ts'
import { kebab, type FlagSpec } from './define-cli.ts'
import { EXIT } from './exit.ts'
import { safe, safeEach } from './safe.ts'
import { table } from './wrap.ts'

/**
 * One setting and the layer its effective value came from.
 * @experimental
 */
export interface ConfigSetting {
  /** The dotted key: `runners.order`. */
  key: string
  value: unknown
  /** The layer that set it, or `default` when no file did. */
  source: string
}

/**
 * Where one layer's file lives.
 * @experimental
 */
export interface ConfigLocation {
  layer: string
  path: string
  exists: boolean
  /** The environment variable that moved the file, when one did. */
  envVar?: string | null | undefined
}

/**
 * One layer's part in a setting's effective value, for `config explain`.
 * @experimental
 */
export interface ConfigLayerValue {
  /** The layer: `default`, a file layer such as `user` or `project`, `env`, or `flag`. */
  layer: string
  /** Whether this layer has a value for the key. */
  set: boolean
  value?: unknown
  /**
   * False when the layer may not set this key, so its value is ignored: a
   * user-only key in a project file. Default true.
   */
  allowed?: boolean
  /** Why the value is ignored, or another note on this layer. */
  note?: string
  /** The file the layer read, for a file layer. */
  file?: string
  /** The environment variable, for the `env` layer. */
  envVar?: string
}

/**
 * A setting name or value that is wrong as typed. `set`, `unset` and
 * `explain` report it as a usage error (exit 2) rather than a failed run.
 * @experimental
 */
export class ConfigUsageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigUsageError'
  }
}

/**
 * What the `config` commands need from a tool. Each method receives the
 * command context, so it can read `ctx.cwd`, `ctx.env` and the tool's global
 * flag values (such as `-C`) from `ctx.globals`. A method that cannot read a file throws a
 * `CommandError` or an `Error`; the command reports it and exits 1.
 * @experimental
 */
export interface ConfigStore {
  /**
   * The layers `set` and `unset` may write, lowest precedence first. Each
   * becomes a flag (`--user`, `--project`). {@link defaultLayer} is written
   * when no flag is given; it must be one of these.
   */
  layers: readonly string[]
  /** The layer written when no layer flag is given. */
  defaultLayer: string
  /** The keys a tool knows, for did-you-mean and the help. */
  keys?: readonly string[]
  /**
   * Keys that `set` and `unset` may write from the command line only, such as
   * the trust policy. The MCP and HTTP adapters refuse a write of one of
   * these keys, of a key under one, or of a key above one. Read access is not
   * limited.
   *
   * The check runs on the key as {@link resolveKey} resolves it, compared
   * without regard to case, spaces or `a[b]` for `a.b`. When the store lists
   * {@link keys}, the adapters also refuse a write of a key not under any of
   * them, since the store may read it as another spelling of a listed one.
   */
  cliOnlyKeys?: readonly string[]
  /**
   * The dotted key a typed `key` names, as the store reads and writes it, or
   * `undefined` when it names no setting. Give it when the store accepts more
   * than one spelling of a key (case, aliases, another path syntax), so the
   * {@link cliOnlyKeys} check sees the key the store would write. For a key
   * it answers `undefined` for, the adapters refuse an `unset`, and with
   * {@link cliOnlyKeys} a `set` too.
   */
  resolveKey?(key: string): string | undefined
  /**
   * Whether `set` and `unset` take `--dry-run`. With it, they pass
   * `{ dryRun: true }` to {@link set} and {@link unset}, which check the
   * change and report the file as they would write it, but write nothing.
   */
  dryRun?: boolean
  /**
   * How `key`'s effective value was resolved, layer by layer. Supplying it
   * adds `config explain <key>`. Throws {@link ConfigUsageError} for an
   * unknown key.
   *
   * Each layer's `value` is what that layer says. When the highest one is an
   * object, the store may have merged others into it, so the command takes
   * the effective value from {@link list}, as `config get` does.
   */
  explain?(
    ctx: CommandContext,
    key: string,
  ): Promise<{ layers: ConfigLayerValue[]; warnings?: string[] }>
  /** Every setting with its effective value and source, and the warnings loading produced. */
  list(ctx: CommandContext): Promise<{ settings: ConfigSetting[]; warnings?: string[] }>
  /** Where each layer's file is. Must not fail on a file that will not parse. */
  locations(ctx: CommandContext): Promise<ConfigLocation[]>
  /**
   * Write `value` at `key` in `layer` and return the file and the value as
   * written, plus warnings (a setting that layer ignores). Throws
   * {@link ConfigUsageError} for an unknown key or a value of the wrong type.
   * `options.dryRun` is passed only to a store with {@link dryRun}.
   */
  set(
    ctx: CommandContext,
    layer: string,
    key: string,
    value: unknown,
    options?: { dryRun?: boolean },
  ): Promise<{ file: string; value: unknown; warnings?: string[] }>
  /**
   * Remove `key` from `layer`. `removed: false` means it was not set there.
   *
   * `key` may be one that {@link resolveKey} does not know, so that a key left
   * by a typo or an older version can be removed. Remove it when the file has
   * it; with `removed: false` the command reports an unknown key. A store
   * that cannot remove such a key throws {@link ConfigUsageError}. `key` in
   * the answer is the key as the store names it, for a store that removes one
   * under another name than the one typed; the default is {@link resolveKey}'s
   * answer, or the key as typed.
   * `options.dryRun` is passed only to a store with {@link dryRun}.
   */
  unset(
    ctx: CommandContext,
    layer: string,
    key: string,
    options?: { dryRun?: boolean },
  ): Promise<{ file: string; removed: boolean; key?: string }>
}

/**
 * A typed value: JSON when it parses, else the bare string. `set discovery
 * git` and `set runners.order '["moon","just"]'` both work.
 * @experimental
 */
export function parseConfigValue(raw: string): unknown {
  let value: unknown
  try {
    value = JSON.parse(raw) as unknown
  } catch {
    return raw
  }
  // JSON.parse reads 1e400 as Infinity, which JSON then prints as null.
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new ConfigUsageError(`${raw} is too large for a number`)
  }
  return value
}

const ExplainLayerSchema = z.object({
  layer: z.string(),
  set: z.boolean(),
  /** Absent when the layer does not set the key. */
  value: z.unknown().optional(),
  allowed: z.boolean(),
  won: z.boolean(),
  note: z.string().optional(),
  file: z.string().optional(),
  envVar: z.string().optional(),
})

/**
 * The `config explain` command's output.
 * @experimental
 */
export const ConfigExplainSchema = z.object({
  key: z.string(),
  /**
   * The winning layer's value. When it is an object, the effective value, as
   * `config get` gives it. Absent when no layer sets the key.
   */
  value: z.unknown().optional(),
  /**
   * The layer whose value won, or null when no layer sets the key. For an
   * object merged from several layers, each of them, lowest first: `user,project`.
   */
  source: z.string().nullable(),
  /** Why that layer won, in one sentence. */
  reason: z.string(),
  /** Every layer, lowest precedence first. `won` is true on each layer in {@link source}. */
  layers: z.array(ExplainLayerSchema),
})

/** Whether writing `key` touches one of `keys`: the key itself, one under it, or one above it. */
function touches(key: string, keys: readonly string[]): boolean {
  return keys.some((k) => k === key || key.startsWith(`${k}.`) || k.startsWith(`${key}.`))
}

/**
 * `key` in one spelling for comparing: lower case, no spaces, `a[b]` and
 * `a["b"]` as `a.b`, and no empty segments.
 */
function normalizeKey(key: string): string {
  return key
    .toLowerCase()
    .replace(/\[\s*(["']?)(.*?)\1\s*\]/g, '.$2')
    .replace(/\s+/g, '')
    .split('.')
    .filter((part) => part !== '')
    .join('.')
}

/** Whether `key` is one of `keys`, or under or above one, once both are normalized. */
function touchesNormalized(key: string, keys: readonly string[]): boolean {
  return touches(normalizeKey(key), keys.map(normalizeKey))
}

const SettingSchema = z.object({ key: z.string(), value: z.unknown(), source: z.string() })
const LocationSchema = z.object({
  layer: z.string(),
  path: z.string(),
  exists: z.boolean(),
  envVar: z.string().nullable().optional(),
})

/** {@link table} with each cell made safe on its own, so one cannot take the next. */
function safeTable(rows: readonly (readonly string[])[], indent?: string, gap?: string): string {
  return table(
    rows.map((row) => row.map(safe)),
    indent,
    gap,
  )
}

/**
 * `value` as JSON that is safe to print and still parses to `value`. JSON
 * leaves DEL, the C1 controls and the bidirectional controls as they are, and
 * U+009D in one string would take the strings after it, so they are escaped.
 */
function jsonText(value: unknown): string {
  return (JSON.stringify(value) ?? 'undefined').replace(
    controlPattern(),
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
}

/** Where each layer's file is, one line each, safe to print. */
function layerLines(locations: readonly ConfigLocation[]): string {
  return safeTable(
    locations.map((l) => [
      `${l.layer}:`,
      safeEach`${l.path} (${l.exists ? 'exists' : 'missing'})${l.envVar ? safeEach` (from ${l.envVar})` : ''}`,
    ]),
    '',
    ' ',
  )
}

/**
 * The `config` group over `store`. Mount it in an app's commands as
 * `config: configCommands(store)`. Pass the app's global flags so the
 * commands are typed against them.
 *
 * | Command | Output | Fails with 1 when |
 * |---|---|---|
 * | `config` / `config list` | `{ settings, locations }` | a file will not parse |
 * | `config get <key>` | `{ key, value, source }` | the key has no value |
 * | `config set <key> <value>` | `{ key, value, layer, file }` | a file will not parse or write |
 * | `config unset <key>` | `{ key, layer, file }` | a known key is not set in that layer |
 * | `config path` | `{ locations }` | never |
 * | `config explain <key>` | `{ key, value, source, reason, layers }` | no layer sets the key |
 *
 * `explain` is added when the store has an `explain` method, and `--dry-run`
 * on `set` and `unset` when it has `dryRun` (the answer then has
 * `dryRun: true`). A key is shown as the store's `resolveKey` names it, or as
 * the `key` of the store's `unset` answer does. `get`
 * of a key below a listed setting reads it out of that setting's value. An
 * unknown key (one the store's `resolveKey` cannot resolve, or a
 * `ConfigUsageError` from the store) or a value of the wrong type is a usage
 * error (exit 2) for `get`, `set`, `unset` and `explain`, except that `unset`
 * removes an unknown key the layer's file has, if the store can. A known key with no
 * value is exit 1 for `get` and `unset`. Warnings go to
 * stderr. A write of one of the store's `cliOnlyKeys` is refused by the MCP
 * and HTTP adapters.
 * @experimental
 */
export function configCommands<G extends FlagSpec = Record<never, never>>(
  store: ConfigStore,
  options: { globals?: G } = {},
): Group {
  const kit = commandKit({ globals: options.globals ?? ({} as G) })
  if (!store.layers.includes(store.defaultLayer)) {
    throw new Error(`configCommands: defaultLayer '${store.defaultLayer}' is not in layers`)
  }
  const layerFlags: FlagSpec = {}
  for (const layer of store.layers) {
    layerFlags[layer] = {
      kind: 'boolean',
      help: `write the ${layer} file${layer === store.defaultLayer ? ' (the default)' : ''}`,
    }
  }
  const writeFlags: FlagSpec =
    store.dryRun === true
      ? {
          ...layerFlags,
          dryRun: { kind: 'boolean', help: 'check the change and report it; write nothing' },
        }
      : layerFlags
  /** `key` as the store names it, or as typed when the store names no other. */
  const canonical = (key: string): string => store.resolveKey?.(key) ?? key
  const dryRunOf = (flags: Record<string, unknown>): { dryRun?: boolean } =>
    store.dryRun === true && flags['dryRun'] === true ? { dryRun: true } : {}
  const keyHelp =
    store.keys !== undefined && store.keys.length > 0 ? ` Keys: ${store.keys.join(', ')}.` : ''

  const pickLayer = (flags: Record<string, unknown>): string => {
    const named = store.layers.filter((l) => flags[l] === true)
    if (named.length > 1) {
      throw new UsageError(
        `${named.map((l) => `--${kebab(l)}`).join(' and ')} name different files; give at most one`,
      )
    }
    return named[0] ?? store.defaultLayer
  }
  const unknownKey = (key: string): string => {
    const close = closestMatches(key, store.keys ?? [])
    return close.length > 0 ? `; did you mean ${close.join(', ')}?` : ''
  }
  /**
   * `key` as the store names it. A key the store's `resolveKey` cannot
   * resolve is a usage error, as `set` and `explain` report one.
   */
  const known = (key: string): string => {
    if (store.resolveKey === undefined) return key
    const resolved = store.resolveKey(key)
    if (resolved === undefined)
      throw new UsageError(safeEach`unknown setting: ${key}${unknownKey(key)}`)
    return resolved
  }
  /** The exposure of a write of `key`: `cli-only` when it may reach one of `cliOnlyKeys`. */
  const cliOnly = (key: string | undefined): 'all' | 'cli-only' => {
    const guarded = store.cliOnlyKeys ?? []
    if (key === undefined || guarded.length === 0) return 'all'
    const resolved = store.resolveKey !== undefined ? store.resolveKey(key) : key
    if (resolved === undefined) return 'cli-only'
    if (touchesNormalized(resolved, guarded)) return 'cli-only'
    // A key the store does not list may be its spelling of a guarded one.
    if (store.keys !== undefined && !touchesNormalized(resolved, store.keys)) return 'cli-only'
    return 'all'
  }
  const warnAll = (ctx: CommandContext, warnings: readonly string[] | undefined): void => {
    for (const w of warnings ?? []) ctx.warn(w)
  }

  const list = kit.command({
    summary: 'every setting, and the layer it came from',
    output: z.object({ settings: z.array(SettingSchema), locations: z.array(LocationSchema) }),
    kind: 'config-list',
    readOnly: true,
    async run(_input, ctx) {
      const { settings, warnings } = await store.list(ctx)
      warnAll(ctx, warnings)
      return { settings, locations: await store.locations(ctx) }
    },
    text(output, ctx) {
      // The locations go to stderr so the listing stays greppable.
      ctx.io.stderr(layerLines(output.locations))
      return safeTable(
        output.settings.map((s) => [s.key, jsonText(s.value), safeEach`(${s.source})`]),
      )
    },
  })

  const get = kit.command({
    summary: "one setting's effective value, as JSON",
    positionals: [{ name: 'key', required: true, help: `a dotted key.${keyHelp}` }],
    output: z.object({ key: z.string(), value: z.unknown(), source: z.string() }),
    kind: 'config-get',
    readOnly: true,
    async run({ positionals }, ctx) {
      const typed = positionals[0]!
      const key = known(typed)
      const { settings, warnings } = await store.list(ctx)
      warnAll(ctx, warnings)
      const found = effective(settings, key)
      if (found !== undefined) return found
      throw new CommandError(safeEach`no value for ${key}${unknownKey(typed)}`)
    },
    text: (output) => `${jsonText(output.value)}\n`,
  })

  const set = kit.command({
    summary: 'write a setting',
    description:
      'A value is read as JSON, and as the bare string when that fails, so a plain word needs no ' +
      `quoting.${keyHelp}`,
    flags: writeFlags,
    positionals: [
      { name: 'key', required: true, help: 'a dotted key' },
      { name: 'value', required: true, help: 'JSON, or a bare string' },
    ],
    output: z.object({
      key: z.string(),
      value: z.unknown(),
      layer: z.string(),
      file: z.string(),
      dryRun: z.boolean().optional(),
    }),
    kind: 'config-set',
    exposureOf: ({ positionals }) => cliOnly(positionals[0]),
    async run({ flags, positionals }, ctx) {
      const layer = pickLayer(flags)
      const [key, raw] = positionals as [string, string]
      const dry = dryRunOf(flags)
      try {
        const value = parseConfigValue(raw)
        const written =
          store.dryRun === true
            ? await store.set(ctx, layer, key, value, dry)
            : await store.set(ctx, layer, key, value)
        warnAll(ctx, written.warnings)
        return { key: canonical(key), value: written.value, layer, file: written.file, ...dry }
      } catch (err) {
        if (err instanceof ConfigUsageError)
          throw new UsageError(safeEach`${err.message}${unknownKey(key)}`)
        throw err
      }
    },
    text: (o) =>
      safeEach`${o.file}: ${o.dryRun === true ? 'would set ' : ''}${o.key} = ${jsonText(o.value)}\n`,
  })

  const unset = kit.command({
    summary: 'remove a setting',
    flags: writeFlags,
    positionals: [{ name: 'key', required: true, help: 'a dotted key' }],
    output: z.object({
      key: z.string(),
      layer: z.string(),
      file: z.string(),
      dryRun: z.boolean().optional(),
    }),
    kind: 'config-unset',
    // A key that names no setting is one only the person who wrote the file can judge.
    exposureOf: ({ positionals: [key] }) =>
      key !== undefined && store.resolveKey !== undefined && store.resolveKey(key) === undefined
        ? 'cli-only'
        : cliOnly(key),
    async run({ flags, positionals }, ctx) {
      const layer = pickLayer(flags)
      const typed = positionals[0]!
      const dry = dryRunOf(flags)
      let result: Awaited<ReturnType<ConfigStore['unset']>>
      try {
        result =
          store.dryRun === true
            ? await store.unset(ctx, layer, typed, dry)
            : await store.unset(ctx, layer, typed)
      } catch (err) {
        if (err instanceof ConfigUsageError) {
          throw new UsageError(safeEach`${err.message}${unknownKey(typed)}`)
        }
        throw err
      }
      // Refused only now: a file can hold a key that names no setting, from a
      // typo or an older version, and this is how to remove it.
      const key = result.removed ? (result.key ?? canonical(typed)) : known(typed)
      // An error, not a no-op: the key may still be set in another layer.
      if (!result.removed) throw new CommandError(safeEach`${key} is not set in ${result.file}`)
      return { key, layer, file: result.file, ...dry }
    },
    text: (o) => safeEach`${o.file}: ${o.dryRun === true ? 'would remove' : 'removed'} ${o.key}\n`,
  })

  const path = kit.command({
    summary: "where each layer's file lives",
    output: z.object({ locations: z.array(LocationSchema) }),
    kind: 'config-path',
    readOnly: true,
    async run(_input, ctx) {
      return { locations: await store.locations(ctx) }
    },
    text: (o) => layerLines(o.locations),
  })

  const explainStore = store.explain?.bind(store)
  const explain =
    explainStore === undefined
      ? undefined
      : kit.command({
          summary: 'how a setting got its value, layer by layer',
          description:
            'Shows each layer from the built-in default up, the value each one sets, which one won ' +
            'and why. An object merged from several layers names each of them. A layer that may not ' +
            'set the key, such as a user-only key in a project file, is shown and marked ' +
            `ignored.${keyHelp}`,
          positionals: [{ name: 'key', required: true, help: 'a dotted key' }],
          output: ConfigExplainSchema,
          kind: 'config-explain',
          readOnly: true,
          exits: { 1: 'no layer sets the key, or any other failure' },
          async run({ positionals }, ctx) {
            const key = positionals[0]!
            let found: Awaited<ReturnType<typeof explainStore>>
            try {
              found = await explainStore(ctx, key)
            } catch (err) {
              if (err instanceof ConfigUsageError) {
                throw new UsageError(safeEach`${err.message}${unknownKey(key)}`)
              }
              throw err
            }
            warnAll(ctx, found.warnings)
            const name = canonical(key)
            const top = lastIndex(found.layers, counts)
            // Its warnings are the ones above again, so they are left out.
            const whole = isMapping(found.layers[top]?.value)
              ? effective((await store.list(ctx)).settings, name)?.value
              : undefined
            return explained(name, found.layers, whole)
          },
          text(o) {
            const merged = o.layers.filter((l) => l.won).length > 1
            const rows = o.layers.map((l) => [
              l.layer,
              l.set ? jsonText(l.value) : '-',
              l.won
                ? merged
                  ? 'merged'
                  : 'wins'
                : !l.allowed && l.set
                  ? `ignored${l.note !== undefined ? `: ${l.note}` : ''}`
                  : l.set
                    ? 'overridden'
                    : '',
            ])
            const reason = reasonFor(o.layers, o.value, safe)
            const head = safeEach`${o.key} = ${jsonText(o.value)}  (${reason})\n`
            return head + safeTable(rows, '  ')
          },
        })

  return kit.group({
    summary: 'read and write the layered settings files',
    description:
      `Layers, lowest precedence first: built-in defaults, then ${store.layers.join(', then ')}, ` +
      'then the flags of a run. With no subcommand, config lists every setting.',
    default: list,
    commands: { list, get, set, unset, path, ...(explain !== undefined ? { explain } : {}) },
  })
}

/** What the explanation reads of a layer: a store's {@link ConfigLayerValue}, or one in the output. */
interface ExplainedLayer {
  layer: string
  set: boolean
  value?: unknown
  allowed?: boolean | undefined
  note?: string | undefined
}

/** Whether a layer has a value for the key and may set it. */
function counts(layer: ExplainedLayer): boolean {
  return layer.set && layer.allowed !== false
}

/** The index of the last of `items` that passes `test`, or -1. */
function lastIndex<T>(items: readonly T[], test: (item: T) => boolean): number {
  for (let i = items.length - 1; i >= 0; i--) if (test(items[i]!)) return i
  return -1
}

/** Whether `value` is an object and not an array. */
function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The value at `path` under `value`, walking own keys of plain objects only; undefined when absent. */
function valueAt(value: unknown, path: readonly string[]): unknown {
  let cur = value
  for (const seg of path) {
    if (!isMapping(cur) || !Object.hasOwn(cur, seg)) return undefined
    cur = cur[seg]
  }
  return cur
}

/** `key`'s effective value and source among the listed `settings`; undefined when it has none. */
function effective(settings: readonly ConfigSetting[], key: string): ConfigSetting | undefined {
  const found = settings.find((s) => s.key === key)
  if (found !== undefined && found.value !== undefined) return found
  // A key under a listed one (`runners.order` when `runners` is listed) is read from its value.
  const above = settings
    .filter((s) => key.startsWith(`${s.key}.`))
    .sort((a, b) => b.key.length - a.key.length)[0]
  if (above !== undefined) {
    const inner = valueAt(above.value, key.slice(above.key.length + 1).split('.'))
    if (inner !== undefined) return { key, value: inner, source: above.source }
  }
  // A key above a listed one (`runners` when `runners.order` is listed) is a real key.
  const below = settings.filter((s) => s.key.startsWith(`${key}.`) && s.value !== undefined)
  if (below.length === 0) return undefined
  return {
    key,
    value: nested(
      below.map((s) => ({ path: s.key.slice(key.length + 1).split('.'), value: s.value })),
    ),
    source: [...new Set(below.map((s) => s.source))].join(','),
  }
}

/** A value and where it sits under another. */
interface ValueAtPath {
  path: readonly string[]
  value: unknown
}

/** One object from values at paths: `a.b` = 1 and `c` = 2 give `{ a: { b: 1 }, c: 2 }`. */
function nested(entries: readonly ValueAtPath[]): unknown {
  const own = entries.find((e) => e.path.length === 0)
  const inner = new Map<string, ValueAtPath[]>()
  for (const { path, value } of entries) {
    const [head, ...rest] = path
    if (head === undefined) continue
    inner.set(head, [...(inner.get(head) ?? []), { path: rest, value }])
  }
  if (own !== undefined && inner.size === 0) return own.value
  // fromEntries makes own keys, so a key named __proto__ stays a key.
  const object = Object.fromEntries([...inner].map(([key, under]) => [key, nested(under)]))
  return isMapping(own?.value) ? { ...own.value, ...object } : object
}

/** Every value under `value` that is not itself an object with keys in it. */
function leaves(value: unknown, path: readonly string[] = []): ValueAtPath[] {
  if (value === undefined) return []
  if (!isMapping(value) || Object.keys(value).length === 0) return [{ path, value }]
  return Object.entries(value).flatMap(([key, inner]) => leaves(inner, [...path, key]))
}

/**
 * Which `layers` the effective object `whole` was merged from, and whether it
 * holds a value that none of them has. Each value in it is traced to the
 * highest layer with an equal one, or, since the store may have normalized
 * it, to the highest layer that sets it at all. So a list that a store joins
 * from several layers is traced to the highest of them.
 */
function mergedFrom(
  whole: Record<string, unknown>,
  layers: readonly ExplainedLayer[],
): { from: Set<number>; filled: boolean } {
  const from = new Set<number>()
  let filled = false
  for (const { path, value } of leaves(whole)) {
    const each = layers.map((l) => (counts(l) ? valueAt(l.value, path) : undefined))
    const equal = lastIndex(each, (v) => isDeepStrictEqual(v, value))
    const source = equal !== -1 ? equal : lastIndex(each, (v) => v !== undefined)
    if (source === -1) filled = true
    else from.add(source)
  }
  return { from, filled }
}

/** `a`, `a and b`, `a, b and c`. */
function listed(words: readonly string[]): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`
}

/**
 * What gave the key its value: `top`, the last layer that sets the key and may
 * (-1 for none), every layer the value was merged `from`, and whether the
 * store `filled` in a value that no layer has. Only an object has several.
 */
function sourcesOf(
  layers: readonly ExplainedLayer[],
  value: unknown,
): { top: number; from: Set<number>; filled: boolean } {
  const top = lastIndex(layers, counts)
  if (top === -1) return { top, from: new Set(), filled: false }
  if (isMapping(layers[top]?.value) && isMapping(value)) {
    const { from, filled } = mergedFrom(value, layers)
    return { top, from: from.size > 0 ? from : new Set([top]), filled }
  }
  return { top, from: new Set([top]), filled: false }
}

/**
 * Why `layers` give the key its `value`, in one sentence. `clean` runs on each
 * layer name and note before it joins the sentence.
 */
function reasonFor(
  layers: readonly ExplainedLayer[],
  value: unknown,
  clean: (text: string) => string = (text) => text,
): string {
  const { top, from, filled } = sourcesOf(layers, value)
  const winner = layers[top]
  const ignored = layers.slice(top + 1).filter((l) => l.set && l.allowed === false)
  const names = layers.filter((_, i) => from.has(i)).map((l) => clean(l.layer))
  let reason =
    winner === undefined
      ? ignored.length > 0
        ? 'no layer allowed to set it sets it'
        : 'no layer sets it'
      : names.length > 1
        ? `merged from ${listed(names)}`
        : !from.has(top)
          ? `every value in it comes from ${names[0]}`
          : winner.layer === 'default' && layers.every((l, i) => i === top || !l.set)
            ? 'no file, environment variable or flag sets it, so the default applies'
            : layers.slice(top + 1).every((l) => !l.set)
              ? `${clean(winner.layer)} is the highest layer that sets it`
              : `${clean(winner.layer)} is the highest layer allowed to set it`
  if (filled) reason += '; what no layer sets is at its default'
  for (const l of ignored) {
    reason += `; ${clean(l.layer)} is ignored${l.note !== undefined ? ` (${clean(l.note)})` : ''}`
  }
  return reason
}

/**
 * The `config explain` answer for `layers`. The winner is the last layer that
 * sets the key and may. When its value and the effective one, `whole`, are
 * objects, the answer is `whole` and every layer it was merged from won.
 */
function explained(key: string, layers: readonly ConfigLayerValue[], whole: unknown) {
  const counted = layers.map((l) => ({ ...l, allowed: l.allowed !== false }))
  const winner = counted[lastIndex(counted, counts)]
  const value = isMapping(winner?.value) && isMapping(whole) ? whole : winner?.value
  const { from } = sourcesOf(counted, value)
  const names = counted.filter((_, i) => from.has(i)).map((l) => l.layer)
  const output = {
    key,
    ...(winner !== undefined ? { value } : {}),
    source: winner === undefined ? null : names.join(','),
    reason: reasonFor(counted, value),
    layers: counted.map((l, i) => ({
      layer: l.layer,
      set: l.set,
      ...(l.set ? { value: l.value } : {}),
      allowed: l.allowed,
      won: from.has(i),
      ...(l.note !== undefined ? { note: l.note } : {}),
      ...(l.file !== undefined ? { file: l.file } : {}),
      ...(l.envVar !== undefined ? { envVar: l.envVar } : {}),
    })),
  }
  return winner === undefined ? outcome(output, EXIT.error) : output
}
