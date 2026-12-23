/**
 * The `repo-cleaner` CLI driven in process: argument handling, exit codes, the
 * combinations it refuses, and branch mode from plan to clean against a worker
 * with a bare remote.
 */

import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

import { captureContext } from '@osdlc/cli-tool'
import { spawnRunner } from '@osdlc/command-seam'
import { makeBareAndWorker } from '@osdlc/typed-git/testing'

import { cannedGh, getUrlOf, interposedRunner, sh, withRemotes } from './helpers.ts'
import { main, type MainDeps } from '../src/cli.ts'
import type { Plan } from '../src/plan.ts'
import type { Receipt } from '../src/receipt.ts'
import type { Bucket, Kind } from '../src/types.ts'
import { worktreeRemoveCommand } from '../src/worktrees.ts'

const BRANCH = 'feat/s'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-cli-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function run(argv: string[], cwd: string, deps: MainDeps = {}) {
  const ctx = captureContext({ cwd })
  // No terminal in a test: a run that would ask is refused unless a test answers.
  const code = await main(argv, ctx, { confirm: () => null, ...deps })
  return { code, out: ctx.io.out, err: ctx.io.err }
}

interface Fixture {
  root: string
  bare: string
  worktree: string
}

/** A worktree on `BRANCH` with one pushed commit, merged into `main`. */
function buildFixture(): Fixture {
  const pair = makeBareAndWorker()
  cleanups.push(pair.cleanup)
  const root = pair.worker.dir
  sh(root, ['commit', '--allow-empty', '-m', 'initial'])
  sh(root, ['push', '-q', '-u', 'origin', 'main'])
  const worktree = join(pair.parent, 'wt s')
  sh(root, ['worktree', 'add', '-q', '-b', BRANCH, worktree, 'main'])
  sh(worktree, ['commit', '-q', '--allow-empty', '-m', 'feat: s'])
  sh(worktree, ['push', '-q', '-u', 'origin', BRANCH])
  sh(root, ['merge', '-q', '--no-ff', '-m', 'Merge s', BRANCH])
  sh(root, ['push', '-q', 'origin', 'main'])
  return { root, bare: pair.bare.dir, worktree: realpathSync(worktree) }
}

/** Remote branches too, judged on git evidence alone, against the remote-tracking refs on disk. */
const REMOTE = ['--all', '--provider', 'none', '--offline']
/** The default remote's branches only. */
const REMOTE_ONLY = ['--remote', '--provider', 'none', '--offline']

/** All three rows of the fixture's branch, named so a run does not depend on how each is judged. */
function rowsOf(fx: Fixture): string[] {
  return [`worktree:${fx.worktree}`, `branch:${BRANCH}`, `remote:origin/${BRANCH}`].flatMap((r) => [
    '--pick',
    r,
  ])
}

/**
 * Make the fixture's worktree look freshly made: no reflog and no upstream of
 * its own, so with no PR evidence it is a review row, not a delete.
 */
function looksFresh(fx: Fixture): void {
  rmSync(join(fx.root, '.git', 'logs', 'refs', 'heads', BRANCH), { force: true })
  sh(fx.root, ['branch', '--unset-upstream', BRANCH])
}

/** The URL target for a local bare repository. */
const urlOf = (bare: string): string => `file://${bare}`

const kindsOf = (plan: Plan): Kind[] =>
  plan.repos[0]!.rows.map((r) => r.id.slice(0, r.id.indexOf(':')) as Kind).sort()

describe('arguments', () => {
  test('the bare command explains the phases, runs nothing and exits 2', async () => {
    const fx = buildFixture()
    const res = await run([], fx.root)
    expect(res.code).toBe(2)
    expect(res.out).toBe('')
    expect(res.err).toContain('Nothing ran. Name a phase')
    for (const verb of ['status', 'plan', 'clean', 'cache']) {
      expect(res.err).toContain(`repo-cleaner ${verb}`)
    }
    expect(res.err).toContain('$ repo-cleaner clean -y')
  })

  test('a word that is no phase is refused, a path included', async () => {
    const fx = buildFixture()
    const res = await run([fx.root], fx.root)
    expect(res.code).toBe(2)
    expect(res.out).toBe('')
    expect(res.err).toContain(`unknown command '${fx.root}'`)
    const typo = await run(['stauts'], fx.root)
    expect(typo.code).toBe(2)
    expect(typo.err).toContain('did you mean status?')
  })

  test('--help lists every phase, and each phase answers --help', async () => {
    const res = await run(['--help'], tempDir())
    expect(res.code).toBe(0)
    for (const verb of ['status', 'plan', 'clean', 'cache']) {
      expect(res.out).toMatch(new RegExp(`^  ${verb} `, 'm'))
      expect((await run([verb, '--help'], tempDir())).code).toBe(0)
    }
  })

  test('with no target, a subdirectory of a checkout sweeps that checkout (#680)', async () => {
    const fx = buildFixture()
    const inner = join(fx.root, 'src', 'lib')
    mkdirSync(inner, { recursive: true })
    writeFileSync(join(inner, 'index.ts'), 'export {}\n')
    sh(fx.root, ['add', '-A'])
    sh(fx.root, ['commit', '-q', '-m', 'add src'])
    const res = await run(['status', '--format', 'json'], inner)
    expect(res.code).toBe(0)
    const out = JSON.parse(res.out) as {
      repos: { repo: { root: string } }[]
      unresolved: unknown[]
    }
    expect(out.repos.map((r) => r.repo.root)).toEqual([realpathSync(fx.root)])
    expect(out.unresolved).toEqual([])
  })

  test('a malformed command exits 2', async () => {
    const fx = buildFixture()
    const cwd = tempDir()
    expect((await run(['status', '--bogus'], cwd)).code).toBe(2)
    expect((await run(['status', '--only', 'nope'], cwd)).code).toBe(2)
    expect((await run(['status', '--scope', 'worktree'], cwd)).code).toBe(2)
    for (const n of ['0', '-1', '2.5', 'deep', '']) {
      expect((await run(['status', `--max-depth=${n}`], cwd)).code).toBe(2)
    }
    expect((await run(['status', '--branch', 'x', 'some/path', 'other/path'], cwd)).code).toBe(2)
    expect((await run(['status', '--all-rows', '--format', 'json'], cwd)).code).toBe(2)
    expect((await run(['status', '--write-plan'], cwd)).code).toBe(2)
    // A malformed row is only refused once there is a plan to hold it.
    expect((await run(['clean', '--pick', 'nope:x', '--yes'], fx.root)).code).toBe(2)
    expect((await run(['clean', '--plan', 'p.json', '--allow', 'a=nope'], cwd)).code).toBe(2)
    expect(
      (await run(['clean', '--plan', 'p.json', '--authorize', 'abandon-unmerged'], cwd)).code,
    ).toBe(2)
    expect((await run(['clean', '--plan', 'p.json', '--branch', 'x'], cwd)).code).toBe(2)
    expect((await run(['clean', '--plan', 'p.json', 'some/path'], cwd)).code).toBe(2)
    expect(branchRefs(fx.root)).toContain(BRANCH)
  })

  test('--plan - needs --yes or --dry-run, because stdin cannot also answer', async () => {
    const res = await run(['clean', '--plan', '-'], tempDir())
    expect(res.code).toBe(2)
    expect(res.err).toContain('--yes')
  })

  test('--branch HEAD outside a repository is refused', async () => {
    const res = await run(['status', '--branch', 'HEAD'], tempDir())
    expect(res.code).toBe(2)
    expect(res.err).toContain('repo-cleaner status:')
  })

  test('nothing to sweep exits 10, for every command that sweeps', async () => {
    const cwd = tempDir()
    expect((await run(['status'], cwd)).code).toBe(10)
    expect((await run(['plan'], cwd)).code).toBe(10)
    expect((await run(['clean'], cwd)).code).toBe(10)
  })

  test('an unreadable plan exits 1', async () => {
    const res = await run(['clean', '--plan', 'missing.json', '--yes'], tempDir())
    expect(res.code).toBe(1)
    expect(res.err).toContain('cannot read plan')
  })
})

describe('help', () => {
  for (const [label, prefix] of [
    ['status', ['status']],
    ['clean', ['clean']],
  ] as const) {
    test(`${label}: --help is the short tier, naming --extended`, async () => {
      const res = await run([...prefix, '--help'], tempDir())
      expect(res.code).toBe(0)
      expect(res.out).toMatch(/^ {2}--extended +with --help: the same as --help --all$/m)
      expect(res.out).not.toContain('Refused before anything is deleted')
      expect(res.out).not.toContain('exit codes:')
    })

    test(`${label}: --help --extended prints the full reference`, async () => {
      const res = await run([...prefix, '--help', '--extended'], tempDir())
      expect(res.code).toBe(0)
      expect(res.out).toContain('Refused before anything is deleted (exit 2)')
      expect(res.out).toContain('Refused after the sweep, before deleting (exit 1)')
      expect(res.out).toContain('Allowed, because nothing contradicts')
      expect(res.out).toContain('Verdicts')
      expect(res.out).toMatch(/^exit codes:\n {2}0 /m)
      expect(res.out).toMatch(/^ {2}10 +no target named a repository$/m)
      // The same as the app's own `help <phase> --all`.
      expect((await run(['help', ...prefix, '--all'], tempDir())).out).toBe(res.out)
    })

    test(`${label}: --extended without --help exits 2`, async () => {
      const res = await run([...prefix, '--extended'], tempDir())
      expect(res.code).toBe(2)
      expect(res.err).toContain('--extended goes with --help')
      expect(res.out).toBe('')
    })
  }

  test('each reference carries its own command', async () => {
    expect((await run(['status', '--help', '--extended'], tempDir())).out).toContain(
      '--format summary',
    )
    const clean = (await run(['clean', '--help', '--extended'], tempDir())).out
    expect(clean).toContain('--spare <row|glob>')
    expect(clean).toContain('--allow <risk>=<row>')
    expect(clean).toMatch(/^ {2}11 +a step failed/m)
  })

  test('--remote shows that its value comes after =', async () => {
    const res = await run(['status', '--help'], tempDir())
    expect(res.out).toMatch(/^ {2}--remote\[=<name>\] /m)
    expect(res.out.match(/^ {2}--all /gm)).toHaveLength(1)
  })

  test('help --json and schema describe the phases', async () => {
    const help = await run(['help', 'clean', '--json'], tempDir())
    expect(help.code).toBe(0)
    const doc = JSON.parse(help.out) as {
      kind: string
      help: { command: string; flags: { name: string }[] }
    }
    expect(doc.kind).toBe('help')
    expect(doc.help.command).toBe('repo-cleaner clean')
    expect(doc.help.flags.map((f) => f.name)).toEqual(
      expect.arrayContaining(['all', 'pick', 'spare', 'allow', 'yes', 'dryRun']),
    )
    const schema = await run(['schema', 'status'], tempDir())
    expect(schema.code).toBe(0)
    const [status] = (
      JSON.parse(schema.out) as {
        commands: { path: string[]; interactive: boolean; readOnly?: boolean; input: unknown }[]
      }
    ).commands
    expect(status).toMatchObject({ path: ['status'], interactive: true, readOnly: true })
    expect(JSON.stringify(status!.input)).toContain('"maxDepth"')
  })

  test('--json and --output are refused: --format chooses the form', async () => {
    for (const flag of [['--json'], ['--output', 'json'], ['--output', 'jsonl']]) {
      const res = await run(['status', ...flag], tempDir())
      expect(res.code, flag.join(' ')).toBe(2)
      expect(res.err).toContain('has no JSON form')
    }
    const text = await run(['plan', '--output', 'text'], tempDir())
    expect(text.code).toBe(2)
    expect(text.err).toContain('has no JSON form')
    const help = (await run(['status', '--help'], tempDir())).out
    expect(help).not.toContain('--json')
    expect(help).not.toContain('--output')
  })

  test('--help --extended is read where --help is, and answers as JSON when asked', async () => {
    // `--branch` takes `--help` as its value: no help is asked for.
    const valued = await run(['status', '--branch', '--help', '--extended'], tempDir())
    expect(valued.code).toBe(2)
    expect(valued.err).toContain('--extended goes with --help')
    for (const json of [['--json'], ['--output', 'json'], ['--output=json']]) {
      const res = await run(['status', '--help', '--extended', ...json], tempDir())
      expect(res.code, json.join(' ')).toBe(0)
      const doc = JSON.parse(res.out) as { help: { description?: string } }
      expect(doc.help.description).toContain('Refused before anything is deleted (exit 2)')
    }
  })

  test('--sizes is refused on plan and clean without being one of their options', async () => {
    for (const phase of ['plan', 'clean']) {
      const extended = (await run([phase, '--help', '--extended'], tempDir())).out
      expect(extended, phase).not.toMatch(/^ {2}--sizes/m)
      const schema = (await run(['schema', phase], tempDir())).out
      expect(schema, phase).not.toContain('"sizes"')
    }
    expect((await run(['schema', 'status'], tempDir())).out).toContain('"sizes"')
  })

  test('--version prints the version', async () => {
    const res = await run(['--version'], tempDir())
    expect(res.code).toBe(0)
    expect(res.out).toMatch(/^repo-cleaner \d+\.\d+\.\d+/)
  })
})

