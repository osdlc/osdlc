/**
 * Descriptor to plugin (tier 1): {@link descriptorPlugin} turns a parsed
 * descriptor into a `definePlugin` value built only on the plugin kit, with
 * the same hooks a code plugin has. What each hook does: the "Descriptors"
 * section of the package README.
 *
 * Roots are self roots because a candidate may be the whole folder: `~/.npm`'s
 * root is `~/.npm` itself, so `delete` checks the folder again. A folder the
 * checks refuse is still listed, unmeasured and refused `outside-roots`. The
 * prune protest is D12; pointing the command at the checked folder is D13.
 * The variables a folder or lock uses on this OS (tier 2, {@link resolveVars})
 * are resolved once per survey, in detect.
 *
 * Idle time and size stay out of the evidence, as for `cargo` and `node`:
 * either may be unmeasured in one survey and measured in the next.
 */

import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, realpathSync, type Dirent } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { globRegExp } from '@osdlc/repo-cleaner'
import { z } from 'zod'

import {
  FOLDER_UNREADABLE,
  checkoutsOf,
  hoursText,
  liveBlockers,
  type Checkout,
} from '../artifacts.ts'
import { hostDirs } from '../config.ts'
import {
  ExplainedError,
  type Explanation,
  type Legend,
  legendEntry,
  SWEEP_AGAIN,
} from '../explain.ts'
import { COST_DESCRIPTIONS, type CostDescription } from '../cost.ts'
import {
  DISCOVER_LIMIT_MS,
  atAccountHome,
  errorText,
  realAbove,
  runFailure,
  yieldToLimit,
} from '../helpers.ts'
import { containsIgnored, coveredBy } from '../ignore.ts'
import { DEFAULT_IDLE_HOURS, idleHoursSetting, present, type Idle, type Kit } from '../kit.ts'
import { containedIn, isLink, linkedCheckouts, realOr, rootProblem, within } from '../roots.ts'
import { DELETE_LIMIT_MS, HOOK_LIMIT_MS, OUTSIDE_ROOTS } from '../run.ts'
import {
  PLUGIN_API,
  definePlugin,
  type Candidate,
  type Ctx,
  type DeleteResult,
  type MaybePromise,
  type Objection,
  type Plugin,
  type PluginDefinition,
  type Root,
  type SettingSource,
} from '../types.ts'
import {
  DEFAULT_MAX_ENTRIES,
  FolderSchema,
  isFolder,
  braceExpansions,
  type Descriptor,
  type DescriptorCandidate,
  type Os,
  type ProjectEntry,
} from './schema.ts'
import {
  VAR_COMMAND_LIMIT_MS,
  fillTemplate,
  forOs,
  resolveVars,
  varRefs,
  type Vars,
} from './vars.ts'

/** The protest on a prune whose program is not on PATH, or older than its `minVersion`; `--allow no-prune-tool` removes the folder instead (D12). */
export const NO_PRUNE_TOOL = 'no-prune-tool'

/** The first `x.y.z` in `text`, such as a program's `--version` output, as numbers; null when it has none. */
function versionIn(text: string): [number, number, number] | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(text)
  return m === null ? null : [Number(m[1]), Number(m[2]), Number(m[3])]
}

/** Whether version `v` is `min` or later. */
const atLeast = (v: readonly number[], min: readonly number[]): boolean => {
  for (let i = 0; i < 3; i++) if (v[i] !== min[i]) return v[i]! > min[i]!
  return true
}

/** The refusal while an `inUse` process runs or lock exists. */
export const IN_USE = 'in-use'

/** The refusal of a folder that two entries give, since which of them would delete it is not clear. */
export const DUPLICATE_ENTRY = 'duplicate-entry'

/**
 * What each code, hold, note and failure of a descriptor plugin means, for a
 * person; `<name>` in a flag stands for the plugin's name ({@link descriptorLegend}).
 */
const ENGINE_LEGEND: Legend = {
  [IN_USE]: {
    title: 'The tool is in use',
    means:
      'A program this plugin watches is running, or its lock file exists, so the tool may be writing its folders. Every folder of this plugin is refused while it is.',
    todo: [{ text: 'Wait for the tool to finish, or quit it, then sweep again' }, SWEEP_AGAIN],
  },
  'in-use:lock': {
    title: 'A lock file exists',
    means:
      "The tool's lock file exists, so it may be writing its folders. Every folder of this plugin is refused while it does.",
    todo: [
      { text: 'Wait for the tool to finish. If none runs, the lock may be stale: remove it' },
      SWEEP_AGAIN,
    ],
  },
  'in-use:lock-unknown': {
    title: 'Lock not checked',
    means:
      "Where the tool's lock file is depends on a variable with no value, so the lock cannot be checked. Every folder of this plugin is refused.",
    todo: [
      {
        text: "Set the variable to the tool's folder in the config",
        flag: 'plugins.<name>.vars.<var>',
      },
      SWEEP_AGAIN,
    ],
  },
  'process-table-unreadable': {
    title: 'Running programs unknown',
    means:
      'The list of running programs could not be read, so whether the tool runs is not known. It is not removed.',
    todo: [{ text: 'Run the survey again' }, SWEEP_AGAIN],
  },
  'live-process': {
    title: 'Something runs in the checkout',
    means:
      'A process is working in the checkout this build folder belongs to, so it may be building into it. It is not removed.',
    todo: [{ text: 'Stop the processes named, then sweep again' }, SWEEP_AGAIN],
  },
  [FOLDER_UNREADABLE]: {
    title: 'Folder cannot be read',
    means:
      'Part of the folder could not be read, so when it last changed is not known and it may hide recent use. It is never removed while it cannot be read.',
    todo: [{ text: "Check the folder's permissions, then sweep again" }, SWEEP_AGAIN],
  },
  [OUTSIDE_ROOTS]: {
    title: 'Folder not allowed',
    means:
      "The folder this plugin would clean fails its checks: it is not inside the home folder, holds or sits in workstation-cleaner's own folders, or is a folder never cleaned, such as the home folder itself. It is listed and refused.",
    todo: [
      {
        text: 'If the folder comes from a variable and you trust it, set that variable in the config',
        flag: 'plugins.<name>.vars',
      },
    ],
  },
  [NO_PRUNE_TOOL]: {
    title: 'Prune tool missing',
    means:
      'This folder is pruned by a program that removes only part of it, and that program is not on PATH or is too old to have the prune. Allowing it removes the whole folder instead, for every folder in the plan with this code.',
    todo: [{ text: 'Install or upgrade the program named, so only part of the folder is removed' }],
  },
  [DUPLICATE_ENTRY]: {
    title: 'Two entries give one folder',
    means:
      "Two entries of this plugin's descriptor give the same folder, so which rules delete it is not clear. Both are refused. This is a descriptor bug.",
    todo: [{ text: 'Fix the descriptor, or leave the plugin out', flag: '--skip-plugin <name>' }],
  },
  'held:entry': {
    title: 'Held by its descriptor',
    means:
      'The descriptor marks this kind of folder for review: it is never in the default run, even when idle. It runs only when you pick it.',
    todo: [{ text: 'Pick it if you want it removed', flag: '--pick <id>' }],
  },
  'held:recent': {
    title: 'Changed lately',
    means:
      'Something in the folder changed within the idle threshold, so it may be in use. It is held for review and runs only when you pick it.',
    todo: [
      {
        text: 'Wait until it has sat unused longer, or pick it if you know it is unused',
        flag: '--pick <id>',
      },
      { text: 'Or lower the threshold', flag: 'plugins.<name>.idleHours' },
    ],
  },
  'held:rest': {
    title: 'Some matches changed lately',
    means:
      'These are the matches past the most one run lists one by one, taken as one row. Some of them changed within the idle threshold, so the row is held for review.',
    todo: [{ text: 'Pick it if you want them all removed', flag: '--pick <id>' }],
  },
  'held:unreadable': {
    title: 'Folder cannot be read',
    means:
      'Part of the folder could not be read, so when it last changed is not known. It is listed and refused, so a pick does not run it.',
    todo: [{ text: "Check the folder's permissions, then sweep again" }],
  },
  'held:refused': {
    title: 'Folder not allowed',
    means:
      'The folder fails the checks every descriptor folder must pass, so nothing in it is measured or removed. It is listed so you see why.',
    todo: [
      {
        text: 'If the folder comes from a variable and you trust it, set that variable in the config',
        flag: 'plugins.<name>.vars',
      },
    ],
  },
  'note:system': {
    title: 'Needs root',
    means:
      'This descriptor describes data that only root can clean (system: true). workstation-cleaner does not clean it, so the plugin never runs.',
  },
  'note:superseded': {
    title: 'Another plugin runs instead',
    means: 'A built-in plugin covers the same folders and runs, so this one is left out.',
  },
  'note:var-missing': {
    title: 'A folder left out',
    means:
      'A folder or lock of this plugin depends on a variable with no value, so it is left out. The rest of the plugin runs.',
    todo: [
      { text: 'Set the variable to the folder in the config', flag: 'plugins.<name>.vars.<var>' },
    ],
  },
  'fail:refused-now': {
    title: 'Refused at delete time',
    means:
      'Right before the delete, the folder was looked at again and no longer passes: it changed, is in use, or its entry no longer gives it.',
    todo: [SWEEP_AGAIN],
  },
  'fail:symlink': {
    title: 'Now a link',
    means: 'The folder is now a symbolic link. Links are not followed, so it was not removed.',
    todo: [SWEEP_AGAIN],
  },
  'fail:rest-unlisted': {
    title: 'Matches not listed',
    means:
      "The last survey did not list this row's matches as the plan had them, so none was removed.",
    todo: [SWEEP_AGAIN],
  },
  'fail:rest-partial': {
    title: 'Some matches not removed',
    means:
      'Only part of the matches were removed. The message lists which were and why the others were not.',
    todo: [{ text: 'Read the message, fix its cause, then sweep and clean again' }],
  },
  'fail:command': {
    title: 'The prune command failed',
    means:
      'The command that prunes the folder did not succeed. The message says how it failed; it may have removed part of the folder.',
    todo: [{ text: 'Run the command yourself to see its output, then clean again' }],
  },
  'fail:not-folder': {
    title: 'Not a folder',
    means: "The step names no folder of this plugin's. This is a bug; nothing was removed.",
  },
}

