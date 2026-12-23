/**
 * `config list/get/set/unset/path`, the same in every tool. The tool supplies
 * a {@link ConfigStore} over its own files and schema. This module parses the
 * command line, picks the exit code and renders the answer.
 */

import { z } from 'zod'

import { closestMatches } from '@osdlc/config-layers/did-you-mean'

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
   * {@link cliOnlyKeys} check sees the key the store would write. The
   * adapters refuse a write of a key it answers `undefined` for.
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
   * Throws {@link ConfigUsageError} for an unknown key.
   * `options.dryRun` is passed only to a store with {@link dryRun}.
   */
  unset(
    ctx: CommandContext,
    layer: string,
    key: string,
    options?: { dryRun?: boolean },
  ): Promise<{ file: string; removed: boolean }>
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
  /** The effective value. Absent when no layer sets the key. */
  value: z.unknown().optional(),
  /** The layer whose value won, or null when no layer sets the key. */
  source: z.string().nullable(),
  /** Why that layer won, in one sentence. */
  reason: z.string(),
  /** Every layer, lowest precedence first. */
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
 * | `config unset <key>` | `{ key, layer, file }` | the key is not set in that layer |
 * | `config path` | `{ locations }` | never |
 * | `config explain <key>` | `{ key, value, source, reason, layers }` | no layer sets the key |
 *
 * `explain` is added when the store has an `explain` method, and `--dry-run`
 * on `set` and `unset` when it has `dryRun` (the answer then has
 * `dryRun: true`). A key is shown as the store's `resolveKey` names it. `get`
 * of a key below a listed setting reads it out of that setting's value. An
 * unknown key (one the store's `resolveKey` cannot resolve, or a
 * `ConfigUsageError` from the store) or a value of the wrong type is a usage
 * error (exit 2) for `get`, `set`, `unset` and `explain`. A known key with no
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
    if (resolved === undefined) throw new UsageError(`unknown setting: ${key}${unknownKey(key)}`)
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
        output.settings.map((s) => [
          s.key,
          JSON.stringify(s.value) ?? 'undefined',
          safeEach`(${s.source})`,
        ]),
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
      if (below.length > 0) {
        // fromEntries makes own keys, so a key named __proto__ stays a key.
        const value = Object.fromEntries(below.map((s) => [s.key.slice(key.length + 1), s.value]))
        return { key, value, source: [...new Set(below.map((s) => s.source))].join(',') }
      }
      throw new CommandError(`no value for ${key}${unknownKey(typed)}`)
    },
    text: (output) => safe(`${JSON.stringify(output.value)}\n`),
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
          throw new UsageError(`${err.message}${unknownKey(key)}`)
        throw err
      }
    },
    text: (o) =>
      safeEach`${o.file}: ${o.dryRun === true ? 'would set ' : ''}${o.key} = ${JSON.stringify(o.value)}\n`,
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
    exposureOf: ({ positionals }) => cliOnly(positionals[0]),
    async run({ flags, positionals }, ctx) {
      const layer = pickLayer(flags)
      const typed = positionals[0]!
      const key = known(typed)
      const dry = dryRunOf(flags)
      let result: { file: string; removed: boolean }
      try {
        result =
          store.dryRun === true
            ? await store.unset(ctx, layer, typed, dry)
            : await store.unset(ctx, layer, typed)
      } catch (err) {
        if (err instanceof ConfigUsageError) {
          throw new UsageError(`${err.message}${unknownKey(typed)}`)
        }
        throw err
      }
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
            'and why. A layer that may not set the key, such as a user-only key in a project ' +
            `file, is shown and marked ignored.${keyHelp}`,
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
                throw new UsageError(`${err.message}${unknownKey(key)}`)
              }
              throw err
            }
            warnAll(ctx, found.warnings)
            return explained(canonical(key), found.layers)
          },
          text(o) {
            const rows = o.layers.map((l) => [
              l.layer,
              l.set ? (JSON.stringify(l.value) ?? 'undefined') : '-',
              l.won
                ? 'wins'
                : !l.allowed && l.set
                  ? `ignored${l.note !== undefined ? `: ${l.note}` : ''}`
                  : l.set
                    ? 'overridden'
                    : '',
            ])
            const reason = reasonFor(
              o.layers,
              o.layers.findIndex((l) => l.won),
              safe,
            )
            const head = safeEach`${o.key} = ${JSON.stringify(o.value) ?? 'undefined'}  (${reason})\n`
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

/** The value at `path` under `value`, walking own keys of plain objects only; undefined when absent. */
function valueAt(value: unknown, path: readonly string[]): unknown {
  let cur = value
  for (const seg of path) {
    if (typeof cur !== 'object' || cur === null || Array.isArray(cur) || !Object.hasOwn(cur, seg)) {
      return undefined
    }
    cur = (cur as Record<string, unknown>)[seg]
  }
  return cur
}

/**
 * Why the layer at `won` won (-1 for none), in one sentence. `clean` runs on
 * each layer name and note before it joins the sentence.
 */
function reasonFor(
  layers: readonly {
    layer: string
    set: boolean
    allowed: boolean
    note?: string | undefined
  }[],
  won: number,
  clean: (text: string) => string = (text) => text,
): string {
  const winner = won === -1 ? undefined : layers[won]!
  const ignored = layers.slice(won + 1).filter((l) => l.set && !l.allowed)
  let reason =
    winner === undefined
      ? ignored.length > 0
        ? 'no layer allowed to set it sets it'
        : 'no layer sets it'
      : winner.layer === 'default' && layers.every((l, i) => i === won || !l.set)
        ? 'no file, environment variable or flag sets it, so the default applies'
        : won === layers.length - 1 || layers.slice(won + 1).every((l) => !l.set)
          ? `${clean(winner.layer)} is the highest layer that sets it`
          : `${clean(winner.layer)} is the highest layer allowed to set it`
  for (const l of ignored) {
    reason += `; ${clean(l.layer)} is ignored${l.note !== undefined ? ` (${clean(l.note)})` : ''}`
  }
  return reason
}

/** The `config explain` answer for `layers`: the winner is the last layer that sets the key and may. */
function explained(key: string, layers: readonly ConfigLayerValue[]) {
  const counted = layers.map((l) => ({ ...l, allowed: l.allowed !== false }))
  let won = -1
  counted.forEach((l, i) => {
    if (l.set && l.allowed) won = i
  })
  const winner = won === -1 ? undefined : counted[won]!
  const output = {
    key,
    ...(winner !== undefined ? { value: winner.value } : {}),
    source: winner?.layer ?? null,
    reason: reasonFor(counted, won),
    layers: counted.map((l, i) => ({
      layer: l.layer,
      set: l.set,
      ...(l.set ? { value: l.value } : {}),
      allowed: l.allowed,
      won: i === won,
      ...(l.note !== undefined ? { note: l.note } : {}),
      ...(l.file !== undefined ? { file: l.file } : {}),
      ...(l.envVar !== undefined ? { envVar: l.envVar } : {}),
    })),
  }
  return winner === undefined ? outcome(output, EXIT.error) : output
}
