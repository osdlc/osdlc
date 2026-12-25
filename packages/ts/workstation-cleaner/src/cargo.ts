/**
 * The `cargo` plugin: Rust `target/` directories nobody is building into, and
 * `target/*\/incremental` directories left by a checkout that has incremental
 * builds off.
 *
 * Detected when `cargo` is on PATH or a swept checkout has a `Cargo.toml`. A
 * `target/` counts only with a `CACHEDIR.TAG`, the marker cargo writes. Its
 * idle time is the age of the newest file under `target/*\/.fingerprint/`.
 * Settings: `plugins.cargo.idleHours` (default {@link DEFAULT_IDLE_HOURS}).
 */

import { existsSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'

import { z } from 'zod'

import {
  artifactLegend,
  artifactPlugin,
  artifactRow,
  checkoutsOf,
  inside,
  refusedRow,
  unreadableRow,
  type ArtifactOptions,
  type Checkout,
  type Env,
  type Row,
} from './artifacts.ts'
import { hoursText } from './helpers.ts'
import { idleHoursSetting, present, type Kit } from './kit.ts'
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

async function rowsOrThrow(env: Env, checkout: Checkout): Promise<Row[]> {
  const { kit, idleHours: threshold } = env
  const target = join(checkout.path, CARGO_PROJECT.dir)
  if (!present(target)) return []
  const safeTarget = inside(checkout.path, CARGO_PROJECT.dir)
  if (safeTarget === null) return [refusedRow(kit, 'cargo-target', target, checkout.path)]
  if (!existsSync(join(safeTarget, 'CACHEDIR.TAG'))) return []

  const held = kit.running({ in: checkout.path }, env.ctx)
  const profiles = profileDirs(safeTarget)
  let last
  try {
    last = kit.idle(profiles.map((p) => join(p, '.fingerprint')))
  } catch (err) {
    const fingerprints = join(safeTarget, '*', '.fingerprint')
    return [unreadableRow(kit, 'cargo-target', safeTarget, checkout.path, fingerprints, err)]
  }
  const facts = { kind: 'cargo-target' as const, path: safeTarget, checkout: checkout.path, held }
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
  if (!(await incrementalOff(env, checkout.path))) return []
  const rows: Row[] = []
  for (const profile of profiles) {
    const dir = inside(checkout.path, relative(checkout.path, join(profile, 'incremental')))
    if (dir === null) {
      rows.push(refusedRow(kit, 'cargo-incremental', join(profile, 'incremental'), checkout.path))
      continue
    }
    if (!present(dir)) continue
    let since
    try {
      since = kit.idle(dir)
    } catch (err) {
      rows.push(unreadableRow(kit, 'cargo-incremental', dir, checkout.path, dir, err))
      continue
    }
    rows.push(
      artifactRow(env, {
        kind: 'cargo-incremental',
        path: dir,
        checkout: checkout.path,
        idle: !since.unmeasured && since.hours !== null && since.hours >= threshold,
        ...(since.unmeasured ? { unmeasured: true } : { hours: since.hours }),
        why: 'incremental builds are off for this checkout',
        held,
      }),
    )
  }
  return rows
}

/** The `cargo` plugin on `kit`, or on a kit built from `opts`. Idle `target/` directories, and `incremental` directories where incremental builds are off. Settings: `idleHours`. */
export function cargoPlugin(opts: ArtifactOptions = {}, kit?: Kit): Plugin {
  return builtIn(
    artifactPlugin(
      CARGO_PLUGIN,
      opts,
      (env) =>
        env.kit.onPath('cargo') ||
        checkoutsOf(env).some((c) => existsSync(join(c.path, CARGO_PROJECT.marker))),
      rowsOrThrow,
      kit,
    ),
  )
}

/** The `cargo` plugin as the command line builds it. */
export const cargoDefinition = definePlugin({
  name: CARGO_PLUGIN,
  api: PLUGIN_API,
  settings: z.strictObject({ idleHours: idleHoursSetting }),
  legend: CARGO_LEGEND,
  create: ({ settings, kit }) => cargoPlugin({ idleHours: settings.idleHours }, kit),
})