/** `legend` with `<name>` in each flag as `name`. */
const named = (legend: Legend, name: string): Legend =>
  Object.fromEntries(
    Object.entries(legend).map(([code, x]) => [
      code,
      x.todo === undefined
        ? x
        : {
            ...x,
            todo: x.todo.map((t) =>
              t.flag === undefined ? t : { ...t, flag: t.flag.replaceAll('<name>', name) },
            ),
          },
    ]),
  )

/** The legend of the descriptor plugin `name`: what each of its codes, holds, notes and failures means. */
export const descriptorLegend = (name: string): Legend => named(ENGINE_LEGEND, name)

/**
 * `legend`'s entry for `key` with this row's facts: `why`, and each `<k>` in
 * a todo's flag replaced by `fill[k]`.
 */
const tellOf = (
  legend: Legend,
  key: string,
  why?: string,
  fill: Readonly<Record<string, string>> = {},
): Explanation => legendEntry(legend, key, why, { fill })

/** Folders never walked into when looking for `project` build folders. */
const NOT_WALKED = new Set(['.git', 'node_modules', 'target'])

export interface DescriptorOptions {
  /** The OS whose `paths` apply. Default: this one. */
  os?: Os | undefined
  /**
   * Whether the code plugin `plugin` runs this time: detected, enabled and not
   * skipped. A descriptor whose `supersededBy` runs doesn't. Default: whether
   * survey has found it active (`ctx.running`), which holds only the plugins
   * before this one in survey's list: put a descriptor after the plugin of its
   * `supersededBy`, as `findPlugins` does, or that plugin counts as not running.
   */
  runs?: ((plugin: string, ctx: Ctx) => MaybePromise<boolean>) | undefined
  /** workstation-cleaner's own folders, which no path may contain. Default: `hostDirs(env)`. */
  ownDirs?: readonly string[] | undefined
}

/** The descriptor `paths` OS for a `process.platform` value. */
export const osOf = (platform: string): Os =>
  platform === 'darwin' ? 'macos' : platform === 'win32' ? 'windows' : 'linux'

/** Why the descriptor never runs, for a note; undefined when it may. */
export function skipReason(d: Descriptor): string | undefined {
  return d.system === true
    ? 'skipped: it describes data that needs root (system: true), which workstation-cleaner does not clean'
    : undefined
}

/**
 * Why `path`, one of a descriptor's folders, may not be cleaned, or null when
 * it may. It must pass the core's check of a self root ({@link rootProblem}),
 * sit strictly inside `home` unless it is `trusted` (from a variable set in the
 * config, or an `XDG_*` folder the environment sets), and neither hold nor sit
 * inside workstation-cleaner's own folders. Judged on the path as given and on its
 * real path, as the filesystem spells it.
 */
export function pathProblem(
  path: string,
  at: {
    home: string
    targets: readonly string[]
    checkouts: readonly string[]
    ownDirs: readonly string[]
    trusted?: boolean | undefined
  },
): string | null {
  const root = rootProblem(path, { ...at, linked: at.checkouts }, true)
  if (root !== null) return root
  if (at.trusted !== true && containedIn([at.home], path) === null) {
    return 'it is not inside the home folder'
  }
  for (const own of at.ownDirs) {
    const [outer, inner] = [realAbove(path), realAbove(own)]
    if (within(outer, inner)) return `it holds workstation-cleaner's own folder ${own}`
    if (within(inner, outer)) return `it is inside workstation-cleaner's own folder ${own}`
  }
  return null
}

/**
 * The folders of `checkout` that a `project` walk covers: all of a linked
 * worktree, but of a primary checkout only the targets inside it, since a
 * target inside a repository holds only what is inside the target.
 */
function walkedIn(checkout: Checkout, targets: readonly string[]): string[] {
  if (!checkout.primary || targets.some((t) => within(t, checkout.path))) return [checkout.path]
  return targets.filter((t) => within(checkout.path, t))
}

/** A glob's parts, one per level, and whether a trailing `/` takes folders only. */
interface GlobParts {
  parts: RegExp[]
  foldersOnly: boolean
}

/** The `{a,b}` alternatives of `glob`, each as it is written when it has none. */
const alternatives = (glob: string): string[] => braceExpansions(glob) ?? [glob]

/** Each of `glob`'s `{a,b}` alternatives, by its parts. */
const globParts = (glob: string): GlobParts[] =>
  alternatives(glob).map((alt) => ({
    parts: alt
      .split(/[/\\]/)
      .filter((p) => p !== '' && p !== '.')
      .map((p) => globRegExp(p)),
    foldersOnly: /[/\\]$/.test(alt),
  }))

/** A marker as one pattern: an entry name that any of its `{a,b}` alternatives matches. */
const markerRegExp = (marker: string): RegExp =>
  new RegExp(
    alternatives(marker)
      .map((alt) => `(?:${globRegExp(alt).source})`)
      .join('|'),
  )

/** The type of an entry, as a `Dirent` or `lstat` gives it. */
type EntryType = Pick<Dirent, 'isDirectory' | 'isSymbolicLink'>

/**
 * Whether the entry `name` matches level `i` of `glob`: by name, not a link,
 * and a folder unless it is the last level and the glob has no trailing `/`.
 * `type` gives the entry's own type, read only once the name matches;
 * undefined when it is gone.
 */
