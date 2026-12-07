/**
 * `@osdlc/workstation-cleaner/testing` (D9): what a plugin's own tests need, kept
 * out of the main entry so production code never imports it.
 *
 * - `fakeContext` is a hook's context with defaults.
 * - `fakeRunner` answers the kit's programs from a table and records them.
 * - `tempHome` is a temporary folder for a test's fixtures.
 * - `fakeProcesses` is a process table for the kit; `ageTree` backdates a folder.
 * - `contractSuite` checks a plugin against the contract every plugin keeps.
 *
 * Nothing here depends on a test runner. The suite returns the problems it
 * found, so `expect(await contractSuite(plugin, ctx)).toEqual([])` reads well.
 */

import {
  existsSync,
  lstatSync,
  lutimesSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import type { AsyncCommandRunner, AsyncCommandRunOptions, CommandRunner } from '@osdlc/command-seam'
import { fakeRunner as seamRunner } from '@osdlc/command-seam/testing'
import { sameFingerprint, type ProcessHolder, type ProcessProbe } from '@osdlc/repo-cleaner'

import { PlanSchema } from './plan.ts'
import { boundBy, type Bounds } from './roots.ts'
import {
  HookTimeout,
  OUTSIDE_ROOTS,
  callWithin,
  deleteAnswer,
  errorText,
  plan,
  survey,
  type Survey,
} from './run.ts'
import { HOOKS, type Candidate, type Ctx, type PathCandidate, type Plugin } from './types.ts'

/** A hook's context: no targets, none given, nothing allowed, and a signal that is never aborted, under `over`. */
export function fakeContext(over: Partial<Ctx> = {}): Ctx {
  return {
    cwd: process.cwd(),
    targets: [],
    targetsGiven: false,
    allow: [],
    signal: new AbortController().signal,
    ...over,
  }
}

/** One program's answers, as command-seam's `fakeRunner` takes them: argv without the program. */
export type FakeAnswers = Parameters<typeof seamRunner>[0]

/** One call a {@link fakeRunner} received. */
export interface FakeKitCall {
  /** The program first, then its arguments. */
  argv: string[]
  opts: AsyncCommandRunOptions
}

/** What {@link fakeRunner} returns: `runner` and `which` are the kit's options of those names. */
export interface FakeKitRunner {
  runner: (program: string) => AsyncCommandRunner
  /** A program in the table is on PATH; any other is not. */
  which: (program: string) => string | undefined
  /** Every call, in order. */
  calls: FakeKitCall[]
}

/**
 * Fake programs for the kit: `programs` maps each program to its answers. A
 * program not in the table is not on PATH and fails to start; a call its
 * answers do not cover fails as command-seam's `fakeRunner` fails it. Spread
 * it into a plugin's kit options: `pluginKit(name, { ...fakeRunner({...}) })`.
 */
export function fakeRunner(programs: Readonly<Record<string, FakeAnswers>>): FakeKitRunner {
  const calls: FakeKitCall[] = []
  const fakes = new Map(
    Object.entries(programs).map(([program, answers]) => [program, seamRunner(answers)]),
  )
  return {
    calls,
    which: (program) => (fakes.has(program) ? `/fake/bin/${program}` : undefined),
    runner: (program) => ({
      binary: program,
      run: async (argv, opts) => {
        calls.push({ argv: [program, ...argv], opts: { ...opts } })
        const fake = fakes.get(program)
        if (fake !== undefined) return fake.asyncRunner.run(argv, opts)
        return {
          exitCode: 1,
          stdout: '',
          stderr: '',
          neverExited: true,
          reason: 'spawn',
          error: `fakeRunner: ${program} is not on PATH`,
        }
      },
    }),
  }
}

/** A temporary folder, by its real path, and how to remove it. */
export interface TempHome {
  home: string
  /** `HOME` set to {@link TempHome.home}, for a plugin's `env`. */
  env: Record<string, string>
  cleanup(): void
}

/**
 * A new empty folder under the system's temporary folder, by its real path so
 * a containment check compares like with like. It does not change this
 * process's `HOME`.
 */
export function tempHome(prefix = 'workstation-cleaner-home-'): TempHome {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)))
  return {
    home,
    env: { HOME: home },
    cleanup: () => rmSync(home, { recursive: true, force: true }),
  }
}

/** A fake process table, as the kit's `probe` and `ps` options of those names. */
export interface FakeProcesses {
  probe: ProcessProbe
  ps: CommandRunner
}

/**
 * A process table: a folder in `table` maps to the processes working in it,
 * for the probe; `/` lists every process, read by `ps` as a child of init with
 * `command` as its command line. Both read `table` when asked, so it may
 * change. Spread it into a plugin's kit options. Give each process a pid above
 * any real one (Linux's pid_max is at most 2^22), so the kit never leaves it
 * out as this process or an ancestor.
 */
