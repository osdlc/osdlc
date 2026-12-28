/**
 * The `cargo` plugin: Rust `target/` directories nobody is building into, and
 * `target/*\/incremental` directories left by a checkout that has incremental
 * builds off.
 *
 * Detected when `cargo` is on PATH, a swept checkout has a `Cargo.toml`, or a
 * target is in no repository. It looks at the `target/` at the top of each
 * checkout and beside each `Cargo.toml` in it. One with a `CACHEDIR.TAG`, the
 * marker cargo writes in a `target/` it makes, is dated by the newest file in its
 * fingerprints (see {@link fingerprintsOf}). Cargo leaves the marker out of a folder that was
 * there before its first build, so one without it is judged by what else shows
 * that cargo filled it (see {@link unmarkedRows}).
 * Settings: `plugins.cargo.idleHours` (default {@link DEFAULT_IDLE_HOURS}).
 */

import { existsSync, lstatSync, readdirSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'

import { z } from 'zod'

import {
  artifactLegend,
  artifactPlugin,
  artifactRow,
  inside,
  refusedRow,
  unreadableRow,
  type ArtifactOptions,
  type Env,
  type Row,
} from './artifacts.ts'
import { anyCheckout, gitAt, gitCall, someOf, type Checkout } from './checkouts.ts'
import { fromLegend, shellQuote, SWEEP_AGAIN, type Legend } from './explain.ts'
import { errorText, hoursText, yieldToLimit } from './helpers.ts'
import { idleHoursSetting, present, type Kit, type Running } from './kit.ts'
import { PLUGIN_API, builtIn, definePlugin, type Plugin } from './types.ts'

/** The plugin's name: its candidates' `owner` and its entry under the config's `plugins`. */
export const CARGO_PLUGIN = 'cargo'

/** The refusal of a `target/` that holds files git tracks. */
const TRACKED_FILES = 'tracked-files'

/** The refusal of a `target/` that git could not be asked about. */
const GIT_UNKNOWN = 'git-unknown'

/** What the `cargo` plugin's refusals and holds mean, for a person. */
export const CARGO_LEGEND: Legend = {
  ...artifactLegend(CARGO_PLUGIN),
  [TRACKED_FILES]: {
    title: 'Holds files git tracks',
    means:
      'The repository tracks files in this target folder, so it is not only build output. It is not deleted.',
    todo: [
      { text: 'Move the tracked files out of it, or remove them from the repository' },
      SWEEP_AGAIN,
    ],
  },
  [GIT_UNKNOWN]: {
    title: 'Git could not say what is in it',
    means:
      'Git could not say whether the repository tracks files in this target folder, so it may not be only build output. It is not deleted.',
    todo: [{ text: 'Check that git status works in the checkout' }, SWEEP_AGAIN],
  },
  'held:unmarked': {
    title: 'May not be only build output',
    means:
      'Cargo did not mark this target folder as its own, and something about it leaves room for doubt. It is held for review and runs only when you pick it and allow the loss, since a build may not bring back all of it.',
    todo: [{ text: 'Look inside it, and pick it if it holds only build output' }],
  },
}

/** The folder the plugin cleans, and the file that detects it. */
export const CARGO_PROJECT = { dir: 'target', marker: 'Cargo.toml' } as const

/**
 * Whether incremental builds are off for `checkout`: `CARGO_INCREMENTAL`, then
 * `CARGO_BUILD_INCREMENTAL`, then `cargo config get build.incremental`, in cargo's
 * own order. Stable cargo refuses `config get`, so that step answers only on
 * nightly. An answer that cannot be read counts as on, so no row is made.
 */
export async function incrementalOff(env: Env, checkout: string): Promise<boolean> {
  const setting = (process.env.CARGO_INCREMENTAL ?? process.env.CARGO_BUILD_INCREMENTAL)
    ?.trim()
    .toLowerCase()
  if (setting === 'false' || setting === '0') return true
  if (setting === 'true' || setting === '1') return false
  try {
    const out = await env.kit.run(['cargo', 'config', 'get', 'build.incremental'], {
      cwd: checkout,
      // A checkout that pins a toolchain this machine lacks must not make rustup install it.
      env: { RUSTUP_AUTO_INSTALL: '0' },
      signal: env.ctx.signal,
    })
    return out.ok && /=\s*false\s*$/m.test(out.stdout)
  } catch {
    return false
  }
}

const subdirs = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => join(dir, e.name))