function levelMatches(
  glob: GlobParts,
  i: number,
  name: string,
  type: () => EntryType | undefined,
): boolean {
  if (!glob.parts[i]!.test(name)) return false
  const t = type()
  if (t === undefined || t.isSymbolicLink()) return false
  return (i === glob.parts.length - 1 && !glob.foldersOnly) || t.isDirectory()
}

/**
 * Whether `path`, below `folder`, is a match of `glob` there by the rules of
 * {@link globMatches}, reading only the entries on its way.
 */
function isGlobMatch(folder: string, glob: readonly GlobParts[], path: string): boolean {
  const rel = relative(folder, path)
  if (rel === '' || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) return false
  const names = rel.split(sep)
  return glob.some((g) => {
    if (names.length !== g.parts.length) return false
    let at = folder
    return names.every((n, i) => {
      at = join(at, n)
      return levelMatches(g, i, n, () => lstatSync(at, { throwIfNoEntry: false }))
    })
  })
}

/**
 * The entries under `folder` that `glob` matches, sorted. Each `/`-separated
 * part matches one level; a trailing `/` takes folders only; `{a,b}` takes
 * either. Links are neither matched nor walked through.
 */
export function globMatches(folder: string, glob: string): string[] {
  const found = new Set<string>()
  for (const alt of globParts(glob)) for (const m of altMatches(folder, alt)) found.add(m)
  return [...found].sort()
}

function altMatches(folder: string, glob: GlobParts): string[] {
  let level = [folder]
  for (const i of glob.parts.keys()) {
    const next: string[] = []
    for (const dir of level) {
      let entries: Dirent[]
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const e of entries)
        if (levelMatches(glob, i, e.name, () => e)) next.push(join(dir, e.name))
    }
    level = next
  }
  return level
}

/** How a candidate is deleted: by the tool's command, or by removing the folder. */
type Action = 'command' | 'remove'

/**
 * What a candidate's evidence holds: its folder, and the `candidates` entry it
 * came from and how it is deleted, or the `project` entry and its checkout.
 */
type Evidence = {
  path: string
  /** For the candidate of the glob matches past `maxEntries`: how many, and a digest of their paths. */
  rest?: { matches: number; digest: string }
  candidate?: number
  action?: Action
  project?: number
  checkout?: string
}

/** One candidate and what its owner objects to. */
interface Row {
  candidate: Candidate
  objections: Array<Pick<Objection, 'level' | 'code' | 'reason' | 'explain'>>
  /** For `project` rows: the checkout whose processes refuse it. */
  checkout?: string
  /** For the candidate of the glob matches past `maxEntries`: each of them. Kept out of the evidence, which a huge cache would flood. */
  rest?: string[]
}

/**
 * A folder set for a variable in the config: under home or absolute, and
 * passing the checks on a descriptor's folders (no `..`, not a home folder or
 * a root), since it is trusted.
 */
const varSetting = z
  .string()
  .regex(/^(~[/\\]|\/|[A-Za-z]:[/\\])/, 'must start with ~/ or be absolute')
  .pipe(FolderSchema)

/**
 * The descriptor plugin's settings: `idleHours`, and for a descriptor that
 * declares variables, `vars` with one optional folder for each. A tier 1
 * descriptor has no `vars`, so `settings.vars` is then always undefined.
 */
type DescriptorSettings = z.ZodObject<{
  idleHours: typeof idleHoursSetting
  vars: z.ZodOptional<z.ZodObject<Record<string, z.ZodOptional<typeof varSetting>>>>
}>

const settingsFor = (d: Descriptor): DescriptorSettings => {
  const base = z.strictObject({ idleHours: idleHoursSetting })
  if (d.vars === undefined) return base as unknown as DescriptorSettings
  const each = Object.keys(d.vars).map((v) => [
    v,
    varSetting
      .optional()
      .describe(
        `A folder for \${${v}}; it wins over the descriptor's sources and may sit outside the home folder.`,
      ),
  ])
  return base.extend({ vars: z.strictObject(Object.fromEntries(each)).optional() })
}

/** The `project` entry at `index`, with its marker compiled. */
interface Project {
  entry: ProjectEntry
  index: number
  marker: RegExp
}

const digestOf = (paths: readonly string[]): string =>
  createHash('sha256').update(paths.join('\0')).digest('hex')

/** The costliest of `costs`. */
const costliest = (costs: readonly CostDescription[]): CostDescription =>
  COST_DESCRIPTIONS[Math.max(...costs.map((c) => COST_DESCRIPTIONS.indexOf(c)))]!

// What git says of the targets' checkouts, once per survey for every descriptor:
// a survey's hooks share its targets, and each survey makes its own list.
const linkedOf = new WeakMap<readonly string[], string[]>()
const checkoutsOfRun = new WeakMap<readonly string[], Checkout[]>()

/** Why a folder whose idle time cannot be read is left alone. */
const UNREADABLE = 'it cannot be read now'

/** A folder that is there but whose idle time cannot be read, and why. */
interface Unreadable {
  unreadable: string
}

/** The refusal of a folder that cannot be read; see {@link FOLDER_UNREADABLE}. */
const unreadableObjection = (path: string, why: string): Row['objections'][number] => ({
  level: 'refuse',
  code: FOLDER_UNREADABLE,
  reason: `${path} cannot be read: ${why}`,
})

/** A row's idle time against its threshold: out of the time budget, or idle or not, and its size. */
type Measured =
  | { unmeasured: true }
  | { unmeasured: false; hours: number | null; idle: boolean; bytes: number | null }

/** The candidate fields `m` sets: unmeasured, or its size and held when it is not idle. */
const idleFields = (m: Measured): { unmeasured?: true; bytes?: number; held?: true } =>
  m.unmeasured
    ? { unmeasured: true }
    : { ...(m.bytes === null ? {} : { bytes: m.bytes }), ...(m.idle ? {} : { held: true }) }

/** `hours` against `threshold`, after `idleWord` when `idle` and `changedWord` when not. */
const sinceText = (
  hours: number,
  idle: boolean,
  threshold: number,
  [idleWord, changedWord]: readonly [string, string],
): string =>
  `${idle ? idleWord : changedWord} ${hoursText(hours)} hours${idle ? '' : ' ago'} (threshold ${threshold})`

/**
 * The plugin for the descriptor `d`, named `name` (its file name). Settings:
 * `idleHours`, and `vars` for a descriptor that declares variables, where a
 * name it doesn't declare is an error.
 */
export function descriptorPlugin(
  name: string,
  d: Descriptor,
  opts: DescriptorOptions = {},
): PluginDefinition<DescriptorSettings> {
  return definePlugin({
    name,
    api: PLUGIN_API,
    legend: descriptorLegend(name),
    settings: settingsFor(d),
    idleHoursOf: (idleHours, source) =>
      [
        ...d.candidates.map((c) => ({
          part: c.glob === undefined ? c.path : `${c.path}/${c.glob}`,
          own: c.idleHours,
        })),
        ...(d.project ?? []).map((p) => ({
          part: `${p.dir} beside ${p.marker}`,
          own: p.idleHours,
        })),
      ]
        .filter((p) => p.own !== undefined)
        .map((p) => ({ part: p.part, idleHours: entryIdleHours(p.own, idleHours, source) }))
        // A part the setting overrides, or that its own value leaves at the setting, adds nothing.
        .filter((p) => p.idleHours !== idleHours),
    create: ({ settings, sources, kit, env }) =>
      engine(name, d, kit, {
        home: env.HOME ?? homedir(),
        os: opts.os ?? osOf(process.platform),
        idleHours: settings.idleHours ?? DEFAULT_IDLE_HOURS,
        // A setting given with no source raises an entry's value, as the one that deletes less.
        idleHoursFrom:
          sources !== undefined
            ? (sources.idleHours ?? 'default')
            : settings.idleHours === undefined
              ? 'default'
              : 'shared',
        runs: opts.runs ?? ((plugin, ctx) => ctx.running?.includes(plugin) === true),
        ownDirs: opts.ownDirs ?? ownDirsOf(env),
        env,
        vars: settings.vars,
      }),
  })
}

