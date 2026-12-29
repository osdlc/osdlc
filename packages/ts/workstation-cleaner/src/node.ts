/**
 * The `node` plugin: `node_modules` in linked worktrees nobody is working in.
 *
 * Detected when a swept checkout has a `package.json`, or a target is in
 * no repository. A linked worktree's
 * `node_modules` is a candidate when no process works in the worktree and its
 * newest file outside `node_modules`, `.git` and `target` is older than the
 * threshold. The primary checkout's `node_modules` is never a row.
 * Settings: `plugins.node.idleHours` (default {@link DEFAULT_IDLE_HOURS}).
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { z } from 'zod'

import {
  artifactLegend,
  artifactPlugin,
  artifactRow,
  gitRefusals,
  inside,
  refusedRow,
  unreadableRow,
  type ArtifactOptions,
  type Env,
  type Row,
} from './artifacts.ts'
import { anyCheckout, type Checkout } from './checkouts.ts'
import { hoursText } from './helpers.ts'
import { idleHoursSetting, present, type Kit } from './kit.ts'
import { PLUGIN_API, builtIn, definePlugin, type Plugin } from './types.ts'

/** The plugin's name: its candidates' `owner` and its entry under the config's `plugins`. */
export const NODE_PLUGIN = 'node'

/** What the `node` plugin's refusals and holds mean, for a person. */
export const NODE_LEGEND = artifactLegend(NODE_PLUGIN)

/** The folder the plugin cleans, and the file beside it that it needs. */
export const NODE_PROJECT = { dir: 'node_modules', marker: 'package.json' } as const

const PNPM_NOTE =
  'node_modules/.pnpm is mostly hard links into the pnpm store; deleting it frees less than the size shown'

const SKIPPED = new Set(['node_modules', '.git', 'target'])

async function rowOrThrow(env: Env, checkout: Checkout): Promise<Row[]> {
  const { kit, idleHours: threshold } = env
  if (checkout.primary || !existsSync(join(checkout.path, NODE_PROJECT.marker))) return []
  const modules = join(checkout.path, NODE_PROJECT.dir)
  if (!present(modules)) return []
  const safe = inside(checkout.path, NODE_PROJECT.dir)
  if (safe === null) return [refusedRow(kit, 'node-modules', modules, checkout.path)]

  let since
  try {
    since = kit.idle(checkout.path, { skip: (name) => SKIPPED.has(name) })
  } catch (err) {
    return [unreadableRow(kit, 'node-modules', safe, checkout.path, checkout.path, err)]
  }
  if (!since.unmeasured && (since.hours === null || since.hours < threshold)) return []

  const row = artifactRow(env, {
    kind: 'node-modules',
    path: safe,
    checkout: checkout.path,
    held: kit.running({ in: checkout.path }, env.ctx),
    idle: !since.unmeasured,
    ...(since.unmeasured ? { unmeasured: true } : {}),
    why: since.unmeasured
      ? 'when the worktree last changed could not be measured in the time budget'
      : `nothing changed in the worktree for ${hoursText(since.hours!)} hours (threshold ${threshold})`,
    notes: present(join(safe, '.pnpm')) ? [PNPM_NOTE] : [],
  })
  row.blockers.push(...(await gitRefusals(env, { path: safe, checkout: checkout.path })))
  return [row]
}

/** The `node` plugin on `kit`, or on a kit built from `opts`: `node_modules` of idle linked worktrees. Settings: `idleHours`. */
export function nodePlugin(opts: ArtifactOptions = {}, kit?: Kit): Plugin {
  return builtIn(
    artifactPlugin(
      NODE_PLUGIN,
      opts,
      (env) => anyCheckout(env, (c) => existsSync(join(c.path, NODE_PROJECT.marker))),
      rowOrThrow,
      kit,
    ),
  )
}

/** The `node` plugin as the command line builds it. */
export const nodeDefinition = definePlugin({
  name: NODE_PLUGIN,
  api: PLUGIN_API,
  settings: z.strictObject({ idleHours: idleHoursSetting }),
  legend: NODE_LEGEND,
  create: ({ settings, kit }) => nodePlugin({ idleHours: settings.idleHours }, kit),
})