/** Whether `path` is a folder with something in it, or one that cannot be read; not a link to one. */
function filledDir(path: string): boolean {
  if (!present(path) || !lstatSync(path).isDirectory()) return false
  try {
    return readdirSync(path).length > 0
  } catch {
    return true
  }
}

/**
 * The folders in `profile` that cargo writes to at every build it does work in:
 * `.fingerprint/`, and since cargo 1.100 `build/<package>/<hash>/fingerprint/`.
 * A `target/` built before and after that change has both, the first one stale.
 */
function fingerprintsOf(profile: string): string[] {
  const build = join(profile, 'build')
  const units = filledDir(build) ? subdirs(build).flatMap(subdirs) : []
  return [join(profile, '.fingerprint'), ...units.map((u) => join(u, 'fingerprint'))].filter(
    filledDir,
  )
}

/** The profile directories: `target/<profile>` and, for `--target`, `target/<triple>/<profile>`. */
function profileDirs(target: string): string[] {
  const built = (dir: string): boolean => fingerprintsOf(dir).length > 0
  return subdirs(target).flatMap((d) => (built(d) ? [d] : subdirs(d).filter(built)))
}

/** Whether `path` is a file, a link to one included. */
const isFile = (path: string): boolean => present(path) && !lstatSync(path).isDirectory()

/** The files cargo puts at the top of a `target/` and of a platform's folder in it. */
const CARGO_FILES: ReadonlySet<string> = new Set([
  '.cargo-lock',
  '.future-incompat-report.json',
  '.rustc_info.json',
  '.rustdoc_fingerprint.json',
  'CACHEDIR.TAG',
  // Not cargo's, but macOS writes it in any folder a person opens.
  '.DS_Store',
])

/**
 * What is in `target` besides cargo's own files, the `profiles` cargo built and
 * empty folders. A folder counts by its fingerprints, never by its name: cargo
 * writes `release`, `doc`, `package` and `tmp`, but so may a person.
 */
function strangers(target: string, profiles: readonly string[]): string[] {
  const platforms = new Set(profiles.map(dirname).filter((dir) => dir !== target))
  const look = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const path = join(dir, e.name)
      if (platforms.has(path)) return look(path)
      const known = e.isDirectory()
        ? profiles.includes(path) || readdirSync(path).length === 0
        : CARGO_FILES.has(e.name)
      return known ? [] : [relative(target, path)]
    })
  return look(target).sort()
}

/** A `target/` being judged: `path`, in `checkout`, and what works in that checkout. */
interface Target {
  path: string
  checkout: string
  held: Running
}

/**
 * Why git keeps `t` from being deleted: files it tracks in it, such as a test
 * fixture, are not build output, and git that does not answer cannot say.
 */
async function gitRefusals(env: Env, t: Target): Promise<Row['blockers']> {
  const refuse = (code: string, reason: string): Row['blockers'] => [
    { code, reason, explain: fromLegend(CARGO_LEGEND, code, reason) },
  ]
  try {
    const [tracked] = await gitAt(env, t.checkout).lsFiles({ ...inTarget(env, t), cached: true })
    return tracked === undefined
      ? []
      : refuse(TRACKED_FILES, `git tracks files in it, such as ${tracked}`)
  } catch (err) {
    env.ctx.signal.throwIfAborted()
    return refuse(GIT_UNKNOWN, `git could not be asked: ${errorText(err)}`)
  }
}

/** A git call about what is in `t`. */
const inTarget = (env: Env, t: Target) => ({
  ...gitCall(env.ctx),
  // Whatever the case: on a disk that ignores it, a tracked `Target/` is this folder.
  paths: [`:(literal,icase)${relative(t.checkout, t.path).split(sep).join('/')}`],
})

