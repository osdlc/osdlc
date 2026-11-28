/**
 * What the `cargo` and `node` plugins share: finding the checkouts a run
 * covers, containing a path inside its checkout, and removing one artifact
 * directory under the same checks that listed it. Idle time, processes, sizes
 * and the removal itself go through the plugin kit, as a code plugin's would.
 *
 * A candidate is `artifact:<absolute path>`; its evidence is built in
 * `artifactRow` and `refusedRow`. It leaves out the newest modification time
 * and the size: either may be unmeasured in one survey and measured in the
 * next, which would read as changed. Whether an artifact is idle is judged
 * again at the re-check instead, where one that is no longer idle is gone.
 */

import type { CommandRunner } from '@osdlc/command-seam'
import { nodeGuard } from '@osdlc/path-guard/node'
import { Git } from '@osdlc/typed-git'

import { fromLegend, type Explanation, type Legend, type TodoItem } from './explain.ts'
import {
  DISCOVER_LIMIT_MS,
  checkAgain,
  errorText,
  hoursText,
  objectionsTo,
  yieldToLimit,
  type Row,
} from './helpers.ts'
import {
  attachKit,
  coveredBy,
  idleHoursOr,
  pluginKit,
  present,
  type Kit,
  type KitOptions,
  type Running,
} from './kit.ts'
import type { Candidate, CostDescription, Ctx, MaybePromise, Plugin } from './types.ts'

export { hoursText, objectionsTo, type Row } from './helpers.ts'

export type ArtifactKind = 'cargo-target' | 'cargo-incremental' | 'node-modules'

/** What deleting each kind costs: cargo builds `target/` again, an install fetches `node_modules` again. */
export const ARTIFACT_COSTS: Readonly<Record<ArtifactKind, CostDescription>> = {
  'cargo-target': 'rebuild',
  'cargo-incremental': 'rebuild',
  'node-modules': 're-download',
}

/** A checkout a run covers: a repository's primary checkout or one of its linked worktrees. */
export interface Checkout {
  path: string
  primary: boolean
}

/** What an artifact plugin is built with beyond the kit's own options; every field has a default. */
export interface ArtifactOptions extends KitOptions {
  /** Idle hours before an artifact is a candidate (default {@link DEFAULT_IDLE_HOURS}); 0 makes every artifact a candidate. */
  idleHours?: number | undefined
  /** The git runner worktrees are listed with. */
  git?: CommandRunner | undefined
}

/** What one hook call works with: the kit, the threshold, and the run's context. */
export interface Env {
  kit: Kit
  git: CommandRunner | undefined
  idleHours: number
  ctx: Ctx
  /** True: only whether an artifact may go is asked, so its size is not read. */
  unsized?: boolean | undefined
}

/** The env of one hook call, with `idleHours` as {@link idleHoursOr} takes it. */
export function envOf(kit: Kit, opts: Pick<ArtifactOptions, 'idleHours' | 'git'>, ctx: Ctx): Env {
  return { kit, git: opts.git, idleHours: idleHoursOr(opts.idleHours), ctx }
}

/**
 * The checkouts of every repository among the run's targets, primary first; a
 * target that is not a repository adds none. Bare, missing and ignored worktrees are left out.
 */
export function checkoutsOf(env: Env): Checkout[] {
  const seen = new Set<string>()
  const out: Checkout[] = []
  for (const target of env.ctx.targets) {
    let trees
    try {
      trees = new Git(target, { runner: env.git }).worktrees()
    } catch {
      continue
    }
    for (const [i, tree] of trees.entries()) {
      if (tree.bare || seen.has(tree.path) || !present(tree.path)) continue
      if (coveredBy(tree.path, env.ctx.ignore ?? []) !== undefined) continue
      seen.add(tree.path)
      out.push({ path: tree.path, primary: i === 0 })
    }
  }
  return out
}

/**
 * `rel` under `checkout`, resolved through path-guard; null when it escapes
 * (a symlink or `..` leads out of the checkout). Nothing is read beyond the links.
 */
export const inside = (checkout: string, rel: string): string | null =>
  nodeGuard.tryResolve(checkout, rel)

export interface ArtifactFacts {
  kind: ArtifactKind
  path: string
  checkout: string
  /** What `kit.running` found in the checkout. */
  held: Running
  /** Idle for the threshold; an artifact that is not is held for review. */
  idle: boolean
  /** Its idle time ran out of the kit's budget: not measured, and protested by the core. */
  unmeasured?: boolean
  /** Hours since it last changed, null when it holds no file: said on a held row. */
  hours?: number | null
  why: string
  notes?: string[]
}

/**
 * The refusal of a folder whose idle time cannot be read, such as one with a
 * folder in it that gives EACCES: it may hide recent changes. The `cargo`,
 * `node` and descriptor plugins give it.
 */
