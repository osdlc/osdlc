/**
 * `pr-update kept push`: copy a failed PR's kept worktree out of pr-update's cache, as a branch
 * pushed to a remote or to a local repository, so it outlives the tree. A kept tree is evidence
 * that pr-update removes when the PR moves, under `--retry-failed` or `--discard-kept`, and that
 * a cache cleaner can remove at any time; a pushed branch is the person's.
 *
 * `kept` is a group, as `mirror` and `trust` are: a noun for what is acted on, then the verb.
 *
 * The tree is found through its record (`kept/<host>/<owner>/<name>/<number>.json` in the state
 * directory), with every check `findKept` makes, and its commit is read from the list of
 * worktrees of the git directory the record names. No git runs in the tree itself, and every git
 * runs with hooks off (`targetGitOptions`): the pushing repository's hooks never run. Before
 * any git runs in that git directory it is checked as a run checks it (`checkClaimedClone` for a
 * managed clone, against the clone directory a run would use, `gitDirProblem` otherwise), since
 * whoever can write its `config` chooses what git runs there. A local repository pushed to runs
 * its own receive hooks, as a server does: git starts its `receive-pack` without the config
 * pr-update passes.
 */

import {
  CommandError,
  UsageError,
  defineCommand,
  defineGroup,
  type Group,
} from '@osdlc/cli-tool/command'
import { isCommandFailed } from '@osdlc/command-seam'
import { homeDir } from '@osdlc/tiered-dirs'
import { Git } from '@osdlc/typed-git'
import { existsSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'

import { aliasResolver, checkCheckout, gitRunner, loadLayers, type CliSeams } from './commands.ts'
import { standaloneTrees } from './defaults.ts'
import { isGone } from './folders.ts'
import { gitDirProblem } from './locate.ts'
import { machineFile } from './machine.ts'
import { checkClaimedClone, claimsToBeClone, cloneKeyOf, loadMirrorSetting } from './mirror.ts'
import { walkedDir } from './mirror-cli.ts'
import { SurveyUsageError, parsePrKey, surveyTargets } from './survey.ts'
import { isScratchBranch, worktreeAt } from './run-trees.ts'
import { targetGitOptions } from './update/execute.ts'
import { findKept, keptPushBranch, type KeptRefusal } from './update/kept.ts'

/**
 * Why `gitDir`, which claims to be a managed clone, may not be used, or null: it must be a clone of
 * the clone directory, `flag` (`--mirror-dir`, absolute) or else the one a run would use
 * ({@link loadMirrorSetting} over `env`), that passes {@link checkClaimedClone}.
 */
function cloneProblem(
  gitDir: string,
  flag: string | undefined,
  env: Record<string, string | undefined>,
  notice: (line: string) => void,
): string | null {
  let dir: string
  try {
    dir = loadMirrorSetting(machineFile({ env }), { flag, env, home: homeDir({ env }), notice })
      .setting.dir
  } catch (e) {
    return `the clone directory to check ${gitDir} against cannot be had: ${(e as Error).message}`
  }
  const check = checkClaimedClone(dir, gitDir)
  if (check === 'clone') return null
  return check === 'missing' ? `${gitDir} is gone` : check.foreign
}

const output = z.object({
  repo: z.string().describe('host/owner/name of the PR.'),
  number: z.number().int().describe('The PR number.'),
  worktree: z.string().describe('The kept worktree, absolute.'),
  sha: z.string().describe('The commit pushed: the kept worktree’s HEAD.'),
  to: z.string().describe('Where it was pushed: a remote name, a URL, or a local path, absolute.'),
  branch: z.string().describe('The branch it was pushed as.'),
  replaced: z
    .string()
    .nullable()
    .describe('The commit the branch held before, replaced under --force; null when it was new.'),
})

type Output = z.infer<typeof output>

function text(out: Output): string {
  const was = out.replaced === null ? '' : `, replacing ${out.replaced.slice(0, 12)}`
  return `pushed ${out.sha.slice(0, 12)} from ${out.worktree} to ${out.to} as ${out.branch}${was}\n`
}

/**
 * Why `name` cannot be the branch `kept push` pushes as, or null: git's own rules (`git
 * check-ref-format`), so a name git would refuse is a usage error before anything is read, and
 * no `pr-update/` branch.
 */
export function branchNameProblem(name: string): string | null {
  const bad =
    name === '' ||
    name === '@' ||
    name.startsWith('-') ||
    name.startsWith('/') ||
    name.endsWith('/') ||
    name.endsWith('.') ||
    name.endsWith('.lock') ||
    name.includes('..') ||
    name.includes('//') ||
    name.includes('@{') ||
    name.split('/').some((part) => part.startsWith('.') || part.endsWith('.lock')) ||
    // Control characters, space, and `~ ^ : ? * [ \`.
    // eslint-disable-next-line no-control-regex
    /[\x00-\x20\x7f~^:?*[\\]/.test(name)
  if (bad) return `--branch ${name}: not a branch name git accepts`
  // pr-update makes and deletes its own `pr-update/` branches in any checkout it serves, so a
  // pushed branch there would not stay the person's.
  if (name.startsWith('pr-update/')) {
    return `--branch ${name}: pr-update/ branches are pr-update’s, which a later run can replace or delete; pick another name`
  }
  return null
}

/** Whether `to` reads as a URL: `scheme://...`, or scp-like `[user@]host:path`. */
function isUrl(to: string): boolean {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(to)) return true
  // `C:\x` and `C:/x` are Windows paths, not a host `C`.
  return /^[^/\\]+:/.test(to) && !/^[a-z]:[\\/]/i.test(to)
}

/**
 * What `--to` names, for git: a remote of the repository as written, a URL as written, else a
 * local path made absolute against `cwd` (a path starting `~/` from the home directory). git
 * runs in the git directory, so a relative path would be read from there.
 *
 * @throws UsageError when it is none of these: no remote of that name, and no folder there.
 */
function destination(
  to: string,
  remotes: readonly string[],
  cwd: string,
  env: Record<string, string | undefined>,
): string {
  if (to === '') throw new UsageError('--to is empty')
  if (remotes.includes(to) || isUrl(to)) return to
  const path = to.startsWith('~/') ? join(homeDir({ env }), to.slice(2)) : resolve(cwd, to)
  if (!existsSync(path)) {
    throw new UsageError(`--to ${to}: not a remote of this repository, a URL, or a folder`)
  }
  return isAbsolute(path) ? path : resolve(path)
}

/** The `kept` group: `push`. `git` runs git, for a test. */
export function keptCommand(seams: CliSeams = {}): Group {
  return defineGroup({
    summary: 'the kept worktrees of failed PRs: push one out of the cache',
    description:
      'update --keep-failed keeps the worktree of a PR that ended conflict or failed, where it ' +
      'ran, in pr-update’s cache, and removes it when the PR’s head or base moves, under ' +
      '--retry-failed or --discard-kept, or with the clone. A cache cleaner can remove it at any ' +
      'time. kept push copies one out as a branch.',
    commands: {
      push: defineCommand({
        summary: 'push a kept worktree’s HEAD to a remote or a local repository, as a branch',
        description:
          'Finds the kept worktree of <pr> through its record, and pushes its HEAD commit to ' +
          '--to as --branch (default kept/<owner>-<name>-<number>; not a pr-update/ branch, ' +
          'which pr-update makes and deletes). <pr> is a ' +
          'number of the project root’s repository (its origin remote), or of --repo, or ' +
          'owner/name#<number>. --to is a remote of the repository, a URL, or a local path. A ' +
          'branch that is there already is refused, unless --force, which replaces it only ' +
          'while it holds the commit read just before (--force-with-lease). The tree is not ' +
          'changed. Hooks are off in the repository pushed from; a local repository pushed to ' +
          'runs its own receive hooks, as a server does. The git directory that owns the tree ' +
          'is checked first, as a run checks a clone or a located checkout, and not used when ' +
          'it or its config belongs to another user or others can write it, or when it holds ' +
          'the clone marker outside the clone directory (--mirror-dir, PR_UPDATE_MIRROR_DIR, ' +
          'mirror_dir or the default). Exits 1 when the ' +
          'PR has no kept worktree, its owner is not used, the branch is there without --force, ' +
          'or the push fails.',
        positionals: [
          {
            name: 'pr',
            required: true,
            help: 'The PR: a number, or owner/name#<number>.',
          },
        ],
        flags: {
          to: {
            kind: 'string',
            valueName: 'remote-or-path',
            required: true,
            help: 'Where to push: a remote name, a URL, or a local repository’s path.',
          },
          branch: {
            kind: 'string',
            valueName: 'name',
            help: 'The branch to push as, not under pr-update/. Default kept/<owner>-<name>-<number>.',
          },
          force: {
            kind: 'boolean',
            help: 'Replace a branch that is there already, with --force-with-lease.',
          },
          mirrorDir: {
            kind: 'string',
            valueName: 'dir',
            help:
              'The clone directory a managed clone that owns the tree must be in, an absolute ' +
              'path or one starting ~/, instead of PR_UPDATE_MIRROR_DIR, mirror_dir or the ' +
              'default: the one update --mirror-dir named when it kept the tree, say.',
          },
          repo: {
            kind: 'string',
            valueName: 'owner/name',
            help: 'The PR’s repository, as owner/name or host/owner/name, instead of the project root’s.',
          },
        },
        examples: [
          'kept push 7 --to origin',
          'kept push 7 --to ~/src/api --branch look-at-7',
          'kept push acme/api#7 --to git@github.com:me/api.git --force',
        ],
        output,
        kind: 'kept-push',
        schemaVersion: 1,
        run({ flags, positionals }, ctx) {
          checkCheckout(ctx, seams)
          const [word = ''] = positionals
          const key = parsePrKey(word)
          const number = key?.number ?? (/^[1-9]\d*$/.test(word) ? Number(word) : null)
          if (number === null || !Number.isSafeInteger(number)) {
            throw new UsageError(`<pr> ${word}: not a PR number or owner/name#<number>`)
          }
          if (key !== null && flags.repo !== undefined) {
            throw new UsageError(`<pr> ${word} names its repository; leave out --repo`)
          }
          const mirrorDir = walkedDir(flags.mirrorDir, ctx.env)
          if (flags.branch !== undefined) {
            const problem = branchNameProblem(flags.branch)
            if (problem !== null) throw new UsageError(problem)
          }
          const repoFlag = key?.repo ?? flags.repo
          const git = gitRunner(seams)
          const layers = loadLayers(ctx, seams)
          let found
          try {
            found = surveyTargets(
              { remote: 'origin', repo: repoFlag === undefined ? [] : [repoFlag] },
              {
                projectRoot: ctx.cwd,
                git,
                ports: { locate: () => null },
                codeHostOverride: layers.merged.code_host.override,
                resolveAlias: aliasResolver(seams, (l) => ctx.note(l)),
              },
            )
          } catch (e) {
            if (e instanceof SurveyUsageError) throw new UsageError(e.message)
            throw e
          }
          const t = found.targets[0]
          if (t === undefined) {
            throw new UsageError(
              'no --repo, and the working directory has no origin remote naming a repository',
            )
          }
          const cloneKey = cloneKeyOf(t)
          const repo = `${cloneKey.host}/${t.repo}`
          const trees = standaloneTrees(cloneKey, ctx.env)
          const refused: KeptRefusal[] = []
          const record = findKept(
            { dir: trees.kept, trees: trees.worktrees },
            t.repo,
            number,
            (r) => refused.push(r),
          )
          const notKept = (why: string): CommandError =>
            new CommandError(`${repo}#${number}: ${why}`, { code: 'not-kept' })
          if (record === null) {
            throw notKept(
              refused.length > 0
                ? `its kept record ${refused[0]!.record} is refused: ${refused[0]!.reason}`
                : 'no kept worktree (update --apply --keep-failed keeps one when the PR fails)',
            )
          }
          if (record.gitDir === undefined || isGone(record.gitDir)) {
            throw notKept(`the git directory of its kept worktree ${record.path} is gone`)
          }
          // Whoever can write the owner's config chooses what git runs there, so the owner is
          // checked as a run checks it before any git runs in it: a managed clone as a clone, any
          // other git directory as a located checkout's.
          const ownerProblem = claimsToBeClone(record.gitDir)
            ? cloneProblem(record.gitDir, mirrorDir, ctx.env, (l) => ctx.note(l))
            : gitDirProblem(record.gitDir)
          if (ownerProblem !== null) {
            throw new CommandError(
              `${repo}#${number}: the git directory of its kept worktree is not used: ${ownerProblem}`,
              { code: 'owner-refused' },
            )
          }
          // Its owner's list, not git in the tree: a folder that is not a worktree can hold a
          // `.git` file that points anywhere.
          const owning = new Git(record.gitDir, targetGitOptions(git))
          const entry = worktreeAt(owning.worktrees(), record.path)
          if (entry === undefined || entry.head === null) {
            throw notKept(`${record.path} is not a worktree of ${record.gitDir}`)
          }
          if (isScratchBranch(entry.branch)) {
            throw notKept(`${record.path} is a run’s worktree, on its scratch branch`)
          }
          const sha = entry.head
          const to = destination(flags.to, owning.remotes(), ctx.cwd, ctx.env)
          const branch = flags.branch ?? keptPushBranch(t.repo, number)
          const ref = `refs/heads/${branch}`
          const failed = (e: unknown): CommandError =>
            new CommandError(
              `cannot push to ${to}: ${isCommandFailed(e) ? e.result.stderr.trim() || e.message : (e as Error).message}`,
              { code: 'push-failed' },
            )
          let there: string | null
          try {
            there = owning.lsRemote(to, ref).find((r) => r.ref === ref)?.sha ?? null
          } catch (e) {
            throw failed(e)
          }
          if (there !== null && flags.force !== true) {
            throw new CommandError(
              `${to} has ${branch} already, at ${there.slice(0, 12)}; pass --force to replace it`,
              { code: 'branch-exists' },
            )
          }
          let report
          try {
            report = owning.push(to, `${sha}:${ref}`, { forceWithLease: { ref, expect: there } })
          } catch (e) {
            throw failed(e)
          }
          const rejected = report.refs.find((r) => r.flag === '!')
          if (rejected !== undefined) {
            throw new CommandError(
              `${to} refused ${branch}: ${rejected.summary}${report.stderr.trim() === '' ? '' : `\n${report.stderr.trim()}`}`,
              { code: 'push-failed' },
            )
          }
          return { repo, number, worktree: record.path, sha, to, branch, replaced: there }
        },
        text,
      }),
    },
  })
}