/** Whether git ignores all of `t`; false when it cannot be asked, which {@link gitRefusals} refuses. */
async function ignoredByGit(env: Env, t: Target): Promise<boolean> {
  try {
    const loose = await gitAt(env, t.checkout).lsFiles({
      ...inTarget(env, t),
      others: true,
      excludeStandard: true,
      directory: true,
    })
    return loose.length === 0
  } catch {
    env.ctx.signal.throwIfAborted()
    return false
  }
}

/**
 * The row of a `target/` with no `CACHEDIR.TAG`. Something other than cargo made
 * the folder first, so it may hold more than cargo's files. With neither of
 * cargo's own traces, `.rustc_info.json` and a profile's fingerprints, it is
 * only a folder of that name: no row. It is a candidate when it has both, holds
 * nothing else (see {@link strangers}), and git ignores all of it. With less it
 * is held for review and costed `lost`, since a build may not bring all of it back.
 * It is dated by everything in it, not by its fingerprints alone.
 */
async function unmarkedRows(env: Env, t: Target): Promise<Row[]> {
  const { kit, idleHours: threshold } = env
  const profiles = profileDirs(t.path)
  const info = isFile(join(t.path, '.rustc_info.json'))
  if (!info && profiles.length === 0) return []

  let last
  try {
    last = kit.idle(t.path)
  } catch (err) {
    return [unreadableRow(kit, 'cargo-target', t.path, t.checkout, t.path, err)]
  }
  if (!last.unmeasured && (last.hours === null || last.hours < threshold)) return []

  const others = strangers(t.path, profiles)
  const doubts = [
    ...(info ? [] : ['it has no .rustc_info.json']),
    ...(profiles.length > 0 ? [] : ['no profile in it has cargo’s fingerprints']),
    ...(others.length === 0 ? [] : [`it holds ${someOf(others)}, which may not be cargo's`]),
    ...((await ignoredByGit(env, t)) ? [] : ['git does not ignore all of it']),
  ]

  const why = `${
    last.unmeasured
      ? 'when it last changed could not be measured in the time budget'
      : `nothing in it changed for ${hoursText(last.hours!)} hours (threshold ${threshold})`
  }; it has no CACHEDIR.TAG, ${doubts.length === 0 ? 'but cargo built into it' : `and ${doubts.join('; ')}`}`
  const row = artifactRow(env, {
    kind: 'cargo-target',
    cost: doubts.length === 0 ? undefined : 'lost',
    path: t.path,
    checkout: t.checkout,
    held: t.held,
    idle: !last.unmeasured,
    ...(last.unmeasured ? { unmeasured: true } : {}),
    why,
    notes: ['no CACHEDIR.TAG', ...doubts],
    hold:
      doubts.length === 0
        ? undefined
        : fromLegend(
            CARGO_LEGEND,
            'held:unmarked',
            `it has no CACHEDIR.TAG, and ${doubts.join('; ')}`,
            [
              {
                text: 'Pick it, if it holds only build output',
                flag: `--pick ${shellQuote(`artifact:${t.path}`)} --allow discard-user-data`,
              },
            ],
          ),
  })
  return [row]
}