const branchRefs = (dir: string): string => sh(dir, ['for-each-ref', 'refs/heads/'])

describe('status line', () => {
  test('drawn on a terminal stderr, erased before the report, never on stdout', async () => {
    const fx = buildFixture()
    const res = await run(['status', '--format', 'summary', ...REMOTE], fx.root, {
      stderrIsTerminal: true,
    })
    expect(res.code).toBe(0)
    expect(res.err).toContain('\r\x1b[2K')
    expect(res.err).toContain('checking remote branches')
    expect(res.err.endsWith('\r\x1b[2K')).toBe(true)
    expect(res.out).not.toContain('\x1b')
  })

  test('a stderr that is not a terminal gets plain lines naming the repository and its step', async () => {
    const fx = buildFixture()
    // `--all` fetches, so the fetch step gets a line.
    const piped = await run(
      ['status', '--format', 'summary', '--all', '--provider', 'none'],
      fx.root,
      {
        stderrIsTerminal: false,
      },
    )
    expect(piped.code).toBe(0)
    expect(piped.err).not.toContain('\x1b')
    expect(piped.err).not.toContain('\r')
    const lines = piped.err.split('\n')
    expect(lines).toContain('repo-cleaner: finding repositories')
    expect(lines.some((l) => l.startsWith('fetching · ') && l.endsWith(fx.root))).toBe(true)
    expect(lines.some((l) => l.startsWith('checking remote branches · '))).toBe(true)
  })

  test('--no-progress writes no progress, on a terminal or not', async () => {
    const fx = buildFixture()
    for (const stderrIsTerminal of [true, false]) {
      const off = await run(
        ['status', '--format', 'summary', ...REMOTE, '--no-progress'],
        fx.root,
        {
          stderrIsTerminal,
        },
      )
      expect(off.code).toBe(0)
      expect(off.err).toBe('')
    }
  })

  test('--fetch-timeout takes whole seconds, and is allowed with --plan', async () => {
    const fx = buildFixture()
    const bad = await run(['status', ...REMOTE, '--fetch-timeout', '1.5'], fx.root)
    expect(bad.code).toBe(2)
    expect(bad.err).toContain('--fetch-timeout takes a whole number of seconds')
    const ok = await run(
      ['status', '--format', 'summary', ...REMOTE, '--fetch-timeout', '30'],
      fx.root,
    )
    expect(ok.code).toBe(0)
    const saved = join(fx.root, '..', 'timeout-plan.json')
    expect((await run(['plan', ...REMOTE, '-o', saved], fx.root)).code).toBe(0)
    const dry = await run(['clean', '--plan', saved, '--dry-run', '--fetch-timeout', '30'], fx.root)
    expect(dry.err).not.toContain('--plan already fixed what is swept')
    expect(dry.code).toBe(0)
  })

  test('clean shows the re-check and each step', async () => {
    const fx = buildFixture()
    const res = await run(
      ['clean', '--branch', BRANCH, ...REMOTE, ...rowsOf(fx), '--yes'],
      fx.root,
      {
        stderrIsTerminal: true,
      },
    )
    expect(res.code).toBe(0)
    expect(res.err).toContain('re-checking')
    expect(res.err).toMatch(/deleting [░█]+ 1\//)
  })
})

describe('plan', () => {
  test('writes the plan to stdout by default and the totals to stderr', async () => {
    const fx = buildFixture()
    const res = await run(['plan', '--branch', BRANCH, ...REMOTE], fx.root)
    expect(res.code).toBe(0)
    const plan = JSON.parse(res.out) as Plan
    expect(plan.version).toBe(3)
    expect(kindsOf(plan)).toEqual(['branch', 'remote', 'worktree'])
    expect(res.err).toContain('to delete')
  })

  test('-o writes a file and names it on stderr', async () => {
    const fx = buildFixture()
    const out = join(fx.root, '.plans', 'p.json')
    const res = await run(['plan', '--branch', BRANCH, ...REMOTE, '-o', out], fx.root)
    expect(res.code).toBe(0)
    expect(res.out).toBe('')
    expect(res.err).toContain(`plan: ${out}`)
    expect(existsSync(out)).toBe(true)
  })

  test('--only narrows the plan to the named kinds', async () => {
    const fx = buildFixture()
    const res = await run(
      ['plan', '--branch', BRANCH, '--provider', 'none', '--offline', '--remote'],
      fx.root,
    )
    expect(res.code).toBe(0)
    const plan = JSON.parse(res.out) as Plan
    expect(kindsOf(plan)).toEqual(['remote'])
    expect(plan.options.only).toEqual(['remote'])
  })
})

describe('--format summary', () => {
  test('counts each kind, with how many are merged', async () => {
    const fx = buildFixture()
    sh(fx.root, ['branch', 'stale-unmerged'])
    sh(fx.root, ['checkout', '-q', 'stale-unmerged'])
    sh(fx.root, ['commit', '-q', '--allow-empty', '-m', 'not merged'])
    sh(fx.root, ['checkout', '-q', 'main'])
    const res = await run(['status', '--format', 'json', ...REMOTE], fx.root)
    expect(res.code).toBe(0)
    const out = JSON.parse(res.out) as {
      repos: Array<{ counts: Record<Kind, Bucket> }>
      counts: Record<Kind, Bucket>
      totals: Bucket
    }
    const counts = out.repos[0]!.counts
    // main (default, not judged), feat/s (held by the worktree, merged), stale-unmerged.
    expect(counts.branch).toMatchObject({ total: 3, merged: 1 })
    // The primary worktree is not judged; the feature worktree is merged.
    expect(counts.worktree).toMatchObject({ total: 2, merged: 1 })
    // origin/main (not judged) and origin/feat/s (merged).
    expect(counts.remote).toMatchObject({ total: 2, merged: 1 })
    expect(out.counts).toEqual(counts)
    expect(out.totals).toMatchObject({ total: 7, merged: 3 })
  })

  test('text shows one table per repository and the closing totals line', async () => {
    const fx = buildFixture()
    const res = await run(['status', '--format', 'summary', ...REMOTE], fx.root)
    expect(res.code).toBe(0)
    expect(res.out).toMatch(/total\s+merged\s+delete\s+prune\s+review\s+blocked\s+keep/)
    expect(res.out).toMatch(/local branches\s+2\s+1\s/)
    expect(res.out).toContain('across 1 repository')
  })
})

describe('remote branches are opt-in', () => {
  test('by default only worktrees and local branches are swept, and the report says so', async () => {
    const fx = buildFixture()
    const res = await run(['status', '--all-rows'], fx.root)
    expect(res.code).toBe(0)
    expect(res.out).not.toMatch(/^ {2}remote {2}/m)
    expect(res.out).toMatch(/^ {2}branch {4}/m)
    expect(res.out).toContain(
      "remote branches not checked; --all adds the default remote's branches.",
    )
    const json = JSON.parse((await run(['plan', '--branch', BRANCH], fx.root)).out) as Plan
    expect(kindsOf(json)).toEqual(['branch', 'worktree'])
  })

  test('--remote, --all and --branches --remote include them; the note goes away', async () => {
    const fx = buildFixture()
    for (const flags of [
      ['--remote', '--provider', 'none', '--offline'],
      ['--all', '--provider', 'none', '--offline'],
      ['--branches', '--remote', '--provider', 'none', '--offline'],
    ]) {
      const res = await run(['status', '--all-rows', ...flags], fx.root)
      expect(res.code).toBe(0)
      expect(res.out).toContain(`origin/${BRANCH}`)
      expect(res.out).not.toContain('remote branches not checked')
    }
  })
})

describe('local by default fetches nothing', () => {
  test('without --remote nothing is fetched', async () => {
    const fx = buildFixture()
    // A commit on the remote the worker has not fetched.
    const other = join(tempDir(), 'other')
    sh(tempDir(), ['clone', '-q', fx.bare, other])
    sh(other, ['commit', '-q', '--allow-empty', '-m', 'elsewhere'])
    sh(other, ['push', '-q', 'origin', 'main'])
    const before = sh(fx.root, ['rev-parse', 'origin/main'])

    const local = await run(['status'], fx.root)
    expect(local.code).toBe(0)
    expect(local.out).toContain('not fetched')
    expect(local.out).toContain(
      "Local only: nothing fetched, remote branches not checked; --all adds the default remote's branches. Pull requests not looked up: no provider for the default remote's host.",
    )
    expect(sh(fx.root, ['rev-parse', 'origin/main'])).toBe(before)
    const plan = JSON.parse((await run(['plan'], fx.root)).out) as Plan
    // `auto`, which asks no provider for a remote on a local path.
    expect(plan.options.provider).toBe('auto')
    expect(plan.options.remotes).toEqual([])
    expect(plan.repos[0]!.fetched).toEqual([])
    const fetched = JSON.parse(
      (await run(['plan', '--remote', '--provider', 'none'], fx.root)).out,
    ) as Plan
    expect(fetched.repos[0]!.fetched).toEqual(['origin'])

    const online = await run(['status', '--remote', '--provider', 'none'], fx.root)
    expect(online.code).toBe(0)
    expect(online.out).not.toContain('not fetched')
    expect(sh(fx.root, ['rev-parse', 'origin/main'])).not.toBe(before)
  })

  test('--against names the remote to measure against; --remotes is not a flag', async () => {
    const fx = buildFixture()
    const plan = JSON.parse((await run(['plan', '--against', 'origin'], fx.root)).out) as Plan
    expect(plan.options.against).toBe('origin')
    expect((JSON.parse((await run(['plan'], fx.root)).out) as Plan).options.against).toBeNull()
    const typo = await run(['status', '--remotes'], fx.root)
    expect(typo.code).toBe(2)
    expect(typo.err).toContain("unknown option '--remotes'")
    expect(typo.err).toContain('Did you mean --remote?')
    expect(
      (await run(['clean', '--plan', 'p.json', '--against', 'origin'], fx.root)).err,
    ).toContain('--against')
  })
})

describe('a local sweep looks up pull requests (#1305)', () => {
  interface Swept {
    repos: Array<{
      notes: string[]
      repo: { provider: unknown } | null
      rows: Array<{ kind: Kind; name: string; verdict: string; why: string; notes: string[] }>
    }>
  }
  type Rows = Swept['repos'][number]['rows']
  const LOCAL_ONLY =
    "Local only: nothing fetched, remote branches not checked; --all adds the default remote's branches."

  /** Real git, except that `git remote get-url origin` reports `url`. */
  const originAt = (url: string) =>
    interposedRunner((argv) =>
      getUrlOf(argv) === 'origin' ? { exitCode: 0, stdout: `${url}\n`, stderr: '' } : undefined,
    )

  /**
   * A checkout whose origin is `url` (default `acme/app` on github.com), with
   * two local branches that git alone cannot judge: `merged`, squash-merged
   * on the forge but not on the local `main`, and `open`, with an open PR.
   * `gh` knows both.
   */
  function fixture(gh: Parameters<typeof cannedGh>[1] = {}, url?: string) {
    const fx = withRemotes('repo-cleaner-local-prs', { origin: { github: 'acme/app' } })
    cleanups.push(fx.cleanup)
    const merged = fx.pushBranch('origin', 'merged')
    const open = fx.pushBranch('origin', 'open')
    const canned = cannedGh(
      [
        { number: 7, state: 'MERGED', headRefName: 'merged', headRefOid: merged },
        { number: 8, state: 'OPEN', headRefName: 'open', headRefOid: open },
      ],
      gh,
    )
    const git = url === undefined ? fx.git : originAt(url)
    const runners = { git, gh: canned }
    const cli = (...argv: string[]) => run([...argv, '--no-progress'], fx.root, { runners })
    const status = (...argv: string[]) => cli('status', ...argv)
    const swept = async (...argv: string[]) =>
      (JSON.parse((await status('--format', 'json', ...argv)).out) as Swept).repos[0]!
    const rows = async (...argv: string[]) => (await swept(...argv)).rows
    return { fx, gh: canned, runners, cli, status, swept, rows }
  }
  const branch = (all: Rows, name: string) =>
    all.find((r) => r.kind === 'branch' && r.name === name)
  const calls = (gh: { calls: string[][] }, ...head: string[]) =>
    gh.calls.filter((c) => head.every((word, i) => c[i] === word)).length

  test('a merged PR at the tip deletes the branch, an open one keeps it, and nothing is fetched', async () => {
    const { fx, gh, rows, status } = fixture()
    const before = sh(fx.root, ['for-each-ref', 'refs/remotes'])
    const all = await rows()
    expect(branch(all, 'merged')).toMatchObject({ verdict: 'delete', why: 'PR #7 merged' })
    expect(branch(all, 'open')).toMatchObject({ verdict: 'keep', why: 'open PR #8' })
    // No remote rows unless asked, and the remote-tracking refs are as they were.
    expect(all.filter((r) => r.kind === 'remote')).toEqual([])
    expect(sh(fx.root, ['for-each-ref', 'refs/remotes'])).toBe(before)
    expect(gh.listings.length).toBeGreaterThan(0)

    const text = await status()
    expect(text.code).toBe(0)
    expect(text.out).toContain(`${LOCAL_ONLY} Pull requests looked up with \`gh\`.`)
  })

  test('--provider none looks nothing up, and --provider github is accepted', async () => {
    const { gh, rows, status } = fixture()
    const none = await rows('--provider', 'none')
    expect(gh.listings.length).toBe(0)
    expect(branch(none, 'merged')?.verdict).toBe('review')
    expect((await status('--provider', 'none')).out).toContain(
      `${LOCAL_ONLY} No pull requests looked up (--provider none).`,
    )

    const github = await status('--provider', 'github')
    expect(github.code).toBe(0)
    expect(github.out).toContain('PR #7 merged')
  })

  for (const [what, gh, why, fix] of [
    ['missing', { installed: false }, '`gh` is not installed', 'install `gh`'],
    [
      'signed out or offline',
      { authenticated: false },
      '`gh` is not signed in, or cannot reach github.com',
      'check `gh auth status`',
    ],
  ] as const) {
    test(`with gh ${what}, the sweep says so once and judges on git alone`, async () => {
      const { gh: canned, rows, status } = fixture(gh)
      const all = await rows()
      expect(branch(all, 'merged')?.verdict).toBe('review')
      expect(branch(all, 'open')?.verdict).toBe('review')
      expect(canned.listings.length).toBe(0)

      const res = await status()
      expect(res.code).toBe(0)
      expect(res.err).toBe('')
      const footer = `${LOCAL_ONLY} Pull requests not looked up: ${why}. Without them, local rows are judged on git alone: ${fix}, or pass --provider none to stop asking.`
      expect(res.out.split(footer)).toHaveLength(2)
      expect(res.out).not.toContain('sign in')
    })
  }

  test('across several checkouts, gh is probed once and a missing gh is said once', async () => {
    const { fx } = fixture()
    const other = withRemotes('repo-cleaner-local-prs', { origin: { github: 'acme/lib' } })
    cleanups.push(other.cleanup)
    for (const gh of [cannedGh([]), cannedGh([], { installed: false })]) {
      const res = await run(['status', '--no-progress', fx.root, other.root], fx.root, {
        runners: { git: fx.git, gh },
      })
      expect(res.code).toBe(0)
      expect(res.err).toBe('')
      expect(calls(gh, '--version')).toBe(1)
      // `auth status --hostname github.com`, which the first listing asks for
      // too: once for the sweep, not once per checkout.
      const listed = gh.listings.length > 0
      expect(calls(gh, 'auth')).toBe(listed ? 1 : 0)
      if (listed) {
        expect(res.out).toContain('Pull requests looked up with `gh` for 2 of 2.')
      } else {
        expect(res.out.split('is not installed')).toHaveLength(2)
        expect(res.out).toContain('Pull requests not looked up for 2 of 2: `gh` is not installed.')
      }
    }
  })

  test('auto sends no other host to gh unless gh is signed in to it', async () => {
    // Bitbucket: a listing of acme/app on gh's own host would read github.com's acme/app.
    const bitbucket = fixture({ signedInHosts: ['github.com'] }, 'git@bitbucket.org:acme/app.git')
    const swept = await bitbucket.swept()
    expect(swept.repo?.provider).toBeNull()
    expect(branch(swept.rows, 'open')?.verdict).toBe('review')
    expect(bitbucket.gh.listings.length).toBe(0)
    // Said as what it is, with a fix that claims nothing of the host.
    const text = await bitbucket.status()
    expect(text.out).toContain(
      'Pull requests not looked up: `gh` is not signed in to bitbucket.org, or cannot reach it. If bitbucket.org is a GitHub server, sign in with `gh auth login --hostname bitbucket.org`;',
    )
    expect(branch(swept.rows, 'open')?.notes).toContain(
      'No PR lookup (`gh` is not signed in to bitbucket.org, or cannot reach it).',
    )
    // Named, the provider is asked whatever the host.
    await bitbucket.rows('--provider', 'github')
    expect(bitbucket.gh.listings.length).toBeGreaterThan(0)

    // A GitHub Enterprise host gh is signed in to is asked, by its own name.
    const enterprise = fixture(
      { signedInHosts: ['github.com', 'ghe.example.com'] },
      'https://ghe.example.com/acme/app.git',
    )
    expect(branch(await enterprise.rows(), 'merged')?.why).toBe('PR #7 merged')
    expect(enterprise.gh.listings[0]).toMatchObject({ repo: 'acme/app', host: 'ghe.example.com' })
  })

  test('a listing that fails is not counted as looked up', async () => {
    const { status } = fixture({ listError: 'HTTP 502' })
    const res = await status()
    expect(res.out).toContain('note: Listing PRs with `gh api` failed')
    expect(res.out).toContain(
      `${LOCAL_ONLY} Pull requests not looked up: \`gh api\` failed (see the note).`,
    )
  })

  test('with no default remote, a named provider is reported too', async () => {
    const fx = withRemotes('repo-cleaner-local-prs', { upstream: {}, fork: {} })
    cleanups.push(fx.cleanup)
    sh(fx.root, ['branch', '-q', '--unset-upstream'])
    const missing = await run(['status', '--no-progress', '--provider', 'github'], fx.root, {
      runners: { git: fx.git, gh: cannedGh([], { installed: false }) },
    })
    expect(missing.code).toBe(0)
    expect(missing.out).toContain(
      `${LOCAL_ONLY} Pull requests not looked up: \`gh\` is not installed.`,
    )
    const failed = await run(['status', '--no-progress', '--provider', 'github'], fx.root, {
      runners: { git: fx.git, gh: cannedGh([], { listError: 'HTTP 502' }) },
    })
    expect(failed.out).toContain('note: Listing PRs with `gh api` failed (HTTP 502)')
    expect(failed.out).toContain('Pull requests not looked up: `gh api` failed (see the note).')
  })

  test("a plan's row judged on a PR is dropped, with the reason, when clean cannot look it up", async () => {
    const { fx, runners, cli } = fixture()
    const planFile = join(tempDir(), 'p.json')
    expect((await cli('plan', '-o', planFile)).code).toBe(0)
    const offline = { git: runners.git, gh: cannedGh([], { installed: false }) }
    const res = await run(
      ['clean', '--plan', planFile, '--yes', '--format', 'json', '--no-progress'],
      fx.root,
      { runners: offline },
    )
    expect(res.code).toBe(0)
    const { dropped } = JSON.parse(res.out) as { dropped: Receipt['dropped'] }
    expect(dropped).toContainEqual(
      expect.objectContaining({
        row: 'branch:merged',
        reason: 'needs-pick',
        detail: expect.stringContaining(
          'PR #7, which the plan judged it on, could not be looked up again (`gh` is not installed)',
        ),
      }),
    )
    expect(sh(fx.root, ['branch', '--list', 'merged'])).not.toBe('')
  })
})

describe('color', () => {
  async function colorRun(
    argv: string[],
    cwd: string,
    env: Record<string, string | undefined>,
    deps: MainDeps = {},
  ) {
    const base: Record<string, string | undefined> = { ...process.env, TERM: 'xterm-256color' }
    delete base['NO_COLOR']
    delete base['FORCE_COLOR']
    const ctx = captureContext({
      cwd,
      env: { ...base, ...env },
      terminal: { stdin: true, stdout: true, stderr: false },
    })
    const code = await main(argv, ctx, {
      confirm: () => null,
      terminalSize: () => ({ width: 200, height: 40 }),
      ...deps,
    })
    return { code, out: ctx.io.out, err: ctx.io.err }
  }

  test('a terminal gets colored verdict words; NO_COLOR and a pipe do not', async () => {
    const fx = buildFixture()
    sh(fx.root, ['branch', 'gone-already'])
    const colored = await colorRun(['status'], fx.root, {})
    expect(colored.out).toContain('\x1b[31mdelete')
    expect(colored.out).toContain('\x1b[1m')
    expect((await colorRun(['status'], fx.root, { NO_COLOR: '1' })).out).not.toContain('\x1b[')
    expect((await run(['status'], fx.root)).out).not.toContain('\x1b[')
  })

  test('on a terminal clean lists every step, then checks each off as it runs', async () => {
    const fx = buildFixture()
    const res = await colorRun(
      ['clean', '--branch', BRANCH, ...REMOTE, '--yes', ...rowsOf(fx)],
      fx.root,
      { NO_COLOR: '1' },
    )
    expect(res.code).toBe(0)
    const out = res.out
    const preview = out.indexOf(`delete  remote:origin/${BRANCH}`)
    const done = out.indexOf(`✓ delete  remote:origin/${BRANCH}`)
    expect(preview).toBeGreaterThanOrEqual(0)
    expect(done).toBeGreaterThan(preview)
    expect(out).toContain(`✓ delete  worktree:`)
    expect(out).toContain(`✓ delete  branch:${BRANCH}`)
    // The steps are not listed a second time under the counts.
    expect(out).not.toMatch(/^ok {7}/m)
    expect(out).toContain('deleted: 1 worktree, 1 local branch, 1 remote branch')
    expect(branchRefs(fx.bare)).not.toContain(BRANCH)
  })

  test('a live run that fails shows the cross on the board and the error in full', async () => {
    const fx = buildFixture()
    const hook = join(fx.bare, 'hooks', 'pre-receive')
    writeFileSync(hook, '#!/bin/sh\nexit 1\n')
    chmodSync(hook, 0o755)
    const res = await colorRun(
      ['clean', '--branch', BRANCH, ...REMOTE, '--yes', '--pick', `remote:origin/${BRANCH}`],
      fx.root,
      { NO_COLOR: '1' },
    )
    expect(res.code).toBe(11)
    expect(res.out).toContain(`█ ✗ delete  remote:origin/${BRANCH}`)
    // Under the board, the full error.
    expect(res.out).toMatch(/\n {2}✗ delete +remote:origin\/feat\/s\n +.*pre-receive hook declined/)
  })

  // Root writes into a read-only directory, so the receipt can always be saved there.
  test.skipIf(process.getuid?.() === 0)(
    "a live run keeps a failed step's error when the receipt then cannot be saved",
    async () => {
      const fx = buildFixture()
      const receiptDir = join(tempDir(), 'receipts')
      mkdirSync(receiptDir)
      cleanups.push(() => chmodSync(receiptDir, 0o700))
      // The hook runs after the first save: it locks the receipt directory, then refuses the push.
      const hook = join(fx.bare, 'hooks', 'pre-receive')
      writeFileSync(hook, `#!/bin/sh\nchmod 500 '${receiptDir}'\nexit 1\n`)
      chmodSync(hook, 0o755)
      const res = await colorRun(
        [
          'clean',
          '--branch',
          BRANCH,
          ...REMOTE,
          '--yes',
          '--pick',
          `remote:origin/${BRANCH}`,
          '--receipt',
          join(receiptDir, 'r.json'),
        ],
        fx.root,
        { NO_COLOR: '1' },
      )
      expect(res.code).toBe(1)
      expect(res.out).toMatch(
        /\n {2}✗ delete +remote:origin\/feat\/s\n +.*pre-receive hook declined/,
      )
    },
  )

  test('a live run names a row its own re-check dropped after the preview', async () => {
    const fx = buildFixture()
    const res = await colorRun(
      ['clean', '--branch', BRANCH, ...REMOTE, ...rowsOf(fx)],
      fx.root,
      { NO_COLOR: '1' },
      {
        // The branch moves while the question is open.
        confirm: () => {
          sh(fx.worktree, ['commit', '-q', '--allow-empty', '-m', 'late'])
          return true
        },
      },
    )
    // After the preview's counts: the run's own output.
    const tail = res.out.slice(res.out.lastIndexOf('would delete:'))
    expect(tail).toMatch(/skip {2}branch:feat\/s\n +changed: /)
    expect(branchRefs(fx.root)).toContain(BRANCH)
  })

  test('the preview before the question is colored and summarized', async () => {
    const fx = buildFixture()
    looksFresh(fx)
    const asked: string[] = []
    const res = await colorRun(
      ['clean', '--branch', BRANCH, ...REMOTE],
      fx.root,
      {},
      {
        confirm: (q) => {
          asked.push(q)
          return false
        },
      },
    )
    expect(res.code).toBe(0)
    expect(asked).toEqual(['Delete 1 item?'])
    expect(res.out).toContain('\x1b[31mdelete')
    expect(res.out).toContain('\x1b[33mskip')
    expect(res.out).toContain('\x1b[1mwould delete: 1 remote branch')
    expect(branchRefs(fx.bare)).toContain(BRANCH)
  })
})

describe('prune rows', () => {
  test('a stale worktree link shows as prune in the report and the summary', async () => {
    const fx = buildFixture()
    rmSync(fx.worktree, { recursive: true, force: true })
    const report = await run(['status', ...REMOTE], fx.root)
    expect(report.code).toBe(0)
    const row = report.out.split('\n').find((l) => l.includes('wt s'))!
    expect(row).toMatch(/worktree\s+\S.*\s+prune\s+worktree directory no longer on disk/)
    expect(report.out).toMatch(/\d+ to delete, 1 to prune, \d+ to review/)

    const text = await run(['status', '--format', 'summary', ...REMOTE], fx.root)
    // worktrees: total 2 (primary + stale), merged, delete 0 (prune is counted apart), prune 1.
    expect(text.out).toMatch(/worktrees\s+2\s+\d+\s+0\s+1\s/)
    const json = JSON.parse(
      (await run(['status', '--format', 'json', ...REMOTE], fx.root)).out,
    ) as {
      repos: Array<{ counts: Record<Kind, Bucket> }>
      totals: Bucket
    }
    expect(json.repos[0]!.counts.worktree).toMatchObject({ prune: 1, delete: 0 })
    expect(json.totals.prune).toBe(1)
  })
})

describe('a remote URL target', () => {
  /** A run whose cache directory is a fresh temp dir, so the mirror is the test's own. */
  async function remoteRun(argv: string[], cwd: string, cache: string, deps: MainDeps = {}) {
    const ctx = captureContext({ cwd, env: { ...process.env, REPO_CLEANER_CACHE_DIR: cache } })
    const code = await main(argv, ctx, { confirm: () => null, ...deps })
    return { code, out: ctx.io.out, err: ctx.io.err }
  }
  const NONE = ['--provider', 'none']

  test('the report sweeps the remote branches of a URL with no checkout', async () => {
    const fx = buildFixture()
    const cache = tempDir()
    const away = tempDir()
    const res = await remoteRun(['status', urlOf(fx.bare), ...NONE], away, cache)
    expect(res.code).toBe(0)
    expect(res.out).toMatch(/remote\s+origin\/feat\/s\s+delete/)
    expect(res.out).not.toContain('worktree')
    expect(res.out).not.toMatch(/^ {2}branch /m)
    // One mirror, a clone with no files checked out.
    const mirrors = readdirSync(cache, { recursive: true }).filter((p) =>
      String(p).endsWith('.git'),
    )
    expect(mirrors).toHaveLength(1)
  })

  test('clean deletes the branch on the remote, and the mirror is reused', async () => {
    const fx = buildFixture()
    const cache = tempDir()
    const away = tempDir()
    const res = await remoteRun(['clean', urlOf(fx.bare), ...NONE, '--yes'], away, cache)
    expect(res.code).toBe(0)
    expect(branchRefs(fx.bare)).not.toContain(BRANCH)
    expect(branchRefs(fx.bare)).toContain('main')

    // A branch pushed since is found on the next run: the mirror is fetched, not re-cloned.
    sh(fx.root, ['push', '-q', 'origin', `main:refs/heads/feat/later`])
    const again = await remoteRun(['status', urlOf(fx.bare), ...NONE], away, cache)
    expect(again.code).toBe(0)
    expect(again.out).toMatch(/origin\/feat\/later\s+delete/)
  })

  test('a plan written from a URL runs later from anywhere', async () => {
    const fx = buildFixture()
    const cache = tempDir()
    const away = tempDir()
    const plan = join(away, 'p.json')
    expect((await remoteRun(['plan', urlOf(fx.bare), ...NONE, '-o', plan], away, cache)).code).toBe(
      0,
    )
    const cleaned = await remoteRun(['clean', '--plan', plan, '--yes'], tempDir(), cache)
    expect(cleaned.code).toBe(0)
    expect(cleaned.out).toContain('deleted: 1 remote branch')
    expect(branchRefs(fx.bare)).not.toContain(BRANCH)
  })

  test('refuses paths, --branch and other kinds, before cloning anything', async () => {
    const cache = tempDir()
    const cwd = tempDir()
    const url = 'https://example.invalid/u.git'
    expect((await remoteRun(['status', url, 'some/path'], cwd, cache)).code).toBe(2)
    expect((await remoteRun(['status', url, '--branch', 'x'], cwd, cache)).code).toBe(2)
    expect((await remoteRun(['status', url, '--worktrees'], cwd, cache)).code).toBe(2)
    expect((await remoteRun(['status', url, '--branches'], cwd, cache)).code).toBe(2)
    expect((await remoteRun(['status', url, '--offline'], cwd, cache)).code).toBe(2)
    expect(readdirSync(cache)).toEqual([])
  })

  test('an empty target is refused, not dropped in favour of the checkout you are in', async () => {
    const fx = buildFixture()
    const res = await remoteRun(['clean', '', ...REMOTE, '--yes'], fx.root, tempDir())
    expect(res.code).toBe(2)
    expect(res.err).toContain('a target is empty')
    expect(branchRefs(fx.root)).toContain(BRANCH)
  })

  test('--plan fixes what is swept, so a URL target is refused with it', async () => {
    const res = await remoteRun(
      ['clean', '--plan', 'p.json', 'https://example.invalid/u.git'],
      tempDir(),
      tempDir(),
    )
    expect(res.code).toBe(2)
    expect(res.err).toContain('targets')
  })

  test('a mirror that pushes elsewhere is refused, swept or from a plan', async () => {
    const fx = buildFixture()
    const cache = tempDir()
    const away = tempDir()
    const plan = join(away, 'p.json')
    expect((await remoteRun(['plan', urlOf(fx.bare), ...NONE, '-o', plan], away, cache)).code).toBe(
      0,
    )
    const mirror = (JSON.parse(readFileSync(plan, 'utf8')) as Plan).repos[0]!.root
    const elsewhere = makeBareAndWorker()
    cleanups.push(elsewhere.cleanup)
    sh(mirror, ['config', 'remote.origin.pushurl', elsewhere.bare.dir])

    const swept = await remoteRun(['plan', urlOf(fx.bare), ...NONE], away, cache)
    expect(swept.code).toBe(1)
    expect(swept.err).toContain('pushes somewhere other than')
    const report = await remoteRun(['status', urlOf(fx.bare), ...NONE], away, cache)
    expect(report.out).toContain('pushes somewhere other than')
    const cleaned = await remoteRun(['clean', '--plan', plan, '--yes'], away, cache)
    expect(cleaned.code).toBe(1)
    expect(cleaned.err).toContain('refusing to run')
    expect(branchRefs(fx.bare)).toContain(BRANCH)
  })

  test('a failed clone does not print the credentials in its URL', async () => {
    const res = await remoteRun(
      ['plan', 'https://me:SECRET@127.0.0.1:9/acme/repo.git?t=SECRET', ...NONE],
      tempDir(),
      tempDir(),
    )
    expect(res.code).toBe(1)
    expect(res.err).toContain('cannot clone https://127.0.0.1:9/acme/repo.git')
    expect(res.out + res.err).not.toContain('SECRET')
    const report = await remoteRun(
      ['status', 'https://me:SECRET@127.0.0.1:9/acme/repo.git?t=SECRET', ...NONE],
      tempDir(),
      tempDir(),
    )
    expect(report.out).toContain('cannot clone https://127.0.0.1:9/acme/repo.git')
    expect(report.out + report.err).not.toContain('SECRET')
  })

  test('a URL that cannot be cloned exits 1 and leaves nothing in the cache', async () => {
    const cache = tempDir()
    const res = await remoteRun(
      ['plan', urlOf(join(tempDir(), 'missing.git')), ...NONE],
      tempDir(),
      cache,
    )
    expect(res.code).toBe(1)
    expect(res.err).toContain('cannot clone')
    expect(
      readdirSync(cache, { recursive: true }).filter((p) => String(p).includes('partial')),
    ).toEqual([])
  })

  describe('cache', () => {
    test('list shows each clone with its URL, and remove drops one by URL', async () => {
      const fx = buildFixture()
      const cache = tempDir()
      const away = tempDir()
      const url = urlOf(fx.bare)
      expect((await remoteRun(['cache'], away, cache)).out).toMatch(/^no clones in /)
      expect((await remoteRun(['status', url, ...NONE], away, cache)).code).toBe(0)

      const list = await remoteRun(['cache', 'list'], away, cache)
      expect(list.code).toBe(0)
      expect(list.out).toContain(url)
      expect(list.out).toMatch(/1 clone, [\d.]+ (B|KB|MB), in /)
      const json = JSON.parse(
        (await remoteRun(['cache', '--format', 'json'], away, cache)).out,
      ) as {
        mirrors: Array<{ dir: string; url: string; problem: string | null }>
      }
      expect(json.mirrors).toHaveLength(1)
      expect(json.mirrors[0]).toMatchObject({ url, problem: null })

      // A URL after -- is one of remove's URLs.
      const removed = await remoteRun(['cache', 'remove', '--', url], away, cache)
      expect(removed.code).toBe(0)
      expect(existsSync(json.mirrors[0]!.dir)).toBe(false)
      const again = await remoteRun(['cache', 'remove', url], away, cache)
      expect(again.code).toBe(1)
      expect(again.err).toContain('no clone of')
    })

    test('remove --all removes every clone, a stopped clone included', async () => {
      const fx = buildFixture()
      const cache = tempDir()
      const away = tempDir()
      expect((await remoteRun(['status', urlOf(fx.bare), ...NONE], away, cache)).code).toBe(0)
      const dir = (
        JSON.parse((await remoteRun(['cache', '--format', 'json'], away, cache)).out) as {
          cache: string
        }
      ).cache
      mkdirSync(join(dir, 'x-123.partial-99'))
      mkdirSync(join(dir, 'y\x1b[31m-1.partial-98'))
      const listed = (await remoteRun(['cache'], away, cache)).out
      expect(listed).toContain('left by a stopped clone')
      expect(listed).not.toContain('\x1b')
      const res = await remoteRun(['cache', 'remove', '--all'], away, cache)
      expect(res.code).toBe(0)
      expect(readdirSync(dir)).toEqual([])
    })

    test('remove --format json names the URLs with no clone', async () => {
      const cache = tempDir()
      const away = tempDir()
      const res = await remoteRun(
        ['cache', 'remove', 'https://u:TOKEN@host.example/a/b.git', '--format', 'json'],
        away,
        cache,
      )
      expect(res.code).toBe(1)
      const json = JSON.parse(res.out) as {
        removed: string[]
        missing: string[]
        failed: unknown[]
      }
      expect(json).toMatchObject({
        removed: [],
        missing: ['https://host.example/a/b.git'],
        failed: [],
      })
      expect(res.out + res.err).not.toContain('TOKEN')
    })

    test('a clone that cannot be removed is reported, and the rest still go', async () => {
      if (process.platform === 'win32' || process.getuid?.() === 0) return
      const fx = buildFixture()
      const cache = tempDir()
      const away = tempDir()
      expect((await remoteRun(['status', urlOf(fx.bare), ...NONE], away, cache)).code).toBe(0)
      const dir = (
        JSON.parse((await remoteRun(['cache', '--format', 'json'], away, cache)).out) as {
          cache: string
        }
      ).cache
      const stuck = join(dir, 'z-stuck.partial-97')
      mkdirSync(join(stuck, 'inner'), { recursive: true })
      chmodSync(stuck, 0o500)
      try {
        const res = await remoteRun(['cache', 'remove', '--all'], away, cache)
        expect(res.code).toBe(1)
        expect(res.err).toContain('cannot remove')
        expect(readdirSync(dir)).toEqual(['z-stuck.partial-97'])
      } finally {
        chmodSync(stuck, 0o700)
      }
    })

    test('remove needs URLs or --all, and list takes neither', async () => {
      const cache = tempDir()
      const away = tempDir()
      expect((await remoteRun(['cache', 'remove'], away, cache)).code).toBe(2)
      expect((await remoteRun(['cache', 'remove', '--all', 'x'], away, cache)).code).toBe(2)
      expect((await remoteRun(['cache', 'list', 'x'], away, cache)).code).toBe(2)
      expect((await remoteRun(['cache', 'prune'], away, cache)).err).toContain('use list or remove')
    })
  })
})

describe('clean', () => {
  test('from a plan file: deletes everywhere and writes the receipt beside the plan', async () => {
    const fx = buildFixture()
    const plan = join(fx.root, '.plans', 'p.json')
    expect((await run(['plan', '--branch', 'HEAD', ...REMOTE, '-o', plan], fx.worktree)).code).toBe(
      0,
    )

    const cleaned = await run(
      ['clean', '--plan', plan, ...rowsOf(fx), '--yes', '--format', 'json'],
      fx.root,
    )
    expect(cleaned.code).toBe(0)
    const out = JSON.parse(cleaned.out) as {
      receiptPath: string
      receipt: Receipt
      summary: unknown
    }
    expect(out.receipt.status).toBe('complete')
    expect(out.summary).toMatchObject({ deleted: { worktree: 1, branch: 1, remote: 1 } })
    // The worktree path holds a space; the receipt's command quotes it.
    const remove = out.receipt.steps.find((s) => s.action === 'remove-worktree')!
    expect(remove.command).toContain(`'${fx.worktree}'`)
    expect(dirname(out.receiptPath)).toBe(dirname(plan))
    expect(basename(out.receiptPath)).toMatch(/^p\.receipt-.*\.json$/)
    expect(existsSync(out.receiptPath)).toBe(true)
    expect(existsSync(fx.worktree)).toBe(false)
    expect(branchRefs(fx.root)).not.toContain(BRANCH)
    expect(branchRefs(fx.bare)).not.toContain(BRANCH)
  })

  test('a target after -- is the target, a name that starts with a dash included', async () => {
    const fx = buildFixture()
    // Run from elsewhere: a dropped target would sweep this directory instead.
    const away = tempDir()
    const res = await run(['clean', '-y', '--', fx.root], away)
    expect(res.code).toBe(0)
    expect(res.out).toContain('status: complete')
    expect(existsSync(fx.worktree)).toBe(false)
    expect(branchRefs(fx.root)).not.toContain(BRANCH)

    const parent = tempDir()
    sh(parent, ['clone', '-q', fx.bare, '--', '-odd'])
    const odd = await run(['status', '--format', 'json', '--', './-odd'], parent)
    expect(odd.code).toBe(0)
    const report = JSON.parse(odd.out) as { repos: { repo: { root: string } | null }[] }
    expect(report.repos.map((r) => r.repo?.root)).toEqual([join(parent, '-odd')])
  })

  test('without a plan: sweeps, shows the steps, and deletes on yes', async () => {
    const fx = buildFixture()
    const asked: string[] = []
    const res = await run(['clean', '--branch', BRANCH, ...REMOTE, ...rowsOf(fx)], fx.root, {
      confirm: (q) => {
        asked.push(q)
        return true
      },
    })
    expect(res.code).toBe(0)
    expect(asked).toEqual(['Delete 3 items?'])
    expect(res.out).toContain('would delete: 1 worktree, 1 local branch, 1 remote branch')
    expect(res.out).toContain('deleted: 1 worktree, 1 local branch, 1 remote branch')
    expect(res.out).toMatch(/delete  branch:feat\/s\n +git /)
    expect(res.out).toContain('status: complete')
    expect(existsSync(fx.worktree)).toBe(false)
    expect(branchRefs(fx.bare)).not.toContain(BRANCH)
  })

  test('--spare leaves a remote branch, checks its tip, and deletes the rest', async () => {
    const fx = buildFixture()
    const spare = `remote:origin/${BRANCH}`
    const res = await run(
      [
        'clean',
        '--branch',
        BRANCH,
        ...REMOTE,
        '--yes',
        '--spare',
        spare,
        '--pick',
        `worktree:${fx.worktree}`,
        '--pick',
        `branch:${BRANCH}`,
      ],
      fx.root,
    )
    expect(res.code).toBe(0)
    expect(res.out).toContain('deleted: 1 worktree, 1 local branch')
    expect(res.out).toMatch(
      /ok +remote:origin\/feat\/s — git ls-remote origin refs\/heads\/feat\/s \(tip unchanged; spared\)/,
    )
    expect(branchRefs(fx.bare)).toContain(BRANCH)
    expect(branchRefs(fx.root)).not.toContain(BRANCH)
    const both = await run(
      ['clean', '--branch', BRANCH, ...REMOTE, '--yes', '--spare', spare, '--pick', spare],
      fx.root,
    )
    expect(both.code).toBe(2)
    expect(both.err).toContain('both picked and spared')
  })

  test('with no --pick a review row is dropped, not run', async () => {
    const fx = buildFixture()
    looksFresh(fx)
    const res = await run(['clean', '--branch', BRANCH, '--worktrees', '--yes'], fx.root)
    expect(res.code).toBe(0)
    expect(res.out).toContain('needs-pick')
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('a repository the sweep cannot read fails the run instead of reading as empty', async () => {
    const fx = buildFixture()
    sh(fx.root, ['remote', 'set-url', 'origin', join(tempDir(), 'missing.git')])
    const res = await run(['clean', '--remote', '--provider', 'none', '--yes'], fx.root)
    expect(res.code).toBe(1)
    expect(res.err).toContain('fetch of origin failed')
    const plan = await run(['plan', '--remote', '--provider', 'none'], fx.root)
    expect(plan.code).toBe(1)
    expect(plan.err).toContain('fetch of origin failed')
  })

  test('the receipt file records the rows the preview dropped', async () => {
    const fx = buildFixture()
    looksFresh(fx)
    const plan = join(fx.root, '.plans', 'p.json')
    await run(['plan', '--branch', BRANCH, ...REMOTE, '-o', plan], fx.root)
    const res = await run(['clean', '--plan', plan, '--yes', '--format', 'json'], fx.root)
    const out = JSON.parse(res.out) as { receiptPath: string; receipt: Receipt }
    const saved = JSON.parse(readFileSync(out.receiptPath, 'utf-8')) as Receipt
    expect(saved.dropped.map((d) => d.reason)).toContain('needs-pick')
    expect(saved.dropped).toEqual(out.receipt.dropped)
  })

  test('a run with no receipt file says so on stderr', async () => {
    const fx = buildFixture()
    const res = await run(['clean', '--branch', BRANCH, ...REMOTE, ...rowsOf(fx), '--yes'], fx.root)
    expect(res.code).toBe(0)
    expect(res.err).toContain('no receipt written')
  })

  test('an empty plan reports whether it was a dry run', async () => {
    const fx = buildFixture()
    const plan = join(fx.root, 'empty.json')
    const made = JSON.parse((await run(['plan'], fx.root)).out) as Plan
    writeFileSync(plan, JSON.stringify({ ...made, repos: [] }))
    const real = await run(['clean', '--plan', plan, '--yes', '--format', 'json'], fx.root)
    expect(real.code).toBe(0)
    expect(JSON.parse(real.out)).toMatchObject({ dryRun: false, steps: [], dropped: [] })
    const dry = await run(['clean', '--plan', plan, '--dry-run', '--format', 'json'], fx.root)
    expect(dry.code).toBe(0)
    expect(JSON.parse(dry.out)).toMatchObject({ dryRun: true, steps: [], dropped: [] })
    expect((await run(['clean', '--plan', plan, '--yes'], fx.root)).out).toMatch(
      /^would delete: nothing$/m,
    )
  })

  test('two clones of one remote: clean deletes each remote branch once', async () => {
    const fx = buildFixture()
    const parent = tempDir()
    sh(parent, ['clone', '-q', fx.bare, 'a'])
    sh(parent, ['clone', '-q', fx.bare, 'b'])
    sh(join(parent, 'a'), ['fetch', '-q'])
    const res = await run(
      ['clean', '--provider', 'none', '--offline', '--remote', '--yes', 'a', 'b'],
      parent,
    )
    expect(res.code).toBe(0)
    expect(res.out).toContain('duplicate')
    expect(res.out).toContain('status: complete')
    expect(branchRefs(fx.bare)).not.toContain(BRANCH)
  })

  /**
   * A fixture with a second merged branch pushed, so a step follows the gone
   * one, and `BRANCH` already deleted on the remote (as a forge does after
   * merge); the tracking ref stays until a prune.
   */
  function buildGoneFixture(): Fixture {
    const fx = buildFixture()
    sh(fx.root, ['branch', 'feat/t', 'main'])
    sh(fx.root, ['push', '-q', 'origin', 'feat/t'])
    sh(fx.bare, ['update-ref', '-d', `refs/heads/${BRANCH}`])
    return fx
  }

  // `clean` asks the remote itself before deleting on it, so an offline plan's
  // stale tracking refs never decide a remote step.
  test('offline, a remote branch the remote already deleted is skipped as gone, and the run goes on', async () => {
    const fx = buildGoneFixture()
    const res = await run(['clean', ...REMOTE_ONLY, '--yes', '--format', 'json'], fx.root)
    expect(res.code).toBe(0)
    const out = JSON.parse(res.out) as { receipt: Receipt; summary: unknown }
    expect(out.receipt.status).toBe('complete')
    expect(out.receipt.dropped).toContainEqual(
      expect.objectContaining({ row: `remote:origin/${BRANCH}`, reason: 'gone' }),
    )
    expect(out.receipt.steps.map((s) => s.row)).not.toContain(`remote:origin/${BRANCH}`)
    expect(branchRefs(fx.bare)).not.toContain('feat/t')
    expect(out.summary).toMatchObject({ deleted: { remote: 1 }, gone: 0 })
  })

  test('offline, the preview asks the remote too: a dry run shows the gone branch skipped', async () => {
    const fx = buildGoneFixture()
    const res = await run(['clean', ...REMOTE_ONLY, '--dry-run'], fx.root)
    expect(res.code).toBe(0)
    expect(res.out).toMatch(new RegExp(`skip +remote:origin/${BRANCH}\\n +gone`))
    expect(res.out).toContain('would delete: 1 remote branch')
    expect(res.out).toContain('skipped 1, not deleted: 1 gone')
  })

  test('offline, a remote that cannot be asked refuses even a dry run, naming the repository', async () => {
    const fx = buildGoneFixture()
    sh(fx.root, ['config', 'remote.origin.uploadpack', '/bin/false'])
    for (const mode of ['--dry-run', '--yes']) {
      const res = await run(['clean', ...REMOTE_ONLY, mode], fx.root)
      expect(res.code).not.toBe(0)
      expect(res.err).toContain(realpathSync(fx.root))
      expect(res.err).toMatch(/`git ls-remote origin` failed .*nothing was run/)
    }
    expect(branchRefs(fx.bare)).toContain('feat/t')
  })

  test('offline, a remote branch pushed to since the last fetch is skipped, and the run goes on', async () => {
    const fx = buildFixture()
    sh(fx.root, ['branch', 'feat/t', 'main'])
    sh(fx.root, ['push', '-q', 'origin', 'feat/t'])
    // Another clone pushes to BRANCH; this clone's tracking ref is now stale.
    const other = join(tempDir(), 'other')
    sh(dirname(other), ['clone', '-q', '-b', BRANCH, fx.bare, other])
    sh(other, ['commit', '-q', '--allow-empty', '-m', 'more'])
    sh(other, ['push', '-q', 'origin', BRANCH])
    const res = await run(['clean', ...REMOTE_ONLY, '--yes', '--format', 'json'], fx.root)
    expect(res.code).toBe(0)
    const out = JSON.parse(res.out) as { receipt: Receipt }
    expect(out.receipt.status).toBe('complete')
    // Judged on its new tip, it is no longer a plain delete, so it is skipped.
    expect(out.receipt.dropped.map((d) => d.row)).toContain(`remote:origin/${BRANCH}`)
    expect(out.receipt.steps.map((s) => s.row)).not.toContain(`remote:origin/${BRANCH}`)
    expect(branchRefs(fx.bare)).toContain(BRANCH)
    expect(branchRefs(fx.bare)).not.toContain('feat/t')
  })

  for (const mode of ['offline', 'online'] as const) {
    test(`${mode}, a spared remote branch that is gone at the run refuses it`, async () => {
      const fx = buildFixture()
      const spare = `remote:origin/${BRANCH}`
      const plan = join(tempDir(), 'p.json')
      const sweepFlags = mode === 'offline' ? REMOTE : ['--remote', '--provider', 'none']
      expect((await run(['plan', ...sweepFlags, '--remote', '-o', plan], fx.root)).code).toBe(0)
      // The branch is deleted on the remote after the plan.
      sh(fx.bare, ['update-ref', '-d', `refs/heads/${BRANCH}`])
      const res = await run(['clean', '--plan', plan, '--yes', '--spare', spare], fx.root)
      // The run's re-check asks the remote, so it sees the branch gone before any step.
      expect(res.code).not.toBe(0)
      expect(res.err).toContain(`spared ${spare} is no longer on the remote; refusing to run`)
    })
  }

  test('a row that turns into a review row while the question waits is dropped, not run', async () => {
    const fx = buildFixture()
    sh(fx.root, ['branch', 'extra', 'main'])
    const res = await run(['clean', '--branches'], fx.root, {
      confirm: () => {
        // Work lands on `extra` after the preview judged it merged.
        sh(fx.root, ['checkout', '-q', 'extra'])
        sh(fx.root, ['commit', '-q', '--allow-empty', '-m', 'late'])
        sh(fx.root, ['checkout', '-q', 'main'])
        return true
      },
    })
    expect(res.code).toBe(0)
    expect(res.out).toMatch(/skipped\s+branch:extra — needs-pick/)
    expect(branchRefs(fx.root)).toContain('refs/heads/extra')
  })

  test('a no deletes nothing', async () => {
    const fx = buildFixture()
    const res = await run(['clean', '--branch', BRANCH, ...REMOTE], fx.root, {
      confirm: () => false,
    })
    expect(res.code).toBe(0)
    expect(res.err).toContain('nothing deleted')
    expect(existsSync(fx.worktree)).toBe(true)
    expect(branchRefs(fx.root)).toContain(BRANCH)
  })

  test('with no terminal and no --yes it refuses, after showing the steps', async () => {
    const fx = buildFixture()
    looksFresh(fx)
    const res = await run(['clean', '--branch', BRANCH, ...REMOTE], fx.root)
    expect(res.code).toBe(2)
    expect(res.out).toContain(`delete  remote:origin/${BRANCH}`)
    // The branch goes only with its worktree, which needs --pick here.
    expect(res.out).toContain('which this run does not remove')
    expect(res.out).toContain('would delete: 1 remote branch')
    expect(res.err).toContain('--yes')
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('--dry-run deletes nothing and writes no receipt', async () => {
    const fx = buildFixture()
    const plan = join(fx.root, '.plans', 'p.json')
    await run(['plan', '--branch', BRANCH, ...REMOTE, '-o', plan], fx.root)
    const dry = await run(['clean', '--plan', plan, '--dry-run', '--format', 'json'], fx.root)
    expect(dry.code).toBe(0)
    const out = JSON.parse(dry.out) as { dryRun: boolean; receiptPath?: unknown }
    expect(out.dryRun).toBe(true)
    expect(out.receiptPath).toBeUndefined()
    expect(readdirSync(dirname(plan))).toEqual(['p.json'])
    expect(branchRefs(fx.root)).toContain(BRANCH)
  })

  test('--plan - reads the plan from stdin', async () => {
    const fx = buildFixture()
    const plan = (await run(['plan', '--branch', BRANCH, ...REMOTE], fx.root)).out
    const res = await run(
      [
        'clean',
        '--plan',
        '-',
        '--yes',
        '--spare',
        `worktree:${fx.worktree}`,
        '--spare',
        `branch:${BRANCH}`,
      ],
      fx.root,
      {
        readStdin: () => plan,
      },
    )
    expect(res.code).toBe(0)
    expect(res.out).toContain('status: complete')
    expect(branchRefs(fx.bare)).not.toContain(BRANCH)
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('a row whose risk was not allowed is dropped, not deleted', async () => {
    const fx = buildFixture()
    sh(fx.worktree, ['commit', '-q', '--allow-empty', '-m', 'unmerged'])
    const res = await run(['clean', '--branch', BRANCH, '--worktrees', '--yes'], fx.root)
    expect(res.code).toBe(0)
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('a failed step exits 11 under text and json; --receipt names the file', async () => {
    const fx = buildFixture()
    const plan = join(fx.root, '.plans', 'p.json')
    expect((await run(['plan', '--branch', BRANCH, ...REMOTE, '-o', plan], fx.root)).code).toBe(0)
    const hook = join(fx.bare, 'hooks', 'pre-receive')
    writeFileSync(hook, '#!/bin/sh\nexit 1\n')
    chmodSync(hook, 0o755)

    const receipt = join(fx.root, 'r.json')
    const args = ['clean', '--plan', plan, '--yes', '--pick', `remote:origin/${BRANCH}`]
    const text = await run([...args, '--receipt', receipt], fx.root)
    expect(text.code).toBe(11)
    expect(text.out).toContain('(failed)')
    expect((JSON.parse(readFileSync(receipt, 'utf-8')) as Receipt).status).toBe('failed')
    const json = await run([...args, '--format', 'json'], fx.root)
    expect(json.code).toBe(11)
    expect((JSON.parse(json.out) as { receipt: Receipt }).receipt.status).toBe('failed')
  })
})

describe('refused combinations', () => {
  /** Nothing of the fixture's branch was deleted: worktree, local branch and remote branch. */
  function untouched(fx: Fixture): void {
    expect(existsSync(fx.worktree)).toBe(true)
    expect(branchRefs(fx.root)).toContain(BRANCH)
    expect(branchRefs(fx.bare)).toContain(BRANCH)
  }

  function refused(res: { code: number; err: string }, code: 1 | 2, message?: string): void {
    expect(res.code).toBe(code)
    if (message !== undefined) expect(res.err).toContain(message)
  }

  describe('exit 2, before anything is deleted', () => {
    test('the same row in --pick and --spare', async () => {
      const fx = buildFixture()
      const row = `remote:origin/${BRANCH}`
      refused(
        await run(
          ['clean', '--branch', BRANCH, ...REMOTE, '--pick', row, '--spare', row, '--yes'],
          fx.root,
        ),
        2,
        'both picked and spared',
      )
      // Named differently, it is still the same row.
      refused(
        await run(
          ['clean', ...REMOTE, '--pick', BRANCH, '--spare', `branch:${BRANCH}`, '--yes'],
          fx.root,
        ),
        2,
        'both picked and spared',
      )
      untouched(fx)
    })

    test('--allow <risk>=<row> for a spared row', async () => {
      const fx = buildFixture()
      refused(
        await run(
          [
            'clean',
            ...REMOTE,
            '--spare',
            `branch:${BRANCH}`,
            '--allow',
            `abandon-unmerged=branch:${BRANCH}`,
            '--yes',
          ],
          fx.root,
        ),
        2,
        'is spared',
      )
      untouched(fx)
    })

    test('--allow <risk>=<row> for a spared row', async () => {
      const fx = buildFixture()
      refused(
        await run(
          [
            'clean',
            ...REMOTE,
            '--spare',
            `branch:${BRANCH}`,
            '--allow',
            `abandon-unmerged=branch:${BRANCH}`,
            '--yes',
          ],
          fx.root,
        ),
        2,
        'is spared',
      )
      untouched(fx)
    })

    test('a picked or spared row of a kind --only leaves out', async () => {
      const fx = buildFixture()
      refused(
        await run(['clean', '--worktrees', '--pick', `branch:${BRANCH}`, '--yes'], fx.root),
        2,
        'the sweep has no branch rows',
      )
      refused(
        await run(['clean', '--pick', `remote:origin/${BRANCH}`, '--yes'], fx.root),
        2,
        'the sweep has no remote rows',
      )
      refused(
        await run(['clean', '--branches', '--spare', `worktree:${fx.worktree}`, '--yes'], fx.root),
        2,
        'the sweep has no worktree rows',
      )
      refused(
        await run(
          ['clean', '--worktrees', '--allow', `abandon-unmerged=branch:${BRANCH}`, '--yes'],
          fx.root,
        ),
        2,
        'the sweep has no branch rows',
      )
      untouched(fx)
    })

    test('a picked or spared row that is not one of --branch rows', async () => {
      const fx = buildFixture()
      sh(fx.root, ['branch', 'other', 'main'])
      refused(
        await run(
          ['clean', '--branch', BRANCH, ...REMOTE, '--pick', 'branch:other', '--yes'],
          fx.root,
        ),
        2,
        `is not a row of --branch ${BRANCH}`,
      )
      refused(
        await run(
          ['clean', '--branch', BRANCH, ...REMOTE, '--spare', 'remote:origin/other', '--yes'],
          fx.root,
        ),
        2,
        `is not a row of --branch ${BRANCH}`,
      )
      untouched(fx)
      expect(branchRefs(fx.root)).toContain('refs/heads/other')
    })

    test('--branch with more than one target, a remote URL, or the default branch', async () => {
      const fx = buildFixture()
      const parent = tempDir()
      sh(parent, ['clone', '-q', fx.bare, 'a'])
      sh(parent, ['clone', '-q', fx.bare, 'b'])
      refused(await run(['status', '--branch', BRANCH, 'a', 'b'], parent), 2, 'one repository')
      refused(
        await run(['clean', '--branch', BRANCH, 'a', 'b', '--yes'], parent),
        2,
        'one repository',
      )
      // A directory that holds two checkouts is more than one target too.
      refused(await run(['status', '--branch', BRANCH], parent), 2, 'one repository')
      refused(
        await run(['status', '--branch', BRANCH, 'https://example.invalid/r.git'], tempDir()),
        2,
        'remote URL',
      )
      refused(await run(['status', '--branch', 'main'], fx.root), 2, 'default branch')
      refused(await run(['clean', '--branch', 'main', '--yes'], fx.root), 2, 'default branch')
      untouched(fx)
    })

    test('--plan with targets or sweep options', async () => {
      const fx = buildFixture()
      const plan = join(tempDir(), 'p.json')
      expect((await run(['plan', '-o', plan], fx.root)).code).toBe(0)
      for (const extra of [
        [fx.root],
        ['--worktrees'],
        ['--branch', BRANCH],
        ['--remote'],
        ['--offline'],
        ['--against', 'origin'],
        ['--provider', 'none'],
      ]) {
        refused(
          await run(['clean', '--plan', plan, ...extra, '--yes'], fx.root),
          2,
          '--plan already fixed what is swept',
        )
      }
      untouched(fx)
    })

    test('--plan - without --yes or --dry-run', async () => {
      const fx = buildFixture()
      const plan = (await run(['plan'], fx.root)).out
      refused(await run(['clean', '--plan', '-'], fx.root, { readStdin: () => plan }), 2, '--yes')
      expect(
        (await run(['clean', '--plan', '-', '--dry-run'], fx.root, { readStdin: () => plan })).code,
      ).toBe(0)
      untouched(fx)
    })

    test('--yes with --dry-run, and --receipt with --dry-run', async () => {
      const fx = buildFixture()
      refused(await run(['clean', '--yes', '--dry-run'], fx.root), 2, 'contradict')
      const receipt = join(tempDir(), 'r.json')
      refused(await run(['clean', '--dry-run', '--receipt', receipt], fx.root), 2, '--receipt')
      expect(existsSync(receipt)).toBe(false)
      untouched(fx)
    })

    test('--offline without --remote, for every command that sweeps', async () => {
      const fx = buildFixture()
      for (const verb of [['status'], ['plan'], ['clean', '--yes']]) {
        refused(
          await run([...verb, '--offline'], fx.root),
          2,
          '--offline has no effect without remote rows',
        )
      }
      untouched(fx)
    })

    test('--all with a named remote', async () => {
      const fx = buildFixture()
      refused(
        await run(['clean', '--all', '--remote=origin', '--yes'], fx.root),
        2,
        'write them out',
      )
      untouched(fx)
    })

    test('a target that is no directory but a remote: --remote with a space', async () => {
      const fx = buildFixture()
      for (const verb of [['status'], ['clean', '--yes']]) {
        refused(
          await run([...verb, '--remote', 'origin'], fx.root),
          2,
          'origin is a remote, not a directory: write --remote=origin',
        )
      }
      untouched(fx)
    })

    test('--fetch with --offline, or with remote rows only', async () => {
      const fx = buildFixture()
      refused(await run(['status', '--fetch', '--all', '--offline'], fx.root), 2, 'contradict')
      refused(
        await run(['status', '--fetch', '--remote'], fx.root),
        2,
        'fetch their remotes anyway',
      )
    })

    test('a remote URL target with --only worktree or branch, --offline, or a checkout', async () => {
      const fx = buildFixture()
      const cache = tempDir()
      const env = { ...process.env, REPO_CLEANER_CACHE_DIR: cache }
      const at = async (argv: string[]) => {
        const ctx = captureContext({ cwd: tempDir(), env })
        return { code: await main(argv, ctx, { confirm: () => null }), err: ctx.io.err }
      }
      const url = urlOf(fx.bare)
      refused(await at(['clean', url, '--worktrees', '--yes']), 2, 'only remote branches')
      refused(await at(['clean', url, '--branches', '--yes']), 2, 'only remote branches')
      refused(await at(['clean', url, '--offline', '--yes']), 2, '--offline would have no effect')
      refused(await at(['clean', url, fx.root, '--yes']), 2, 'apart from checkouts')
      expect(readdirSync(cache)).toEqual([])
      untouched(fx)
    })

    test('--all-rows with any --format but text', async () => {
      const fx = buildFixture()
      for (const format of ['json', 'summary', 'commands']) {
        const res = await run(['status', '--all-rows', '--format', format], fx.root)
        refused(res, 2, '--all-rows has no effect')
        expect(res.code).toBe(2)
      }
      expect((await run(['status', '--all-rows', '--format', 'text'], fx.root)).code).toBe(0)
    })
  })

  describe('exit 1, after the sweep and before deleting', () => {
    test('a picked, spared or allowed row the plan does not have', async () => {
      const fx = buildFixture()
      const plan = join(tempDir(), 'p.json')
      expect((await run(['plan', ...REMOTE, '-o', plan], fx.root)).code).toBe(0)
      refused(
        await run(['clean', '--plan', plan, '--pick', 'branch:nope', '--yes'], fx.root),
        1,
        'no such row in the plan',
      )
      refused(
        await run(['clean', '--plan', plan, '--spare', 'remote:origin/nope', '--yes'], fx.root),
        1,
        'no such row in the plan',
      )
      refused(
        await run(['clean', '--plan', plan, '--allow', 'abandon-unmerged=nope', '--yes'], fx.root),
        1,
        'no such row in the plan',
      )
      // Swept now rather than planned: the same.
      refused(
        await run(['clean', ...REMOTE, '--pick', 'branch:nope', '--yes'], fx.root),
        1,
        'no such row in the plan',
      )
      untouched(fx)
    })

    test('a row name that matches rows in more than one repository', async () => {
      const fx = buildFixture()
      const parent = tempDir()
      for (const name of ['a', 'b']) {
        sh(parent, ['clone', '-q', fx.bare, name])
        sh(join(parent, name), ['branch', 'dup', 'main'])
      }
      refused(await run(['clean', '--pick', 'dup', '--yes'], parent), 1, 'matches 2 rows')
      expect(branchRefs(join(parent, 'a'))).toContain('refs/heads/dup')
      expect(branchRefs(join(parent, 'b'))).toContain('refs/heads/dup')
      // Named by its full id it is still in both; swept one repository at a time it is one row.
      expect((await run(['clean', 'a', '--pick', 'dup', '--yes'], parent)).code).toBe(0)
      expect(branchRefs(join(parent, 'a'))).not.toContain('refs/heads/dup')
      expect(branchRefs(join(parent, 'b'))).toContain('refs/heads/dup')
    })

    test('a spared remote branch that moved since the plan stops the run', async () => {
      const fx = buildFixture()
      const plan = join(tempDir(), 'p.json')
      expect((await run(['plan', '--branch', BRANCH, ...REMOTE, '-o', plan], fx.root)).code).toBe(0)
      const other = join(tempDir(), 'other')
      sh(tempDir(), ['clone', '-q', fx.bare, other])
      sh(other, ['checkout', '-q', BRANCH])
      sh(other, ['commit', '-q', '--allow-empty', '-m', 'moved'])
      sh(other, ['push', '-q', 'origin', BRANCH])
      sh(fx.root, ['fetch', '-q', 'origin'])
      const res = await run(
        [
          'clean',
          '--plan',
          plan,
          '--spare',
          `remote:origin/${BRANCH}`,
          '--pick',
          `worktree:${fx.worktree}`,
          '--yes',
        ],
        fx.root,
      )
      refused(res, 1, 'moved since the plan')
      expect(existsSync(fx.worktree)).toBe(true)
      expect(branchRefs(fx.root)).toContain(BRANCH)
    })

    test('a version 1 plan', async () => {
      const fx = buildFixture()
      const plan = join(tempDir(), 'v1.json')
      writeFileSync(plan, JSON.stringify({ version: 1, created_at: 'x', repos: [] }))
      refused(await run(['clean', '--plan', plan, '--yes'], fx.root), 1, 'is version 1')
      refused(
        await run(['clean', '--plan', '-', '--yes'], fx.root, {
          readStdin: () => readFileSync(plan, 'utf8'),
        }),
        1,
        'Sweep again',
      )
      untouched(fx)
    })
    // A plan where nothing could run still has its --spare and --allow rows checked.
    test('a spared or allowed row the plan does not have, when no plan row could run', async () => {
      const fx = buildFixture()
      // The fixture's only local branch besides main is held by its worktree: nothing could run.
      const plan = JSON.parse((await run(['plan', '--branches'], fx.root)).out) as Plan
      expect(plan.repos[0]!.rows.every((r) => r.action === null)).toBe(true)
      refused(
        await run(['clean', '--branches', '--spare', 'branch:nope', '--yes'], fx.root),
        1,
        'no such row in the plan',
      )
      refused(
        await run(['clean', '--branches', '--allow', 'abandon-unmerged=nope', '--yes'], fx.root),
        1,
        'no such row in the plan',
      )
    })
  })

  describe('allowed, because nothing contradicts', () => {
    test('the same row picked twice runs once', async () => {
      const fx = buildFixture()
      sh(fx.root, ['branch', 'extra', 'main'])
      const res = await run(
        [
          'clean',
          '--branches',
          '--pick',
          'branch:extra',
          '--pick',
          'branch:extra',
          '--pick',
          'extra',
          '--yes',
          '--format',
          'json',
        ],
        fx.root,
      )
      expect(res.code).toBe(0)
      const out = JSON.parse(res.out) as { receipt: Receipt; summary: { deleted: unknown } }
      expect(out.summary.deleted).toMatchObject({ branch: 1 })
      expect(out.receipt.steps.filter((s) => s.row === 'branch:extra')).toHaveLength(1)
      expect(branchRefs(fx.root)).not.toContain('refs/heads/extra')
    })

    test('--allow <risk> with --allow <risk>=<row>: the broader one covers it', async () => {
      const fx = buildFixture()
      sh(fx.worktree, ['commit', '-q', '--allow-empty', '-m', 'unmerged'])
      const row = `worktree:${fx.worktree}`
      const res = await run(
        [
          'clean',
          '--worktrees',
          '--pick',
          row,
          '--allow',
          'abandon-unmerged',
          '--allow',
          `abandon-unmerged=${row}`,
          '--yes',
        ],
        fx.root,
      )
      expect(res.code).toBe(0)
      expect(res.out).toContain('deleted: 1 worktree')
      expect(existsSync(fx.worktree)).toBe(false)
    })

    test('--allow for a risk no row that runs carries: the preview lists it as unused', async () => {
      const fx = buildFixture()
      const res = await run(
        [
          'clean',
          '--branch',
          BRANCH,
          ...REMOTE,
          ...rowsOf(fx),
          '--allow',
          'discard-changes',
          '--allow',
          `confirm-open-pr=branch:${BRANCH}`,
          '--dry-run',
        ],
        fx.root,
      )
      expect(res.code).toBe(0)
      expect(res.out).toContain('unused: --allow discard-changes (no row that runs carries it)')
      expect(res.out).toContain(`unused: --allow confirm-open-pr=branch:${BRANCH}`)
      const json = JSON.parse(
        (
          await run(
            [
              'clean',
              '--branch',
              BRANCH,
              ...REMOTE,
              ...rowsOf(fx),
              '--allow',
              'discard-changes',
              '--dry-run',
              '--format',
              'json',
            ],
            fx.root,
          )
        ).out,
      ) as { dryRun: boolean; unusedAllows: unknown }
      expect(json.dryRun).toBe(true)
      expect(json.unusedAllows).toEqual([{ risk: 'discard-changes', row: null }])
      untouched(fx)
    })

    // A plan holds blocked and structural rows too, so a pick of one is skipped with its reason.
    test('picking a blocked row: it is skipped and shown with the reason', async () => {
      const fx = buildFixture()
      sh(fx.root, ['worktree', 'lock', fx.worktree])
      const res = await run(
        ['clean', '--worktrees', '--pick', `worktree:${fx.worktree}`, '--dry-run'],
        fx.root,
      )
      expect(res.code).toBe(0)
      expect(res.out).toMatch(/skip +worktree:.*\n +blocked: /)
      expect(existsSync(fx.worktree)).toBe(true)
    })

    test('picking a keep row: it is skipped and shown with the reason', async () => {
      const fx = buildFixture()
      const res = await run(['clean', '--branches', '--pick', 'branch:main', '--dry-run'], fx.root)
      expect(res.code).toBe(0)
      expect(res.out).toMatch(/skip +branch:main\n +keep: /)
      expect(branchRefs(fx.root)).toContain('refs/heads/main')
    })

    test('--only remote without --remote: asking for remote branches implies the network', async () => {
      const fx = buildFixture()
      const res = await run(
        ['status', '--remote', '--provider', 'none', '--offline', '--all-rows'],
        fx.root,
      )
      expect(res.code).toBe(0)
      expect(res.out).toContain(`origin/${BRANCH}`)
      const plan = JSON.parse(
        (await run(['plan', '--remote', '--provider', 'none'], fx.root)).out,
      ) as Plan
      expect(plan.options).toMatchObject({ only: ['remote'], remotes: [''] })
      expect(plan.repos[0]!.fetched).toEqual(['origin'])
    })
  })
})

describe('branch mode', () => {
  test('an emitted command acts on a path with a space when pasted into sh', () => {
    const fx = buildFixture()
    const command = worktreeRemoveCommand(fx.root, fx.worktree)
    spawnRunner('sh').run(['-c', command], { cwd: tempDir() })
    expect(existsSync(fx.worktree)).toBe(false)
  })

  test('--branch from a directory holding two checkouts is refused', async () => {
    const a = buildFixture()
    const b = buildFixture()
    const parent = tempDir()
    sh(parent, ['clone', '-q', a.bare, 'a'])
    sh(parent, ['clone', '-q', b.bare, 'b'])
    const res = await run(['status', '--branch', BRANCH], parent)
    expect(res.code).toBe(2)
    expect(res.err).toContain('one repository')
  })

  test('--branch on the default branch is refused', async () => {
    const fx = buildFixture()
    const res = await run(['status', '--branch', 'main'], fx.root)
    expect(res.code).toBe(2)
    expect(res.err).toContain('default branch')
  })
})

/** `text` as a literal inside a regular expression. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

describe('a pull request listing that fails (#653)', () => {
  /** The remote branch was dropped as needing confirm-open-pr, and is still on the remote. */
  function expectKeptForConfirmOpenPr(fx: Fixture, receipt: Receipt): void {
    expect(receipt.dropped).toContainEqual(
      expect.objectContaining({
        row: `remote:origin/${BRANCH}`,
        reason: 'not-allowed',
        detail: 'needs confirm-open-pr',
      }),
    )
    expect(sh(fx.root, ['ls-remote', '--heads', 'origin', BRANCH])).not.toBe('')
  }
  /** Put `script` on PATH as `gh` until `fn` settles. */
  async function withGh<T>(script: string, fn: () => Promise<T>): Promise<T> {
    const bin = tempDir()
    writeFileSync(join(bin, 'gh'), script)
    chmodSync(join(bin, 'gh'), 0o755)
    vi.stubEnv('PATH', `${bin}:${process.env['PATH'] ?? ''}`)
    try {
      return await fn()
    } finally {
      vi.unstubAllEnvs()
    }
  }
  /** A `gh` that is installed and signed in, but whose every listing fails with `stderr`. */
  const withFailingGh = <T>(stderr: string, fn: () => Promise<T>): Promise<T> =>
    withGh(
      `#!/bin/sh\ncase "$1" in --version|auth) exit 0;; esac\nprintf '%b' '${stderr}' >&2\nexit 1\n`,
      fn,
    )
  const GH = ['--all', '--offline', '--provider', 'github', '--no-progress']
  // An escape sequence in the provider's output must not reach the terminal.
  const STDERR = '\\033[31mboom: no such repository\\n'

  test('every output names the failure, with terminal controls stripped', async () => {
    const fx = buildFixture()
    await withFailingGh(STDERR, async () => {
      const commands = await run(['status', ...GH, '--format', 'commands'], fx.root)
      expect(commands.code).toBe(0)
      expect(commands.err).toMatch(
        // The sweep names the repository by its real path (macOS: /var is /private/var).
        new RegExp(
          `^repo-cleaner status: ${escapeRegExp(realpathSync(fx.root))}: Listing PRs with \`gh api\` failed \\(.*boom`,
          'm',
        ),
      )
      expect(commands.err).not.toContain('\x1b')

      const summary = await run(['status', ...GH, '--format', 'summary'], fx.root)
      expect(summary.out).toContain('note: Listing PRs with `gh api` failed')

      const planFile = join(tempDir(), 'p.json')
      const plan = await run(['plan', ...GH, '-o', planFile], fx.root)
      expect(plan.code).toBe(0)
      expect(plan.err).toContain('repo-cleaner plan: ')
      expect(plan.err).toContain('Listing PRs with `gh api` failed')

      // A saved plan's re-check sweeps again, and says what it judged without.
      const dry = await run(['clean', '--plan', planFile, '--dry-run'], fx.root)
      expect(dry.code).toBe(0)
      expect(dry.err).toContain('repo-cleaner clean: ')
      expect(dry.err).toContain('Listing PRs with `gh api` failed')
      expect(dry.err).not.toContain('\x1b')
    })
  })

  test('clean reports every swept repository, one with nothing to run included', async () => {
    const fx = buildFixture()
    // A second repository with only its default branch: nothing in it is selected.
    const pair = makeBareAndWorker()
    cleanups.push(pair.cleanup)
    const bare = pair.worker.dir
    sh(bare, ['commit', '--allow-empty', '-m', 'initial'])
    sh(bare, ['push', '-q', '-u', 'origin', 'main'])
    await withFailingGh(STDERR, async () => {
      const res = await run(
        ['clean', ...GH, '--dry-run', '--format', 'json', fx.root, bare],
        fx.root,
      )
      expect(res.code).toBe(0)
      const out = JSON.parse(res.out) as { notes: { repo: string; note: string }[] }
      expect(out.notes.map((n) => n.repo).sort()).toEqual(
        [realpathSync(fx.root), realpathSync(bare)].sort(),
      )
      // A local bare remote names no forge, so the note says how to stop asking.
      expect(out.notes[0]?.note).toContain('Pass `--provider none` if this remote has no PRs.')
      for (const dir of [fx.root, bare]) {
        expect(res.err).toContain(`repo-cleaner clean: ${realpathSync(dir)}: Listing PRs`)
      }
      // Each repository's note once: a dry run never reaches the run's re-check.
      expect(res.err.split('\n').filter((l) => l.includes(realpathSync(bare)))).toHaveLength(1)
    })
  })

  test("a listing failure that only the run's own re-check meets is printed, and drops the row", async () => {
    const fx = buildFixture()
    // A gh whose first listing (the sweep's) answers and every later one fails.
    // It takes the checkout for a clone of o/r, as gh does for one on GitHub.
    const clone = JSON.stringify({ nameWithOwner: 'o/r', url: 'https://github.com/o/r' })
    const empty = JSON.stringify({
      data: {
        repository: {
          pullRequests: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
        },
      },
    })
    const script = (count: string): string =>
      [
        '#!/bin/sh',
        'case "$1" in --version|auth) exit 0;; esac',
        `if [ "$1" = repo ]; then echo '${clone}'; exit 0; fi`,
        `n=$(cat '${count}' 2>/dev/null || echo 0); n=$((n + 1)); echo $n > '${count}'`,
        `if [ "$n" -eq 1 ]; then echo '${empty}'; exit 0; fi`,
        "echo 'boom: rate limited' >&2",
        'exit 1',
        '',
      ].join('\n')
    const count = join(tempDir(), 'listings')
    await withGh(script(count), async () => {
      const res = await run(['clean', ...GH, '--yes', '--format', 'json'], fx.root)
      expect(res.code).toBe(0)
      expect(Number(readFileSync(count, 'utf-8'))).toBeGreaterThan(1)
      const lines = res.err.split('\n').filter((l) => l.includes('Listing PRs'))
      expect(lines).toHaveLength(1)
      expect(lines[0]).toContain('rate limited')
      // The preview's listing answered, so only the run's re-check can drop the row.
      const out = JSON.parse(res.out) as { receipt: Receipt }
      expectKeptForConfirmOpenPr(fx, out.receipt)
    })
  })

  test('with gh signed out, a remote branch is not deleted without confirm-open-pr', async () => {
    const fx = buildFixture()
    // Installed, but every other call, `auth status` included, fails.
    await withGh('#!/bin/sh\ncase "$1" in --version) exit 0;; esac\nexit 1\n', async () => {
      const res = await run(['clean', ...GH, '--yes', '--format', 'json'], fx.root)
      expect(res.code).toBe(0)
      expect(res.err).toContain('Could not check for open PRs: `gh` is not signed in')
      const out = JSON.parse(res.out) as { receipt: Receipt }
      expectKeptForConfirmOpenPr(fx, out.receipt)
    })
  })

  test('a remote branch with no known PR is not deleted without confirm-open-pr', async () => {
    const fx = buildFixture()
    await withFailingGh(STDERR, async () => {
      const res = await run(['clean', ...GH, '--yes', '--format', 'json'], fx.root)
      expect(res.code).toBe(0)
      // The preview and the run both re-check and both find the listing failed;
      // the note is printed once.
      expect(res.err.split('\n').filter((l) => l.includes('Listing PRs'))).toHaveLength(1)
      const out = JSON.parse(res.out) as { receipt: Receipt }
      expectKeptForConfirmOpenPr(fx, out.receipt)
    })
  })
})