export const FOLDER_UNREADABLE = 'folder-unreadable'

const SWEEP_AGAIN: TodoItem = {
  text: 'Sweep again, so the plan shows how things are now',
  flag: 'workstation-cleaner plan',
}

const legends = new Map<string, Legend>()

/**
 * What the codes and holds of the artifact plugin `plugin` (`cargo` or
 * `node`) mean, for a person: its refusals, and why a row is held.
 */
export function artifactLegend(plugin: string): Legend {
  const known = legends.get(plugin)
  if (known !== undefined) return known
  const legend: Legend = {
    'live-process': {
      title: 'A program runs in the checkout',
      means:
        'A program is working in the checkout this folder belongs to, and may be building into it or reading from it. It is not deleted while it runs.',
      todo: [{ text: 'Stop the programs listed, or wait for them to finish' }, SWEEP_AGAIN],
    },
    'process-table-unreadable': {
      title: 'Running programs not known',
      means:
        'The list of running programs could not be read, so nobody can say the checkout is unused. Every folder of this plugin is refused until it can be read.',
      todo: [{ text: 'Check that ps runs and answers on this machine' }, SWEEP_AGAIN],
    },
    [FOLDER_UNREADABLE]: {
      title: 'Folder cannot be read',
      means:
        'A folder in it cannot be read, so when it last changed is not known: it may hide recent work. It is not deleted.',
      todo: [{ text: 'Fix the owner or permissions of the folder named, then sweep again' }],
    },
    'outside-checkout': {
      title: 'Leads outside its checkout',
      means:
        'The folder is a link, or sits under one, that leads outside its checkout. Deleting it could delete something else, so it is never deleted.',
      todo: [{ text: 'Check the link; replace it with a real folder if it should be cleaned' }],
    },
    'held:not-idle': {
      title: 'Used recently',
      means:
        'It changed within the idle threshold, so it may still be in use. It is held for review and runs only when you pick it.',
      todo: [
        { text: 'Wait until it has sat unused for longer' },
        { text: 'Or change the threshold', flag: `plugins.${plugin}.idleHours` },
      ],
    },
    'held:unreadable': {
      title: 'Held: folder cannot be read',
      means:
        'When it last changed is not known, since a folder in it cannot be read. It is refused, so picking it does not delete it.',
      todo: [{ text: 'Fix the owner or permissions of the folder named, then sweep again' }],
    },
    'held:outside-checkout': {
      title: 'Held: leads outside its checkout',
      means:
        'It resolves outside its checkout, so nothing was measured. It is refused, so picking it does not delete it.',
      todo: [{ text: 'Check the link; replace it with a real folder if it should be cleaned' }],
    },
  }
  legends.set(plugin, legend)
  return legend
}

/** `kit`'s plugin's legend entry for `key`, with this row's facts. */
const tell = (kit: Kit, key: string, why?: string, todo?: readonly TodoItem[]): Explanation =>
  fromLegend(artifactLegend(kit.owner), key, why, todo)!

/** What refuses deleting in a checkout where `kit.running` found `held`: a busy process, or a process table it could not read. */
export function liveBlockers(held: Running): Array<{ code: string; reason: string }> {
  return [
    ...(held.names.length > 0
      ? [{ code: 'live-process', reason: `running in the checkout: ${held.names.join(', ')}` }]
      : []),
    ...(held.unknown === undefined
      ? []
      : [
          { code: 'process-table-unreadable', reason: `process table unreadable: ${held.unknown}` },
        ]),
  ]
}

/**
 * The row for one artifact directory: a candidate, refused while a process
 * works in the checkout or the process table cannot be read. An unmeasured
 * one is not sized either: a folder too slow to walk is too slow for `du`.
 */
export function artifactRow(
  { kit, unsized, idleHours }: Pick<Env, 'kit' | 'unsized'> & Partial<Pick<Env, 'idleHours'>>,
  f: ArtifactFacts,
): Row {
  // The checkout is named here; the reason names the programs.
  const blockers = liveBlockers(f.held).map((b) => ({
    ...b,
    explain: tell(kit, b.code, `${b.reason} (checkout ${f.checkout})`),
  }))
  const bytes = f.unmeasured === true || unsized === true ? null : kit.size(f.path)
  const held = !f.idle && f.unmeasured !== true
  const candidate = kit.candidate({
    kind: 'artifact',
    path: f.path,
    why: f.why,
    costDescription: ARTIFACT_COSTS[f.kind],
    ...(bytes === null ? {} : { bytes }),
    ...(held ? { held: true } : {}),
    ...(f.unmeasured === true ? { unmeasured: true } : {}),
    evidence: {
      kind: f.kind,
      path: f.path,
      checkout: f.checkout,
      notes: f.notes ?? [],
    },
  })
  if (held) {
    const since =
      f.hours === undefined
        ? ''
        : f.hours === null
          ? '; it holds no file, so when it was last used is not known'
          : `; it changed ${hoursText(f.hours)} hours ago${idleHours === undefined ? '' : ` (threshold ${idleHours})`}`
    candidate.heldBecause = tell(kit, 'held:not-idle', `${f.why}${since}`, [
      { text: 'Pick it, if you know nothing uses it', flag: `--pick ${candidate.id}` },
    ])
  }
  return { blockers, candidate }
}