/** The rows of a `target/` cargo marked as its own, for the project in the folder `project`. */
async function markedRows(env: Env, project: string, t: Target): Promise<Row[]> {
  const { kit, idleHours: threshold } = env
  const { held, checkout, path: target } = t
  const profiles = profileDirs(target)
  let last
  try {
    last = kit.idle(profiles.flatMap(fingerprintsOf))
  } catch (err) {
    const fingerprints = `a fingerprint folder in ${target}`
    return [unreadableRow(kit, 'cargo-target', target, checkout, fingerprints, err)]
  }
  const facts = { kind: 'cargo-target' as const, path: target, checkout, held }
  if (last.unmeasured) {
    return [
      artifactRow(env, {
        ...facts,
        idle: false,
        unmeasured: true,
        why: 'its last build could not be dated in the time budget',
      }),
    ]
  }
  if (last.hours !== null && last.hours >= threshold) {
    // An idle target/ takes its incremental directories with it.
    return [
      artifactRow(env, {
        ...facts,
        idle: true,
        why: `no build for ${hoursText(last.hours)} hours (threshold ${threshold})`,
      }),
    ]
  }
  const incremental = profiles.map((p) => join(p, 'incremental')).filter(present)
  if (incremental.length === 0 || !(await incrementalOff(env, project))) return []
  const rows: Row[] = []
  for (const path of incremental) {
    const dir = inside(checkout, relative(checkout, path))
    if (dir === null) {
      rows.push(refusedRow(kit, 'cargo-incremental', path, checkout))
      continue
    }
    if (!present(dir)) continue
    let since
    try {
      since = kit.idle(dir)
    } catch (err) {
      rows.push(unreadableRow(kit, 'cargo-incremental', dir, checkout, dir, err))
      continue
    }
    rows.push(
      artifactRow(env, {
        kind: 'cargo-incremental',
        path: dir,
        checkout,
        idle: !since.unmeasured && since.hours !== null && since.hours >= threshold,
        ...(since.unmeasured ? { unmeasured: true } : { hours: since.hours }),
        why: 'incremental builds are off for this checkout',
        held,
      }),
    )
  }
  return rows
}

/** The rows of the `target/` in `project`, the checkout itself or a folder below it. */
async function projectRows(env: Env, checkout: Checkout, project: string): Promise<Row[]> {
  const target = join(project, CARGO_PROJECT.dir)
  if (!present(target)) return []
  const top = project === checkout.path
  if (!top && !isFile(join(project, CARGO_PROJECT.marker))) return []
  const path = inside(checkout.path, relative(checkout.path, target))
  if (path === null) return [refusedRow(env.kit, 'cargo-target', target, checkout.path)]
  // Below the top, a link that stays inside leads to a folder found where it is.
  if (!top && lstatSync(target).isSymbolicLink()) return []
  const t = {
    path,
    checkout: checkout.path,
    held: env.kit.running({ in: checkout.path }, env.ctx),
  }
  let rows: Row[] = []
  if (existsSync(join(path, 'CACHEDIR.TAG'))) rows = await markedRows(env, project, t)
  // Cargo's traces in it are not enough without the project that made them.
  else if (isFile(join(project, CARGO_PROJECT.marker))) rows = await unmarkedRows(env, t)
  if (rows.length === 0) return []
  const refusals = await gitRefusals(env, t)
  return rows.map((row) => ({ ...row, blockers: [...row.blockers, ...refusals] }))
}

async function rowsOrThrow(env: Env, checkout: Checkout): Promise<Row[]> {
  const rows: Row[] = []
  for (const project of checkout.projects) {
    if (!present(join(project, CARGO_PROJECT.dir))) continue
    await yieldToLimit(env.ctx)
    try {
      rows.push(...(await projectRows(env, checkout, project)))
    } catch {
      // A target/ that cannot be read may hide recent work: no row for it.
    }
  }
  return rows
}

/** The `cargo` plugin on `kit`, or on a kit built from `opts`. Idle `target/` directories beside a `Cargo.toml`, and `incremental` directories where incremental builds are off. Settings: `idleHours`. */
export function cargoPlugin(opts: ArtifactOptions = {}, kit?: Kit): Plugin {
  const plugin = artifactPlugin(
    CARGO_PLUGIN,
    opts,
    (env) =>
      env.kit.onPath('cargo') ||
      anyCheckout(
        env,
        (c) => c.projects.length > 1 || existsSync(join(c.path, CARGO_PROJECT.marker)),
      ),
    rowsOrThrow,
    kit,
  )
  // Its own refusals and holds too; the same object, which the kit is tied to.
  plugin.legend = CARGO_LEGEND
  return builtIn(plugin)
}

/** The `cargo` plugin as the command line builds it. */
export const cargoDefinition = definePlugin({
  name: CARGO_PLUGIN,
  api: PLUGIN_API,
  settings: z.strictObject({ idleHours: idleHoursSetting }),
  legend: CARGO_LEGEND,
  create: ({ settings, kit }) => cargoPlugin({ idleHours: settings.idleHours }, kit),
})
