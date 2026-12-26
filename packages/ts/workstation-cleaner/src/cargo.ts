/**
 * The `cargo` plugin: Rust `target/` directories nobody is building into, and
 * `target/*\/incremental` directories left by a checkout that has incremental
 * builds off.
 *
 * Detected when `cargo` is on PATH, a swept checkout has a `Cargo.toml`, or a
 * target is in no repository. It looks at the `target/` at the top of each
 * checkout and beside each `Cargo.toml` in it, and counts one only with a
 * `CACHEDIR.TAG`, the marker cargo writes. Its idle time is the age of the newest
 * file under `target/*\/.fingerprint/`.
 * Settings: `plugins.cargo.idleHours` (default {@link DEFAULT_IDLE_HOURS}).
 */

import { existsSync, lstatSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'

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
import { anyCheckout, type Checkout } from './checkouts.ts'
import { hoursText, yieldToLimit } from './helpers.ts'
import { idleHoursSetting, present, type Kit, type Running } from './kit.ts'
import { PLUGIN_API, builtIn, definePlugin, type Plugin } from './types.ts'

/** The plugin's name: its candidates' `owner` and its entry under the config's `plugins`. */
export const CARGO_PLUGIN = 'cargo'

/** What the `cargo` plugin's refusals and holds mean, for a person. */
export const CARGO_LEGEND = artifactLegend(CARGO_PLUGIN)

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

/** The profile directories: `target/<profile>` and, for `--target`, `target/<triple>/<profile>`. */
const profileDirs = (target: string): string[] =>
  subdirs(target).flatMap((d) =>
    existsSync(join(d, '.fingerprint'))
      ? [d]
      : subdirs(d).filter((p) => existsSync(join(p, '.fingerprint'))),
  )

/** Whether `path` is a file, a link to one included. */
const isFile = (path: string): boolean => present(path) && !lstatSync(path).isDirectory()

/** A `target/` being judged: `path`, in `checkout`, and what works in that checkout. */
interface Target {
  path: string
  checkout: string
  held: Running
}

/** The rows of a `target/` cargo marked as its own, for the project in the folder `project`. */
async function markedRows(env: Env, project: string, t: Target): Promise<Row[]> {
  const { kit, idleHours: threshold } = env
  const { held, checkout, path: target } = t
  const profiles = profileDirs(target)
  let last
  try {
    last = kit.idle(profiles.map((p) => join(p, '.fingerprint')))
  } catch (err) {
    const fingerprints = join(target, '*', '.fingerprint')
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
  return existsSync(join(path, 'CACHEDIR.TAG')) ? markedRows(env, project, t) : []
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