/** workstation-cleaner's own folders for `env`, or why they could not be found: then no path passes. */
const ownDirsOf = (env: Readonly<Record<string, string | undefined>>): string[] | Error => {
  try {
    const dirs = hostDirs({ ...env })
    return [dirs.config, dirs.state, dirs.logs]
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err))
  }
}

/**
 * The idle threshold of an entry whose own `idleHours` is `own`, given the
 * plugin's `idleHours` setting and where it came from. The plugin's own entry
 * in the config wins; the top-level setting can only raise the entry's value;
 * the default leaves it. An entry with none takes the setting.
 */
const entryIdleHours = (own: number | undefined, setting: number, from: SettingSource): number =>
  own === undefined || from === 'config'
    ? setting
    : from === 'shared'
      ? Math.max(own, setting)
      : own

interface EngineAt {
  home: string
  os: Os
  idleHours: number
  idleHoursFrom: SettingSource
  runs: NonNullable<DescriptorOptions['runs']>
  ownDirs: readonly string[] | Error
  env: Readonly<Record<string, string | undefined>>
  /** The config's `vars`: trusted folders. */
  vars?: Readonly<Record<string, string | undefined>> | undefined
}

/**
 * One of a descriptor's folders, resolved; trusted when a config value, or an
 * `XDG_*` folder the environment sets that passes the folder checks, gave it,
 * the latter only for the account's own home.
 */
type Folder = { path: string; trusted: boolean }

/** Why the variable `missing` has no value, for a note: each source tried and why it gave none. */
function missingText(key: string, missing: string, vars: Readonly<Vars>): string {
  const tried = Object.hasOwn(vars, missing) ? vars[missing]!.tried : []
  const why = tried.map((t) => `${t.source}: ${t.failed}`).join('; ')
  return `${key} is left out: \${${missing}} has no value${why === '' ? '' : ` (${why})`}`
}