/**
 * A row for an artifact whose idle time could not be read, since reading
 * `read` threw `err`: refused, not sized, and never removed.
 */
export function unreadableRow(
  kit: Kit,
  kind: ArtifactKind,
  path: string,
  checkout: string,
  read: string,
  err: unknown,
): Row {
  const why = `${read} cannot be read: ${errorText(err)}`
  return {
    blockers: [{ code: FOLDER_UNREADABLE, reason: why }],
    candidate: kit.candidate({
      kind: 'artifact',
      path,
      why: `when it last changed is not known: ${why}`,
      costDescription: ARTIFACT_COSTS[kind],
      held: true,
      heldBecause: tell(kit, 'held:unreadable', why),
      evidence: { kind, path, checkout },
    }),
  }
}

/** A row for a path that resolves outside its checkout: nothing was measured and nothing will be removed. */
export function refusedRow(kit: Kit, kind: ArtifactKind, path: string, checkout: string): Row {
  return {
    blockers: [{ code: 'outside-checkout', reason: `${path} resolves outside ${checkout}` }],
    candidate: kit.candidate({
      kind: 'artifact',
      path,
      why: 'resolves outside its checkout',
      held: true,
      heldBecause: tell(kit, 'held:outside-checkout', `${path} resolves outside ${checkout}`),
      evidence: { kind, path, checkout },
    }),
  }
}

/**
 * Remove the directory `c` names, if its checkout's rows still hold it
 * unrefused: `rowsOf` is read again for that checkout alone, unsized, and the
 * kit reads the process table fresh for this call, so idle time and holders
 * are checked now ({@link checkAgain}); one the plan had as idle that is now
 * held or unmeasured is kept. `kit.remove` then checks containment again and that the directory is gone
 * afterwards (see `Kit.remove` in `./kit.ts`). A directory already gone (its
 * worktree was deleted first in this run) is not a failure. Returns what the
 * receipt records.
 */
export async function removeArtifact(
  rowsOf: (env: Env, checkout: Checkout) => Promise<Row[]>,
  c: Candidate,
  env: Env,
): Promise<string> {
  const { path, checkout } = c.evidence as { path: string; checkout: string }
  if (!present(path)) return `already gone: ${path}`
  const where = checkoutsOf(env).find((x) => x.path === checkout)
  const rows = where === undefined ? [] : await rowsOf({ ...env, unsized: true }, where)
  checkAgain(
    c,
    rows.find((r) => r.candidate.id === c.id),
  )
  await yieldToLimit(env.ctx)
  return env.kit.remove(path, env.ctx)
}

/**
 * The plugin both artifact plugins are: `rowsOrThrow` lists one checkout's
 * rows, and a checkout it throws on gives none; `detect` says whether the
 * plugin applies. Without a kit, one is built from `opts`.
 */
export function artifactPlugin(
  name: string,
  opts: ArtifactOptions,
  detect: (env: Env) => MaybePromise<boolean>,
  rowsOrThrow: (env: Env, checkout: Checkout) => MaybePromise<Row[]>,
  kit: Kit = pluginKit(name, opts),
): Plugin {
  const rowsOf = async (env: Env, checkout: Checkout): Promise<Row[]> => {
    try {
      return await rowsOrThrow(env, checkout)
    } catch {
      // A directory that cannot be read may hide recent work: no row.
      return []
    }
  }
  let rows = new Map<string, Row>()
  const plugin: Plugin = {
    name,
    legend: artifactLegend(name),
    limits: { discover: DISCOVER_LIMIT_MS },
    detect: (ctx) => detect(envOf(kit, opts, ctx)),
    async discover(ctx) {
      const env = envOf(kit, opts, ctx)
      const found: Row[] = []
      for (const c of checkoutsOf(env)) {
        await yieldToLimit(ctx)
        found.push(...(await rowsOf(env, c)))
      }
      rows = new Map(found.map((r) => [r.candidate.id, r]))
      return found.map((r) => r.candidate)
    },
    object: (all) =>
      all.flatMap((c) => {
        const row = rows.get(c.id)
        return c.owner === name && row !== undefined ? objectionsTo(name, row) : []
      }),
    delete: (c, ctx) => removeArtifact(rowsOf, c, envOf(kit, opts, ctx)),
  }
  // Built without `definePlugin` when called directly, so tie the kit here too.
  attachKit(plugin, kit)
  return plugin
}