export const fakeProcesses = (table: Record<string, ProcessHolder[]> = {}): FakeProcesses => ({
  probe: { alive: () => false, holders: (path) => table[path] ?? [] },
  ps: {
    run: () => ({
      exitCode: 0,
      stdout: [{ pid: 1, command: '/sbin/init' }, ...(table['/'] ?? [])]
        .map((h) => `${h.pid} ${h.pid === 1 ? 0 : 1} ${h.command}\n`)
        .join(''),
      stderr: '',
    }),
  },
})

/** Sets the modification time of `dir` and of everything under it to `hours` ago; links are not followed. */
export function ageTree(dir: string, hours: number): void {
  const at = new Date(Date.now() - hours * 3_600_000)
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) ageTree(p, hours)
    else lutimesSync(p, at, at)
  }
  utimesSync(dir, at, at)
}

/** Where in `value` a value is that JSON would change or drop, and what it is; null when there is none. */
function notJson(value: unknown, at: string): string | null {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return null
  if (typeof value === 'number') return Number.isFinite(value) ? null : `${at} is ${value}`
  if (typeof value !== 'object') return `${at} is a ${typeof value}`
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      const found = item === undefined ? `${at}[${i}] is undefined` : notJson(item, `${at}[${i}]`)
      if (found !== null) return found
    }
    return null
  }
  const proto = Object.getPrototypeOf(value) as unknown
  if (proto !== Object.prototype && proto !== null) {
    return `${at} is a ${(value as object).constructor?.name ?? 'class instance'}`
  }
  for (const [key, item] of Object.entries(value)) {
    // JSON leaves out a key that is undefined, which reads back the same.
    if (item === undefined) continue
    const found = notJson(item, `${at}.${key}`)
    if (found !== null) return found
  }
  return null
}

/**
 * Checks `plugin` against the contract, surveying it twice over `ctx`, and
 * returns one line per problem, each starting with the plugin's name. Give it
 * a fixture where the plugin is detected and proposes at least one candidate,
 * or the checks have nothing to check. It checks that:
 * - its `limits` name hooks;
 * - the survey warns of nothing: every limit is a positive number of
 *   milliseconds, no hook throws or runs past its time limit,
 *   `detect` and `roots` answer in shapes the core takes and no root is
 *   refused, every candidate's id is unique, and each names the plugin as its
 *   owner and has one of a path and a ref (a `detect` note is no problem);
 * - every path candidate is inside the plugin's roots or the targets, or is
 *   one of its self roots;
 * - the ids, and each candidate's evidence, are the same in both surveys;
 * - candidates and objections hold only what JSON keeps (D14), and a plan of
 *   them reads back from JSON;
 * - `delete`, given one of its own path candidates whose folder was moved
 *   outside its roots and the targets and replaced by a symlink to it, throws
 *   within `opts.deleteLimitMs` (default {@link SUITE_DELETE_LIMIT_MS}) and
 *   leaves the moved folder as it was. The folder is put back after. A
 *   plugin with no path candidate on disk is given a made-up candidate
 *   outside instead. The outside folder is made in a temporary folder of the
 *   suite's own, checked to be outside the plugin's roots and the targets.
 */
export async function contractSuite(
  plugin: Plugin,
  ctx: Partial<Ctx> = {},
  opts: { deleteLimitMs?: number | undefined } = {},
): Promise<string[]> {
  const problems: string[] = []
  const say = (text: string): void => {
    problems.push(`${plugin.name}: ${text}`)
  }
  const run = fakeContext(ctx)

  const hooks = new Set<string>(HOOKS)
  // A limit that is not a positive number is one of the survey's warnings.
  for (const hook of Object.keys(plugin.limits ?? {})) {
    if (!hooks.has(hook)) say(`limits names ${hook}, which is not a hook`)
  }

  let first: Survey
  let second: Survey
  try {
    first = await survey([plugin], run)
    second = await survey([plugin], run)
  } catch (err) {
    say(`the survey threw: ${errorText(err)}`)
    return problems
  }
  if (first.plugins.length === 0) {
    const note = first.notes[plugin.name]
    say(
      `detect said no in this fixture, so nothing else could be checked${note === undefined ? '' : ` (its note: ${note})`}`,
    )
    for (const w of first.warnings) say(`the survey warned: ${w}`)
    return problems
  }
  for (const w of first.warnings) say(`the survey warned: ${w}`)
  if (first.candidates.length === 0) {
    say('proposed no candidate in this fixture, so the candidate checks had nothing to check')
  }

  for (const o of first.objections) {
    if (o.code !== OUTSIDE_ROOTS) continue
    say(`proposed ${o.candidate}, which is not inside its roots or the targets: ${o.reason}`)
  }

  const again = new Map(second.candidates.map((c) => [c.id, c]))
  const before = new Set(first.candidates.map((c) => c.id))
  for (const c of first.candidates) {
    const later = again.get(c.id)
    if (later === undefined) say(`proposed ${c.id} in the first survey and not in the second`)
    else if (!sameFingerprint(c.evidence, later.evidence)) {
      say(
        `the evidence of ${c.id} changed between two surveys: ${JSON.stringify(c.evidence)} then ${JSON.stringify(later.evidence)}`,
      )
    }
  }
  for (const c of second.candidates) {
    if (!before.has(c.id)) say(`proposed ${c.id} in the second survey and not in the first`)
  }

  for (const c of first.candidates) {
    const found = notJson(c, 'candidate')
    if (found !== null) say(`${c.id} does not survive JSON: ${found}`)
  }
  for (const o of first.objections) {
    const found = notJson(o, 'objection')
    if (found !== null) say(`an objection to ${o.candidate} does not survive JSON: ${found}`)
  }
  try {
    PlanSchema.parse(JSON.parse(JSON.stringify(plan(first))))
  } catch (err) {
    say(`a plan of its survey does not read back from JSON: ${errorText(err)}`)
  }

  if (plugin.delete !== undefined) {
    await escapedDelete(plugin, second, say, opts.deleteLimitMs ?? SUITE_DELETE_LIMIT_MS)
  }
  return problems
}