function engine(name: string, d: Descriptor, kit: Kit, at: EngineAt): Plugin {
  const legend = descriptorLegend(name)
  const tell = (key: string, why?: string, fill?: Readonly<Record<string, string>>): Explanation =>
    tellOf(legend, key, why, fill)
  /** The error `message`, told as the legend's `key`. */
  const failure = (key: string, message: string): ExplainedError =>
    new ExplainedError(message, tell(key, message))
  /** `c` with why it is held, as the legend's `key`, when it is held. */
  const heldAs = (c: Candidate, key: string): Candidate =>
    c.held === true ? { ...c, heldBecause: tell(key, c.why, { id: c.id }) } : c
  /** The run's home: the core's, else the one the plugin was created with. */
  const homeOf = (ctx: Pick<Ctx, 'home'>): string => ctx.home ?? at.home

  const pathTemplates = Object.entries(d.paths).flatMap(([key, perOs]) => {
    const template = forOs(perOs, at.os)
    return template === undefined ? [] : [[key, template] as const]
  })
  const lockTemplates = d.inUse?.locks ?? []
  // resolveVars resolves the variables these use in turn as their sources
  // need them, and gives those alone: the ones `detect` shows.
  const used = [...pathTemplates.map(([, t]) => t), ...lockTemplates].flatMap(varRefs)

  // The folders by their name in `paths`, and the lock files, as the last
  // survey filled them, for the home `filledFor`; undefined until a survey runs.
  let folders = new Map<string, Folder>()
  let locks: string[] = []
  // Each lock whose variable has no value, and why: the in-use check cannot be
  // made, so it refuses every candidate.
  let unknownLocks: Array<{ reason: string; variable: string }> = []
  let filledFor: string | undefined
  // Why each entry with a `minVersion` can't run its command this survey: its
  // program is older, or says no version. Absent while the program will do.
  let tooOld = new Map<DescriptorCandidate, string>()
  // Why the last survey left folders or locks out; undefined when it left none out.
  let leftOut: string | undefined
  // The first variable with no value that left a folder out.
  let leftOutVar: string | undefined

  /** Resolves the variables and fills the folders and locks with them; returns every variable's outcome. */
  const refresh = async (ctx: Ctx): Promise<Vars> => {
    const home = homeOf(ctx)
    // The `XDG_*` the plugin was created with are its own home's, not another's,
    // and trusted only for the account's own home: a throwaway HOME inherits them.
    const ownHome =
      (ctx.home === undefined || resolve(ctx.home) === resolve(at.home)) &&
      atAccountHome(home, ctx.accountHome)
    const vars = await resolveVars(d.vars ?? {}, {
      home,
      os: at.os,
      env: at.env,
      config: at.vars,
      ...(ownHome ? { trustsXdg: isFolder } : {}),
      kit,
      signal: ctx.signal,
      only: used,
    })
    const why: string[] = []
    const missingVars: string[] = []
    const next = new Map<string, Folder>()
    for (const [key, template] of pathTemplates) {
      const filled = fillTemplate(template, vars, home)
      if ('missing' in filled) {
        why.push(missingText(key, filled.missing, vars))
        missingVars.push(filled.missing)
      } else next.set(key, filled)
    }
    folders = next
    const unknown: string[] = []
    const unknownVars: string[] = []
    locks = lockTemplates.flatMap((lock) => {
      const filled = fillTemplate(lock, vars, home)
      if (!('missing' in filled)) return [filled.path]
      why.push(missingText(`the lock ${lock}`, filled.missing, vars))
      unknown.push(`the lock ${lock} cannot be checked: \${${filled.missing}} has no value`)
      unknownVars.push(filled.missing)
      missingVars.push(filled.missing)
      return []
    })
    unknownLocks = unknown.map((reason, i) => ({ reason, variable: unknownVars[i]! }))
    leftOut = why.length === 0 ? undefined : why.join('; ')
    leftOutVar = missingVars[0]
    tooOld = await versionsShort(home, ctx.signal)
    filledFor = home
    return vars
  }

  /** Each entry whose program, on PATH, is older than its `minVersion` or says no version, and why. */
  const versionsShort = async (
    home: string,
    signal: AbortSignal,
  ): Promise<Map<DescriptorCandidate, string>> => {
    const out = new Map<DescriptorCandidate, string>()
    // What each program's --version printed, or why it printed nothing.
    const said = new Map<string, Promise<{ text: string } | { failed: string }>>()
    const versionOf = (program: string): Promise<{ text: string } | { failed: string }> => {
      let p = said.get(program)
      if (p === undefined) {
        const limit = VAR_COMMAND_LIMIT_MS
        p = kit.run([program, '--version'], { signal, cwd: home, timeoutMs: limit }).then(
          (r) => {
            if (r.ok) return { text: r.stdout }
            if (r.reason === 'timeout') return { failed: `timed out after ${limit / 1000} s` }
            const { how, said } = runFailure(r)
            return { failed: said === '' ? how : `${how}: ${said}` }
          },
          (err: unknown) => ({ failed: `did not run: ${errorText(err)}` }),
        )
        said.set(program, p)
      }
      return p
    }
    for (const entry of d.candidates) {
      const program = entry.command?.[0]
      if (entry.minVersion === undefined || program === undefined || !kit.onPath(program)) continue
      const min = versionIn(entry.minVersion)!
      const answer = await versionOf(program)
      const v = 'text' in answer ? versionIn(answer.text) : null
      if ('failed' in answer) out.set(entry, `${program} --version failed (${answer.failed})`)
      else if (v === null) out.set(entry, `${program} --version says no version`)
      else if (!atLeast(v, min)) {
        out.set(
          entry,
          `${program} ${v.join('.')} is older than ${entry.minVersion}, the first with this prune`,
        )
      }
    }
    return out
  }

  /** Resolves the variables if no survey has yet for the run's home. */
  const ready = async (ctx: Ctx): Promise<void> => {
    if (filledFor !== homeOf(ctx)) await refresh(ctx)
  }

  // The `project` entries, each with its marker compiled once.
  const projects: Project[] = (d.project ?? []).map((entry, index) => ({
    entry,
    index,
    marker: markerRegExp(entry.marker),
  }))

  const problems = (ctx: Ctx) => {
    const out = new Map<string, string | null>()
    const own = at.ownDirs
    if (own instanceof Error) {
      for (const key of folders.keys()) {
        out.set(key, `workstation-cleaner's own folders could not be found: ${own.message}`)
      }
      return out
    }
    const checkouts = linkedOf.get(ctx.targets) ?? linkedCheckouts(ctx.targets)
    linkedOf.set(ctx.targets, checkouts)
    const where = { home: homeOf(ctx), targets: ctx.targets, checkouts, ownDirs: own }
    for (const [key, { path, trusted }] of folders) {
      out.set(key, pathProblem(path, { ...where, trusted }))
    }
    return out
  }

  /** The checkouts of the targets' repositories, primary first, ignored ones left out. */
  const checkoutsNow = (ctx: Ctx): Checkout[] => {
    const all =
      checkoutsOfRun.get(ctx.targets) ??
      checkoutsOf({ kit, git: undefined, idleHours: at.idleHours, ctx })
    checkoutsOfRun.set(ctx.targets, all)
    return all.filter((c) => present(c.path))
  }

  /**
   * How long `path` has sat unchanged: a folder by everything in it, a file (a
   * glob may match one) by itself. Throws when it is gone, before or while it is
   * measured, so it gives no row: the kit reads a gone folder as an empty one.
   */
  const idleOf = (path: string): Idle => {
    if (!present(path)) throw new Error(`${path} is gone`)
    const idle = kit.idle(path)
    if (!present(path)) throw new Error(`${path} is gone`)
    return idle
  }

  const thresholdOf = (entry: { idleHours?: number | undefined }): number =>
    entryIdleHours(entry.idleHours, at.idleHours, at.idleHoursFrom)

  const projectThreshold = (builds: readonly Project[]): number =>
    Math.max(...builds.map((p) => thresholdOf(p.entry)))

  const actionOf = (entry: DescriptorCandidate): Action =>
    entry.command !== undefined && kit.onPath(entry.command[0]!) && !tooOld.has(entry)
      ? 'command'
      : 'remove'

  /**
   * `path`'s idle time, or why it cannot be read while it is there: it may hide
   * recent changes. Null when it is gone, before or while it is measured. One
   * that cannot be told to be there or gone counts as there.
   */
  const readIdle = (path: string): Idle | Unreadable | null => {
    try {
      return idleOf(path)
    } catch (err) {
      let there: boolean
      try {
        there = present(path)
      } catch {
        there = true
      }
      return there ? { unreadable: errorText(err) } : null
    }
  }

  /**
   * `path`'s idle time against `threshold`, and its size when it was measured;
   * why not when it cannot be read ({@link readIdle}), or null when it is gone.
   */
  const measure = (path: string, threshold: number): Measured | Unreadable | null => {
    const idle = readIdle(path)
    if (idle === null || 'unreadable' in idle) return idle
    if (idle.unmeasured) return { unmeasured: true }
    const idleNow = idle.hours === null || idle.hours >= threshold
    return { unmeasured: false, hours: idle.hours, idle: idleNow, bytes: kit.size(path) }
  }

  /** One folder's row: a whole folder, or one glob match. */
  const folderRow = (
    entry: DescriptorCandidate,
    index: number,
    path: string,
    action: Action,
  ): Row | null => {
    const prune = entry.command !== undefined && entry.removes !== 'all'
    const objections: Row['objections'] = []
    if (prune && action === 'remove') {
      const why = tooOld.get(entry) ?? `${entry.command![0]} is not on PATH`
      objections.push({
        level: 'protest',
        code: NO_PRUNE_TOOL,
        reason: `${why} to prune it; --allow ${NO_PRUNE_TOOL} removes the whole folder instead`,
      })
    }
    const evidence: Evidence = { path, candidate: index, action }
    const base = {
      kind: name,
      path,
      costDescription: entry.costDescription,
      evidence,
      ...(entry.held === true ? { held: true } : {}),
    }
    if (prune && action === 'command') {
      // A prune removes only part of the folder: no idle check.
      const bytes = kit.size(path)
      const part =
        entry.removes === 'old' ? 'what is older than its age limit' : 'what nothing uses'
      return {
        objections,
        candidate: heldAs(
          kit.candidate({
            ...base,
            why: `${entry.command!.join(' ')} removes only ${part}`,
            ...(bytes === null ? {} : { bytes }),
          }),
          'held:entry',
        ),
      }
    }
    const threshold = thresholdOf(entry)
    const m = measure(path, threshold)
    if (m === null) return null
    if ('unreadable' in m) {
      return {
        objections: [...objections, unreadableObjection(path, m.unreadable)],
        candidate: heldAs(
          kit.candidate({
            ...base,
            why: `when it last changed is not known: it cannot be read (${m.unreadable})`,
            held: true,
          }),
          'held:unreadable',
        ),
      }
    }
    const how =
      action === 'command' ? `${entry.command!.join(' ')} empties it` : 'removed as a folder'
    const since = m.unmeasured
      ? 'when it last changed could not be measured in the time budget'
      : m.hours === null
        ? 'it holds no file'
        : sinceText(m.hours, m.idle, threshold, ['nothing changed in it for', 'it changed'])
    return {
      objections,
      candidate: heldAs(
        kit.candidate({ ...base, why: `${since}; ${how}`, ...idleFields(m) }),
        entry.held === true ? 'held:entry' : 'held:recent',
      ),
    }
  }

  /**
   * Build folders beside a marker under `walk`, in `checkout`, for every
   * `project` entry in one walk. A folder that `isWalk` has a walk of its own.
   */
  const projectRows = async (
    checkout: string,
    walk: string,
    isWalk: (path: string) => boolean,
    ctx: Ctx,
  ): Promise<Row[]> => {
    const rows: Row[] = []
    let read = 0
    const visit = async (dir: string): Promise<void> => {
      // A yield costs a timer tick, so a long walk yields every so many folders.
      if (++read % 256 === 0) await yieldToLimit(ctx)
      let found: Dirent[]
      try {
        found = readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      const files = found.filter((e) => !e.isDirectory()).map((e) => e.name)
      const here = projects.filter((p) => files.some((f) => p.marker.test(f)))
      for (const e of found) {
        if (!e.isDirectory() || e.isSymbolicLink()) continue
        const path = join(dir, e.name)
        if (isWalk(path)) continue
        const builds = here.filter((p) => p.entry.dir === e.name)
        if (builds.length > 0) {
          await yieldToLimit(ctx)
          const row = projectRow(builds, checkout, path)
          if (row !== null) rows.push(row)
        } else if (!NOT_WALKED.has(e.name) && !e.name.startsWith('.')) await visit(path)
      }
    }
    await visit(walk)
    // In `project` order, as one walk per entry listed them.
    const order = (r: Row): number => (r.candidate.evidence as Evidence).project ?? 0
    return rows.sort((x, y) => order(x) - order(y))
  }

  /** The row for the build folder at `path` that each of `builds` gives: by the highest of their thresholds, at the highest of their costs. */
  const projectRow = (builds: readonly Project[], checkout: string, path: string): Row | null => {
    if (containedIn([checkout], path) === null) return null
    const threshold = projectThreshold(builds)
    const m = measure(path, threshold)
    if (m === null) return null
    const marker = builds.map((p) => p.entry.marker).join(' and ')
    const base = {
      kind: name,
      path,
      costDescription: costliest(builds.map((p) => p.entry.costDescription)),
      evidence: { path, project: builds[0]!.index, checkout } satisfies Evidence,
    }
    if ('unreadable' in m) {
      return {
        checkout,
        objections: [unreadableObjection(path, m.unreadable)],
        candidate: heldAs(
          kit.candidate({
            ...base,
            why: `a ${marker} build folder whose last change is not known: it cannot be read (${m.unreadable})`,
            held: true,
          }),
          'held:unreadable',
        ),
      }
    }
    const since = m.unmeasured
      ? 'whose last change could not be measured in the time budget'
      : m.hours === null
        ? 'that holds no file'
        : sinceText(m.hours, m.idle, threshold, ['unchanged for', 'changed'])
    return {
      checkout,
      objections: [],
      candidate: heldAs(
        kit.candidate({ ...base, why: `a ${marker} build folder ${since}`, ...idleFields(m) }),
        'held:recent',
      ),
    }
  }

  /** Every row now: past a glob's `maxEntries`, the rest as one row. */
  const rowsNow = async (ctx: Ctx): Promise<Row[]> => {
    let refused: Map<string, string | null> | undefined
    const rows: Row[] = []
    const reported = new Set<string>()
    for (const [index, entry] of d.candidates.entries()) {
      const folder = folders.get(entry.path)?.path
      if (folder === undefined || !present(folder)) continue
      const action = actionOf(entry)
      refused ??= problems(ctx)
      const problem = refused.get(entry.path) ?? null
      if (problem !== null) {
        // Listed once, so `status` says why, but nothing under it is measured.
        if (reported.has(folder)) continue
        reported.add(folder)
        rows.push({
          objections: [{ level: 'refuse', code: OUTSIDE_ROOTS, reason: `${folder}: ${problem}` }],
          candidate: heldAs(
            kit.candidate({
              kind: name,
              path: folder,
              why: `refused: ${problem}`,
              costDescription: entry.costDescription,
              held: true,
              evidence: { path: folder, candidate: index, action },
            }),
            'held:refused',
          ),
        })
        continue
      }
      await yieldToLimit(ctx)
      if (entry.glob === undefined) {
        const row = folderRow(entry, index, folder, action)
        if (row !== null) rows.push(row)
        continue
      }
      const matches = globMatches(folder, entry.glob).filter(
        (match) => containedIn([folder], match) !== null,
      )
      const max = entry.maxEntries ?? DEFAULT_MAX_ENTRIES
      for (const match of matches.slice(0, max)) {
        await yieldToLimit(ctx)
        const row = folderRow(entry, index, match, action)
        if (row !== null) rows.push(row)
      }
      if (matches.length > max) {
        // The core checks only the candidate's own path against the ignore list.
        const ignore = ctx.ignore ?? []
        const left = matches
          .slice(max)
          .filter(
            (m) => coveredBy(m, ignore) === undefined && containsIgnored(m, ignore) === undefined,
          )
        await yieldToLimit(ctx)
        const row = restRow(entry, index, folder, left, max, action)
        if (row !== null) rows.push(row)
      }
    }
    if (projects.length > 0) {
      // By real path, each with its own walk: one inside another is walked once.
      const walks = new Map<string, { checkout: string; walk: string }>()
      for (const checkout of checkoutsNow(ctx)) {
        for (const walk of walkedIn(checkout, ctx.targets)) {
          const real = realOr(walk)
          if (!walks.has(real)) walks.set(real, { checkout: checkout.path, walk })
        }
      }
      const names = new Set([...walks.keys()].map((real) => basename(real)))
      const isWalk = (path: string): boolean => names.has(basename(path)) && walks.has(realOr(path))
      for (const { checkout, walk } of walks.values()) {
        rows.push(...(await projectRows(checkout, walk, isWalk, ctx)))
      }
    }
    return rows
  }

  /**
   * The glob matches past `maxEntries`, combined into one candidate at the
   * first of them that removes each, since the core lets only a path
   * candidate remove folders. Held when any of them changed within the
   * threshold. All of them together get the time of one measurement, for idle
   * and then for size: past it they are unmeasured, or of unknown size. That
   * time is checked between matches, so each phase may run up to one more
   * match's measurement past it. One that cannot be read is not deleted.
   */
  const restRow = (
    entry: DescriptorCandidate,
    index: number,
    folder: string,
    matches: readonly string[],
    max: number,
    action: Action,
  ): Row | null => {
    const threshold = thresholdOf(entry)
    const read: string[] = []
    let changed = 0
    let unmeasured = false
    let late = kit.overBudget()
    for (const match of matches) {
      unmeasured = late()
      if (unmeasured) break
      let idle
      try {
        idle = idleOf(match)
      } catch {
        continue
      }
      read.push(match)
      unmeasured = idle.unmeasured
      if (idle.unmeasured) break
      if (idle.hours !== null && idle.hours < threshold) changed++
    }
    const [path] = matches
    if (path === undefined || (read.length === 0 && !unmeasured)) return null
    let bytes: number | null = unmeasured ? null : 0
    late = kit.overBudget()
    for (const match of read) {
      if (bytes === null) break
      const size = late() ? null : kit.size(match)
      bytes = size === null ? null : bytes + size
    }
    const since = unmeasured
      ? 'when they last changed could not be measured in the time budget'
      : changed === 0
        ? `none changed in ${threshold} hours`
        : `${changed} changed in the last ${threshold} hours`
    const evidence: Evidence = {
      path: folder,
      rest: { matches: matches.length, digest: digestOf(matches) },
      candidate: index,
      action,
    }
    return {
      objections: [],
      rest: [...matches],
      candidate: heldAs(
        kit.candidate({
          kind: name,
          path,
          why: `${matches.length} matches of ${entry.glob} past the first ${max}, from this one on, as one; ${since}; each removed as a folder`,
          costDescription: entry.costDescription,
          evidence,
          ...(bytes === null ? {} : { bytes }),
          ...(unmeasured ? { unmeasured: true } : {}),
          ...(entry.held === true || changed > 0 ? { held: true } : {}),
        }),
        entry.held === true ? 'held:entry' : 'held:rest',
      ),
    }
  }

  /**
   * `found` by id, each folder that two of them give refused in both, since
   * which of their entries would delete it is not clear; of two with one id,
   * the first.
   */
  const byId = (found: readonly Row[]): Map<string, Row> => {
    const out = new Map<string, Row>()
    const giver = new Map<string, Row>()
    for (const row of found) {
      for (const path of row.rest ?? [row.candidate.path!]) {
        const real = realOr(path)
        const had = giver.get(real)
        giver.set(real, had ?? row)
        if (had === undefined) continue
        for (const r of [had, row]) {
          if (r.objections.some((o) => o.code === DUPLICATE_ENTRY)) continue
          r.objections.push({
            level: 'refuse',
            code: DUPLICATE_ENTRY,
            reason: `two entries of ${name} give ${path}; which one deletes it is not clear`,
          })
        }
      }
      if (!out.has(row.candidate.id)) out.set(row.candidate.id, row)
    }
    return out
  }

  /** The `inUse` objections now: a running process or a lock file refuses every candidate. */
  const inUseNow = (ctx: Ctx): Row['objections'] => {
    const out: Row['objections'] = []
    // One process may match several of the names.
    const names = new Set<string>()
    let unknown: string | undefined
    for (const program of d.inUse?.processes ?? []) {
      const found = kit.running(program, ctx)
      for (const n of found.names) names.add(n)
      unknown = found.unknown
      if (unknown !== undefined) break
    }
    if (names.size > 0) {
      const reason = `running: ${[...names].join(', ')}`
      out.push({ level: 'refuse', code: IN_USE, reason, explain: tell(IN_USE, reason) })
    }
    if (unknown !== undefined)
      out.push(...refusing(liveBlockers({ names: [], processes: [], unknown })))
    for (const file of locks) {
      if (present(file)) {
        const reason = `the lock ${file} exists`
        out.push({ level: 'refuse', code: IN_USE, reason, explain: tell('in-use:lock', reason) })
      }
    }
    for (const { reason, variable } of unknownLocks) {
      out.push({
        level: 'refuse',
        code: IN_USE,
        reason,
        explain: tell('in-use:lock-unknown', reason, { var: variable }),
      })
    }
    return out
  }

  /** What blocks deleting a `project` row now: a busy process in its checkout. */
  const liveIn = (checkout: string, ctx: Ctx): Row['objections'] =>
    refusing(liveBlockers(kit.running({ in: checkout }, ctx)))

  /** Each folder that passes the checks: the plugin's roots, each a self root. */
  const rootPaths = (refused: Map<string, string | null>): string[] => {
    const out = new Set<string>()
    for (const [key, { path }] of folders) if (refused.get(key) === null) out.add(path)
    return [...out]
  }

  /** Whether `dir` holds an entry, not a folder, that `marker` matches. */
  const marked = (dir: string, marker: RegExp): boolean => {
    try {
      return readdirSync(dir, { withFileTypes: true }).some(
        (e) => !e.isDirectory() && marker.test(e.name),
      )
    } catch {
      return false
    }
  }

  /**
   * Why `path`, of `c`, is no longer as idle as the plan had it, or null: one
   * the plan ran as idle may not have changed within `threshold` hours since,
   * nor be unmeasured now, by the rules of `checkAgain` (`../helpers.ts`).
   * A held one a person picked skips the check, since it was held for not
   * being idle, unless it is held by its entry's `held` or, by the core, as
   * `lost`: `held` does not say why, so those are checked like any other.
   */
  const notIdle = (
    c: Candidate,
    path: string,
    threshold: number,
    entryHeld = false,
  ): string | null => {
    let idle
    try {
      idle = idleOf(path)
    } catch {
      return UNREADABLE
    }
    if (idle.unmeasured) {
      return c.unmeasured === true ? null : 'it could not be measured idle in the time budget now'
    }
    const pickedHeld = c.held === true && !entryHeld && c.costDescription !== 'lost'
    return !pickedHeld && idle.hours !== null && idle.hours < threshold
      ? `it is no longer idle: it changed ${hoursText(idle.hours)} hours ago (threshold ${threshold})`
      : null
  }

  /**
   * Why the candidate `c`, which deletes `paths`, may not be deleted now, or
   * null: the entry that gave it must still give it, under the same checks
   * and deleted the same way, as idle as the plan had it, and nothing in
   * `inUse`, or for a build folder in its checkout, may be running. The idle
   * check of a combined candidate is {@link removeRest}'s.
   */
  const refusal = (c: Candidate, paths: readonly string[], ctx: Ctx): string | null => {
    const ev = c.evidence as Evidence
    const live: Row['objections'] = []
    let idle: string | null = null
    if (ev.project !== undefined) {
      const path = paths[0]!
      const project = projects[ev.project]
      const checkout = ev.checkout
      if (project === undefined || checkout === undefined) return 'no project entry gives it now'
      const { entry, marker } = project
      const now = checkoutsNow(ctx).find((x) => x.path === checkout)
      if (now === undefined) return `${checkout} is not a checkout of the targets`
      if (containedIn(walkedIn(now, ctx.targets), path) === null) {
        return `it is not inside ${checkout} and the targets`
      }
      if (basename(path) !== entry.dir || !marked(dirname(path), marker)) {
        return `it is no longer a ${entry.dir} folder beside ${entry.marker}`
      }
      const builds = projects.filter(
        (p) => p.entry.dir === entry.dir && marked(dirname(path), p.marker),
      )
      idle = notIdle(c, path, projectThreshold([project, ...builds]))
      live.push(...liveIn(checkout, ctx))
    } else {
      const refused = problems(ctx)
      const now = rootPaths(refused)
      // Of a combined candidate, the reason names the match at fault.
      const named = (p: string): string => (ev.rest === undefined ? 'it' : p)
      const realNow = new Set(now.map(realOr))
      for (const p of paths) {
        if (!realNow.has(realOr(p)) && containedIn(now, p) === null) {
          return `${named(p)} is not inside ${name}'s roots`
        }
      }
      const entry = d.candidates[ev.candidate ?? -1]
      const folder = entry === undefined ? undefined : folders.get(entry.path)?.path
      if (entry === undefined || folder === undefined) return 'no candidate entry gives it now'
      const problem = refused.get(entry.path) ?? null
      if (problem !== null) return problem
      const glob = entry.glob === undefined ? undefined : globParts(entry.glob)
      for (const p of paths) {
        if (glob === undefined ? p !== folder : !isGlobMatch(folder, glob, p)) {
          return `${named(p)} is no longer ${entry.glob === undefined ? folder : `a match of ${entry.glob} in ${folder}`}`
        }
      }
      if (actionOf(entry) !== ev.action) return 'how it would be deleted changed since the plan'
      // A prune removes only part of the folder: no idle check.
      const prune = entry.removes !== 'all' && ev.action === 'command'
      if (!prune && ev.rest === undefined) {
        idle = notIdle(c, paths[0]!, thresholdOf(entry), entry.held === true)
      }
    }
    if (idle !== null) return idle
    const busy = [...inUseNow(ctx), ...live]
    return busy.length === 0 ? null : busy.map((b) => b.reason).join('; ')
  }

  let rows = new Map<string, Row>()

  /**
   * Removes the matches of the combined candidate `c` that the last survey
   * listed: none of them when one is no longer idle, and each checked once
   * more right before it goes. One that cannot be read or removed does not stop
   * the others; one that changed meanwhile does. Throws, with what was removed,
   * when not all of them were.
   */
  const removeRest = async (c: Candidate, ctx: Ctx): Promise<DeleteResult> => {
    const ev = c.evidence as Evidence
    const matches = rows.get(c.id)?.rest
    if (matches === undefined || digestOf(matches) !== ev.rest?.digest) {
      throw failure(
        'fail:rest-unlisted',
        `${c.id} was not deleted: the last survey did not list its matches`,
      )
    }
    const left = matches.filter(present)
    const allGone: DeleteResult = {
      text: `already gone: every match of ${c.id}`,
      outcome: 'already-gone',
    }
    if (left.length === 0) return allGone
    const link = left.find(isLink)
    if (link !== undefined) {
      throw failure('fail:symlink', `${link} is now a symlink; it is not followed`)
    }
    const why = refusal(c, left, ctx)
    if (why !== null) throw failure('fail:refused-now', `${c.id} was not deleted: ${why}`)
    const entry = d.candidates[ev.candidate!]!
    const threshold = thresholdOf(entry)
    const kept: string[] = []
    const idle: string[] = []
    for (const p of left) {
      await yieldToLimit(ctx)
      if (!present(p)) continue
      const changed = notIdle(c, p, threshold, entry.held === true)
      if (changed === null) idle.push(p)
      else if (changed === UNREADABLE) kept.push(`${p}: ${changed}`)
      else throw failure('fail:refused-now', `${c.id} was not deleted: ${p}: ${changed}`)
    }
    // Every one went while it was checked.
    if (idle.length === 0 && kept.length === 0) return allGone
    const done: DeleteResult[] = []
    const fails: string[] = []
    let untried = idle.length
    for (const p of idle) {
      try {
        await yieldToLimit(ctx)
      } catch (err) {
        fails.push(errorText(err))
        break
      }
      untried--
      const changed = present(p) ? notIdle(c, p, threshold, entry.held === true) : null
      if (changed !== null) fails.push(`${p}: ${changed}`)
      if (changed !== null && changed !== UNREADABLE) break
      if (changed !== null) continue
      try {
        done.push(kit.removeFolder(p, ctx))
      } catch (err) {
        fails.push(`${p}: ${errorText(err)}`)
      }
    }
    if (fails.length === 0 && done.length > 0) {
      const removed = done.filter((r) => r.outcome === 'removed')
      // Freed is said only when every folder removed was measured.
      const freed = removed.every((r) => r.freed !== undefined)
        ? removed.reduce((sum, r) => sum + r.freed!, 0)
        : undefined
      return {
        text: [...done.map((r) => r.text), ...kept.map((k) => `left ${k}`)].join('; '),
        outcome: removed.length === 0 ? 'already-gone' : 'removed',
        ...(freed === undefined ? {} : { freed }),
      }
    }
    throw failure(
      'fail:rest-partial',
      [
        `removed ${done.length} of ${left.length} matches`,
        ...done.map((r) => r.text),
        ...[...fails, ...kept].map((f) => `not removed: ${f}`),
        ...(untried === 0 ? [] : [`${untried} not tried`]),
      ].join('; '),
    )
  }

  // detect's limit covers every variable's commands and file reads, and each
  // `minVersion` program's --version, as if they ran one at a time, each to its limit.
  const slowSources =
    Object.values(d.vars ?? {})
      .flat()
      .filter((s) => 'command' in s || 'file' in s).length +
    new Set(d.candidates.filter((c) => c.minVersion !== undefined).map((c) => c.command![0])).size

  return {
    name,
    legend,
    limits: {
      discover: DISCOVER_LIMIT_MS,
      detect: Math.max(HOOK_LIMIT_MS, (slowSources + 1) * VAR_COMMAND_LIMIT_MS),
    },
    async detect(ctx) {
      const skip = skipReason(d)
      if (skip !== undefined)
        return { active: false, note: skip, explain: tell('note:system', skip) }
      if (d.supersededBy !== undefined && (await at.runs(d.supersededBy, ctx)) === true) {
        const note = `skipped: the plugin ${d.supersededBy} runs instead`
        return { active: false, note, explain: tell('note:superseded', note) }
      }
      // When the onPath conditions alone leave it inactive, no variable is resolved.
      const missingProgram = (c: { onPath?: string | undefined }): boolean =>
        c.onPath !== undefined && !kit.onPath(c.onPath)
      if (
        d.detect?.all?.some(missingProgram) === true ||
        d.detect?.any?.every(missingProgram) === true
      ) {
        return false
      }
      const vars = await refresh(ctx)
      const holds = (c: { onPath?: string | undefined; exists?: string | undefined }): boolean => {
        if (c.onPath !== undefined) return kit.onPath(c.onPath)
        const folder = c.exists === undefined ? undefined : folders.get(c.exists)?.path
        return folder !== undefined && present(folder)
      }
      const active = (): boolean => {
        if (d.detect?.all !== undefined) return d.detect.all.every(holds)
        if (d.detect?.any !== undefined) return d.detect.any.some(holds)
        return [...folders.values()].some((f) => present(f.path))
      }
      const none = Object.keys(vars).length === 0
      if (leftOut === undefined && none) return active()
      const explain =
        leftOut === undefined
          ? undefined
          : tell('note:var-missing', leftOut, leftOutVar === undefined ? {} : { var: leftOutVar })
      return {
        active: active(),
        ...(leftOut === undefined ? {} : { note: leftOut, explain }),
        ...(none ? {} : { vars }),
      }
    },
    async roots(ctx): Promise<Root[]> {
      await ready(ctx)
      return rootPaths(problems(ctx)).map((path) => ({ path, self: true }))
    },
    async discover(ctx) {
      await ready(ctx)
      rows = byId(await rowsNow(ctx))
      return [...rows.values()].map((r) => r.candidate)
    },
    object(all, ctx) {
      const mine = all.filter((c) => c.owner === name && rows.has(c.id))
      if (mine.length === 0) return []
      const inUse = inUseNow(ctx)
      const live = new Map<string, Row['objections']>()
      return mine.flatMap((c) => {
        const row = rows.get(c.id)!
        let extra = inUse
        if (row.checkout !== undefined) {
          if (!live.has(row.checkout)) live.set(row.checkout, liveIn(row.checkout, ctx))
          extra = [...inUse, ...live.get(row.checkout)!]
        }
        return [...row.objections, ...extra].map((o) => ({ ...o, by: name, candidate: c.id }))
      })
    },
    async delete(c, ctx) {
      await ready(ctx)
      const ev = c.evidence as Evidence
      if (ev.rest !== undefined) return removeRest(c, ctx)
      const path = c.path
      if (path === undefined) throw failure('fail:not-folder', `${c.id} is not a folder`)
      if (isLink(path))
        throw failure('fail:symlink', `${path} is now a symlink; it is not followed`)
      if (!present(path)) return { text: `already gone: ${path}`, outcome: 'already-gone' }
      const why = refusal(c, [path], ctx)
      if (why !== null) throw failure('fail:refused-now', `${path} was not deleted: ${why}`)
      if (ev.action === 'command') {
        return runCommand(
          kit,
          d.candidates[ev.candidate!]!,
          path,
          c.bytes ?? null,
          homeOf(ctx),
          ctx,
          legend,
        )
      }
      return kit.removeFolder(path, ctx)
    },
  }
}

const refusing = (blockers: ReturnType<typeof liveBlockers>): Row['objections'] =>
  blockers.map((b) => ({ level: 'refuse' as const, ...b }))

const bytesText = (n: number | null): string => (n === null ? 'an unknown size' : `${n} bytes`)

/**
 * Runs `entry`'s command from `home`, `{path}` read as `path`'s real path in
 * every argument and `env` value. `before` is the size the survey measured.
 */
async function runCommand(
  kit: Kit,
  entry: DescriptorCandidate,
  path: string,
  before: number | null,
  home: string,
  ctx: Ctx,
  legend: Legend,
): Promise<DeleteResult> {
  let real: string
  try {
    real = realpathSync(path)
  } catch (err) {
    if (!present(path)) return { text: `already gone: ${path}`, outcome: 'already-gone' }
    throw err
  }
  // By a function: in a replacement string, a `$` in the folder's name has a meaning of its own.
  const fill = (text: string): string => text.replaceAll('{path}', () => real)
  const argv = entry.command!.map(fill)
  const env = Object.fromEntries(Object.entries(entry.env ?? {}).map(([k, v]) => [k, fill(v)]))
  const r = await kit.run(argv, { signal: ctx.signal, cwd: home, env, timeoutMs: DELETE_LIMIT_MS })
  if (!r.ok) {
    const { how, said } = runFailure(r)
    // Only a command that did not start is sure to have removed nothing.
    const partial =
      r.neverExited === true && r.reason !== 'spawn'
        ? '; it may have removed part of the folder'
        : ''
    const text = `${argv.join(' ')} failed (${how}${partial})${said === '' ? '' : `: ${said}`}`
    throw new ExplainedError(text, tellOf(legend, 'fail:command', text))
  }
  const after = kit.size(real)
  const text = `ran ${argv.join(' ')}; ${bytesText(before)} before, ${bytesText(after)} after`
  // Only two measures say what it freed; the one before is the survey's.
  if (before === null || after === null) return { text }
  const freed = Math.max(0, before - after)
  return { text, outcome: freed === 0 ? 'freed-nothing' : 'removed', freed }
}
