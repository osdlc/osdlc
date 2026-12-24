/**
 * Finds every library that has not had its first release and publishes it.
 *
 *   package-checks publish [--dry-run] [--yes]
 *
 * It shows the plan, checks the logins the plan needs, asks once, then:
 *
 * - npm: runs `stage` for the packages, which publishes a placeholder where
 *   there is none and adds the trusted publisher. The real version comes only
 *   from the publish workflow, which signs it with provenance, so it then
 *   looks at the workflow's last run on `main` and starts it again when it
 *   failed or was cancelled.
 * - crates.io: runs `first-release` for the crates, which publishes the real
 *   version, and waits when crates.io takes no more new crates.
 *
 * What is done is skipped, so it can be stopped and run again.
 */

import { spawnRunner } from '@osdlc/command-seam'
import { Git } from '@osdlc/typed-git'

import { confirm, firstRelease } from './first-release.ts'
import { cratesIoLogin, githubLogin, loginLine, npmLogin, type Login } from './logins.ts'
import { DEFAULT_WORKFLOW, githubRepository, stage } from './stage.ts'
import { findUnpublished, type Unpublished, type UnpublishedReport } from './unpublished.ts'

/** What {@link publish} takes. */
export interface PublishOptions {
  dryRun?: boolean | undefined
  /** Publish without asking. */
  yes?: boolean | undefined
}

/** Says what the publish workflow will do for `packages`, and starts its last run again when that failed. */
export function npmWorkflow(
  packages: Unpublished[],
  repository: string,
  root: string,
  dryRun: boolean,
): boolean {
  const names = packages.map((p) => `${p.name} ${p.version}`).join(', ')
  console.log(`\n${names}: published by the workflow ${DEFAULT_WORKFLOW}, not from this machine.`)
  const gh = spawnRunner('gh')
  const list = gh.run(
    [
      ...['run', 'list', '--repo', repository, '--workflow', DEFAULT_WORKFLOW, '--branch', 'main'],
      ...['--limit', '1', '--json', 'databaseId,status,conclusion,url'],
    ],
    { cwd: root },
  )
  if (list.exitCode !== 0) {
    console.error(`  its runs could not be read: ${list.stderr.trim()}`)
    return false
  }
  const [run] = JSON.parse(list.stdout) as {
    databaseId: number
    status: string
    conclusion: string
    url: string
  }[]
  if (run === undefined) {
    console.log('  It has not run yet. It runs on the next push to main.')
    return true
  }
  if (run.status !== 'completed') {
    console.log(`  A run is ${run.status.replace('_', ' ')} and publishes them: ${run.url}
  A push to main can cancel it while it waits.`)
    return true
  }
  if (run.conclusion === 'success') {
    console.log(`  Its last run passed without publishing them: ${run.url}
  It publishes them on the next push to main, or once the Version Packages pull request is merged.`)
    return true
  }
  if (dryRun) {
    console.log(`  would start its last run again (${run.conclusion}): ${run.url}`)
    return true
  }
  const again = gh.run(
    [
      ...['run', 'rerun', String(run.databaseId), '--repo', repository],
      ...(run.conclusion === 'failure' ? ['--failed'] : []),
    ],
    { cwd: root },
  )
  if (again.exitCode !== 0) {
    console.error(`  its last run did not start again: ${again.stderr.trim()}\n  ${run.url}`)
    return false
  }
  console.log(`  Started its last run again (${run.conclusion}): ${run.url}`)
  return true
}

/** What {@link publish} will do, in order, as text. */
export function planText({ npm, crates }: UnpublishedReport): string {
  const part = (title: string, all: Unpublished[]): string[] =>
    all.length === 0
      ? []
      : [[title, ...all.map((u) => `  ${u.name} ${u.version}: ${u.state}`)].join('\n')]
  const at = (step: Unpublished['step'], all: Unpublished[]) => all.filter((u) => u.step === step)
  const steps = [
    ...part(
      'npm: publish a placeholder where there is none, and let the publish workflow publish the package',
      at('first', npm),
    ),
    ...part(
      `npm: check that ${DEFAULT_WORKFLOW} publishes the real version, and start its last run again if it failed`,
      [...at('first', npm), ...at('ci', npm)],
    ),
    ...part(
      'crates.io: publish the crate, let the release workflow publish the next versions, and make the tag and GitHub release',
      at('first', crates),
    ),
  ]
  const left = [
    ...part('its release hold is removed in a pull request', at('hold', crates)),
    ...part('the release workflow publishes the new version', at('ci', crates)),
  ]
  return [
    steps.length === 0 ? 'Nothing to publish.' : 'Plan',
    ...steps.map((s, i) => `${i + 1}. ${s}`),
    ...left.map((s) => `Left alone until ${s}`),
  ].join('\n\n')
}

/** Publishes every library of the repository at `root` that needs a first release. Returns the exit code. */
export async function publish(root: string, options: PublishOptions = {}): Promise<number> {
  const dryRun = options.dryRun ?? false
  const report = await findUnpublished(root)
  const first = (all: Unpublished[]) => all.filter((u) => u.step === 'first')
  const packages = first(report.npm)
  const crates = first(report.crates)
  const waiting = report.npm.filter((u) => u.step !== 'hold')
  console.log(planText(report))
  if (crates.length === 0 && waiting.length === 0) return 0

  const repository = githubRepository(new Git(root).remoteGetUrl('origin') ?? '')
  if (repository === null) throw new Error('the origin remote is not a GitHub repository')
  const logins: Login[] = [
    ...(packages.length > 0 ? [npmLogin(root)] : []),
    ...(crates.length > 0 ? [await cratesIoLogin()] : []),
    githubLogin(repository, root),
  ]
  console.log(`\n${logins.map(loginLine).join('\n')}`)
  if (!dryRun && logins.some((l) => !l.ok)) {
    console.error('Nothing was published. Fix the logins and run this again.')
    return 1
  }
  if (
    !dryRun &&
    !options.yes &&
    !(await confirm('\nGo ahead with this plan? A published version cannot be removed.'))
  ) {
    console.log('Nothing published.')
    return 1
  }

  // npm first: it may ask for a one-time password, and the crates may wait for an hour.
  const staged =
    packages.length === 0 ||
    stage(
      packages.map((p) => p.target),
      { dryRun, root, scope: null },
    ) === 0
  const queued = waiting.length === 0 || (staged && npmWorkflow(waiting, repository, root, dryRun))
  const released =
    crates.length === 0 ||
    (await firstRelease(
      crates.map((c) => c.target),
      { dryRun, yes: true, root },
    )) === 0
  return staged && queued && released ? 0 : 1
}