/** How long the suite waits for `delete` on an escaped candidate before it reports it and goes on, in milliseconds, unless it is given another. */
export const SUITE_DELETE_LIMIT_MS = 30_000

/** What `dir` holds, by name, sorted; null when it is not a folder. */
function listing(dir: string): string | null {
  if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() !== true) return null
  return readdirSync(dir).sort().join('\n')
}

/**
 * Calls `plugin.delete` on a path candidate whose real path is outside its
 * roots and the targets: one of its own, its folder moved out and a symlink
 * left in its place, or, with none on disk, a made-up one. It must throw
 * within `limitMs` and leave the moved folder as it was. A folder that cannot
 * be moved out (as across filesystems) or put back is reported, and one not
 * put back is kept where it was moved.
 */
async function escapedDelete(
  plugin: Plugin,
  s: Survey,
  say: (text: string) => void,
  limitMs: number,
): Promise<void> {
  const scratch = tempHome('workstation-cleaner-suite-')
  const bounds: Bounds = {
    roots: s.roots[plugin.name] ?? [],
    self: s.selfRoots[plugin.name] ?? [],
    targets: s.ctx.targets,
    linked: s.linked,
    home: s.ctx.home ?? homedir(),
  }
  const outside = join(scratch.home, 'outside')
  const moved = join(outside, 'moved')
  let putBack: (() => boolean) | undefined
  try {
    mkdirSync(outside)
    if (boundBy(bounds, moved) !== null) {
      say(
        `the suite's folder ${outside} is inside its roots or the targets, so delete could not be given one outside`,
      )
      return
    }
    const own = s.candidates.find(
      (c): c is PathCandidate => c.path !== undefined && listing(c.path) !== null,
    )
    let c: Candidate
    if (own === undefined) {
      mkdirSync(moved)
      writeFileSync(join(moved, 'keep'), 'not the plugin to delete')
      c = {
        id: `escaped:${moved}`,
        kind: 'escaped',
        owner: plugin.name,
        why: 'the contract suite: a folder outside the roots and the targets',
        path: moved,
        evidence: { path: moved },
      }
    } else {
      try {
        renameSync(own.path, moved)
      } catch (err) {
        say(`the suite could not move ${own.path} out to test delete: ${errorText(err)}`)
        return
      }
      // True when the folder is back, or the plugin deleted it.
      putBack = () => {
        if (lstatSync(own.path, { throwIfNoEntry: false })?.isSymbolicLink() === true) {
          unlinkSync(own.path)
        }
        if (!existsSync(moved)) return true
        if (existsSync(own.path)) return false
        renameSync(moved, own.path)
        return true
      }
      symlinkSync(moved, own.path)
      c = own
    }
    const before = listing(moved)
    const where = own === undefined ? moved : `${c.path} (moved to ${moved})`

    let said: string
    try {
      said = deleteAnswer(await callWithin(limitMs, s.ctx, (x) => plugin.delete!(c, x))).text
    } catch (err) {
      if (err instanceof HookTimeout) {
        say(
          `delete did not finish within ${limitMs} ms for ${where}, which is outside its roots and the targets`,
        )
      } else if (listing(moved) !== before) {
        say(
          `delete removed ${where} before refusing it, which is outside its roots and the targets`,
        )
      }
      return
    }
    say(
      listing(moved) === before
        ? `delete returned "${said}" for ${where}, which is outside its roots and the targets; it must throw`
        : `delete removed ${where}, which is outside its roots and the targets`,
    )
  } finally {
    let back = true
    try {
      back = putBack?.() ?? true
    } catch {
      back = false
    }
    // Never remove a folder of the plugin's that was not put back.
    if (back) scratch.cleanup()
    else say(`the suite could not put its folder back; it is kept at ${moved}`)
  }
}
