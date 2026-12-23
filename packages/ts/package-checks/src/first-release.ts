/**
 * Publishes the first version of new crates from the owner's machine and sets
 * up CI to publish the later ones. crates.io can only add a trusted publisher
 * to a crate that already exists, so CI cannot do this without a stored token.
 *
 *   package-checks first-release [--dry-run] [--yes] [--workflow <file>] [--environment <name>] <crate> ...
 *
 * It releases `main` as it is on `origin`, from a temporary worktree, so it
 * neither reads nor changes the checkout it runs in. It refuses a crate whose
 * `publish` list names only other registries. For each crate it:
 *
 * 1. removes `publish = false` from the crate's Cargo.toml, in the worktree
 *    only, and checks the crate's shape as a published crate;
 * 2. publishes every named crate to crates.io with one `cargo publish`, which
 *    orders them by dependency, and waits when crates.io takes no more new crates;
 * 3. adds the GitHub Actions trusted publisher through the crates.io API;
 * 4. creates the tag `<crate>/v<version>` and its GitHub release with `gh`.
 *
 * A step already done is skipped, so a re-run after a failure is safe. A
 * publish cannot be undone, so it asks first unless `--yes` is given.
 *
 * The token is CARGO_REGISTRY_TOKEN, or the one `cargo login` stored. It needs
 * the `publish-new` and `trusted-publishing` scopes. The token
 * and the `gh` login are checked before the publish. A dry run needs neither:
 * it says which are missing, builds and packages the crates and uploads nothing.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'

import { spawnRunner } from '@osdlc/command-seam'
import { Git } from '@osdlc/typed-git'

import { CONFIG_FILE, loadConfig } from './config.ts'
import {
  configsApi,
  cratesIoToken,
  indexEntries,
  otherRegistries,
  swappedName,
  USER_AGENT,
  type CargoMetadata,
  type CargoPackage,
} from './crates-io.ts'
import { githubLogin, cratesIoLogin, loginLine } from './logins.ts'
import { sections } from './markdown.ts'
import { capture, tee } from './run.ts'
import { checkWorkspace, parseToml } from './shape-rs.ts'
import { githubRepository } from './stage.ts'

/** The default trusted-publisher workflow. */
export const CRATE_WORKFLOW = 'release-plz.yml'

/** The default trusted-publisher environment. */
export const CRATE_ENVIRONMENT = 'crates-io'

/** The branch on `origin` a first release is made from. */
const BRANCH = 'main'

/** crates.io takes this many new crates from one account at once, then one more every ten minutes. */
const NEW_CRATE_BURST = 5

/** What {@link firstRelease} takes besides the crates. */
export interface FirstReleaseOptions {
  dryRun?: boolean | undefined
  /** Publish without asking. */
  yes?: boolean | undefined
  workflow?: string | undefined
  environment?: string | undefined
  /** Waits for crates.io's limit on new crates; resolves false to stop. The default waits on the clock. */
  wait?: ((until: Date) => Promise<boolean>) | undefined
  /** The repository root. */
  root?: string | undefined
}

/** The GitHub Actions workflow a crate trusts. */
export interface TrustedPublisher {
  crate: string
  repository_owner: string
  repository_name: string
  workflow_filename: string
  environment: string
}

/** Cargo.toml text without the `publish = false` line of its `[package]` table. */
export function withoutHold(manifest: string): string {
  let table = ''
  return manifest
    .split('\n')
    .filter((line) => {
      const header = /^\s*\[+([^\]]+)\]/.exec(line)
      if (header !== null) table = header[1]!.trim()
      return !(table === 'package' && /^\s*publish\s*=\s*false\s*(#.*)?$/.test(line))
    })
    .join('\n')
}

/** The text under a changelog's `## [<version>]` heading, or under `## [Unreleased]` when it has none. */
export function releaseNotes(changelog: string, version: string): string {
  const notes = new Map<string, string>()
  for (const { heading, body } of sections(changelog)) {
    const name = /^\[?([^\]\s]+)/.exec(heading)?.[1]
    if (name !== undefined) notes.set(name.toLowerCase(), body.trim())
  }
  return notes.get(version) || notes.get('unreleased') || ''
}

/** Adds `publisher` to its crate. Returns false when the crate already has it. */
export async function addTrustedPublisher(
  publisher: TrustedPublisher,
  token: string,
): Promise<boolean> {
  const { github_configs } = (await configsApi(
    token,
    `?crate=${encodeURIComponent(publisher.crate)}`,
  )) as {
    github_configs: (Omit<TrustedPublisher, 'environment'> & { environment: string | null })[]
  }
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  const present = github_configs.some(
    (c) =>
      same(c.repository_owner, publisher.repository_owner) &&
      same(c.repository_name, publisher.repository_name) &&
      c.workflow_filename === publisher.workflow_filename &&
      c.environment === publisher.environment,
  )
  if (present) return false
  await configsApi(token, '', { github_config: publisher })
  return true
}

/** A crate to release, and how far it already is. */
interface Target {
  pkg: CargoPackage
  repository: string
  published: boolean
}

/** Reads the named crates and checks that each can have its first release. Throws listing every problem. */
async function readTargets(
  names: string[],
  metadata: CargoMetadata,
  unreleased: string[],
): Promise<Target[]> {
  const members = metadata.packages.filter((p) => metadata.workspace_members.includes(p.id))
  const problems: string[] = []
  const targets: Target[] = []
  for (const name of new Set(names)) {
    const pkg = members.find((p) => p.name === name)
    if (pkg === undefined) {
      problems.push(`${name}: no such crate in the workspace on origin/${BRANCH}`)
      continue
    }
    if (unreleased.includes(name)) {
      problems.push(`${name}: never released (\`unreleasedCrates\` in ${CONFIG_FILE})`)
      continue
    }
    const others = otherRegistries(pkg)
    if (others !== null) {
      problems.push(
        `${name}: \`publish\` allows only ${others.join(', ')}. Only a crate for crates.io is released here`,
      )
      continue
    }
    const repository = githubRepository(pkg.repository ?? '')
    if (repository === null) {
      problems.push(`${name}: \`repository\` does not name a GitHub repository`)
      continue
    }
    const entries = await indexEntries(name)
    const published = entries?.some((e) => e.vers === pkg.version) ?? false
    if (entries !== null && !published)
      problems.push(
        `${name}: already on crates.io, without ${pkg.version}. Only a first release is made here; CI publishes later versions`,
      )
    const swapped = swappedName(name)
    if (entries === null && swapped !== name && (await indexEntries(swapped)) !== null)
      problems.push(
        `${name}: crates.io has ${swapped} and treats \`-\` and \`_\` as the same. Rename the crate`,
      )
    targets.push({ pkg, repository, published })
  }
  const releasing = new Set(targets.map((t) => t.pkg.name))
  for (const { pkg, published } of targets) {
    if (published) continue
    for (const dep of pkg.dependencies ?? []) {
      // cargo drops a dev-dependency that has only a path.
      if (dep.path === undefined || (dep.kind === 'dev' && dep.req === '*')) continue
      if (!releasing.has(dep.name) && (await indexEntries(dep.name)) === null)
        problems.push(
          `${pkg.name}: needs ${dep.name}, which is not on crates.io. Name it in the same command`,
        )
    }
  }
  if (problems.length > 0) throw new Error(problems.join('\n'))
  return targets
}

/** The commit a published crate was built from and its changelog, from the uploaded file. */
async function publishedSource(
  { name, version }: CargoPackage,
  scratch: string,
): Promise<{ commit: string; changelog: string }> {
  const res = await fetch(`https://static.crates.io/crates/${name}/${name}-${version}.crate`, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(60_000),
  })
  if (!res.ok)
    throw new Error(`crates.io answered ${res.status} for the file of ${name} ${version}`)
  const file = `${name}-${version}.crate`
  writeFileSync(join(scratch, file), Buffer.from(await res.arrayBuffer()))
  const read = (path: string) =>
    capture('tar', ['-xzOf', file, `${name}-${version}/${path}`], scratch)
  const info = JSON.parse(read('.cargo_vcs_info.json')) as { git: { sha1: string } }
  return { commit: info.git.sha1, changelog: read('CHANGELOG.md') }
}

/** Where a crate is still held back from CI releases, as file names. */
export function holds(name: string, manifest: string, releasePlz: string | null): string[] {
  const held: string[] = []
  if (parseToml(manifest)['package']?.publish === false) held.push('its Cargo.toml')
  const entries = releasePlz === null ? [] : (parseToml(releasePlz)['package'] ?? [])
  if (
    (entries as { name?: string; publish?: boolean; release?: boolean }[]).some(
      (p) => p.name === name && (p.publish === false || p.release === false),
    )
  )
    held.push('release-plz.toml')
  return held
}

/** When crates.io takes the next new crate, from cargo's output, or null when the failure was not its rate limit. */
export function retryTime(stderr: string, now: Date = new Date()): Date | null {
  if (!/\b429\b|published too many/.test(stderr)) return null
  const at = Date.parse(/try again after (.+? GMT)/.exec(stderr)?.[1] ?? '')
  // A few seconds more, in case the clocks differ.
  return new Date((Number.isNaN(at) ? now.getTime() + 10 * 60_000 : at) + 5_000)
}

/** Resolves true at `time`, or false on Ctrl-C. */
function waitUntil(time: Date): Promise<boolean> {
  return new Promise((done) => {
    const finish = (reached: boolean) => {
      clearInterval(timer)
      process.off('SIGINT', stop)
      done(reached)
    }
    const stop = () => finish(false)
    // Reads the clock, since a timer does not run while the machine sleeps.
    const timer = setInterval(() => {
      if (Date.now() >= time.getTime()) finish(true)
    }, 1_000)
    process.on('SIGINT', stop)
  })
}

export async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY)
    throw new Error('not a terminal, so it cannot ask before publishing; pass --yes')
  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  try {
    return /^y(es)?$/i.test((await prompt.question(`${question} [y/N] `)).trim())
  } finally {
    prompt.close()
  }
}

/** Makes the first release of each crate in `crates` (a name, or its folder) and returns the exit code. */
export async function firstRelease(
  crates: string[],
  options: FirstReleaseOptions = {},
): Promise<number> {
  const root = resolve(options.root ?? process.cwd())
  const dryRun = options.dryRun ?? false
  const workflow = options.workflow ?? CRATE_WORKFLOW
  const environment = options.environment ?? CRATE_ENVIRONMENT

  const token = cratesIoToken()
  const git = new Git(root)
  const ref = `refs/remotes/origin/${BRANCH}`
  git.fetch('origin', `+refs/heads/${BRANCH}:${ref}`)
  const commit = git.resolveRef(ref)
  if (commit === null) throw new Error(`origin has no ${BRANCH} branch`)

  const scratch = mkdtempSync(join(tmpdir(), 'crate-first-release-'))
  const tree = join(scratch, 'tree')
  // Ctrl-C would otherwise exit before the worktree is removed. It still
  // stops the running cargo, which ends the command.
  const ignoreInterrupt = () => {}
  process.on('SIGINT', ignoreInterrupt)
  try {
    git.worktreeAdd(tree, { startPoint: commit, detach: true })
    const settings = loadConfig(tree)
    // cargo runs here, so rustup reads the workspace's rust-toolchain.toml.
    const workspace = join(tree, settings.rustWorkspace)
    const metadata = JSON.parse(
      capture('cargo', ['metadata', '--format-version', '1', '--no-deps'], workspace),
    ) as CargoMetadata
    const targets = await readTargets(
      crates.map((c) => basename(c)),
      metadata,
      settings.unreleasedCrates,
    )

    // Checked before the publish: a crate published without these is left half set up.
    const logins = [
      await cratesIoLogin(token),
      ...[...new Set(targets.map((t) => t.repository))].map((r) => githubLogin(r, root)),
    ]
    if (!dryRun && logins.some((l) => !l.ok))
      throw new Error(`Nothing was published.\n${logins.map(loginLine).join('\n')}`)
    console.log(logins.map(loginLine).join('\n'))

    const releasePlzFile = join(workspace, 'release-plz.toml')
    const releasePlz = existsSync(releasePlzFile) ? readFileSync(releasePlzFile, 'utf8') : null
    const stillHeld = new Map<string, string[]>()
    for (const { pkg } of targets) {
      const manifest = readFileSync(pkg.manifest_path, 'utf8')
      stillHeld.set(pkg.name, holds(pkg.name, manifest, releasePlz))
      writeFileSync(pkg.manifest_path, withoutHold(manifest))
    }

    let pending = targets.filter((t) => !t.published)
    console.log(`origin/${BRANCH} is at ${commit}.`)
    for (const { pkg, published } of targets)
      console.log(`  ${pkg.name} ${pkg.version}${published ? ': already on crates.io' : ''}`)

    if (pending.length > 0) {
      const names = new Set(pending.map((t) => t.pkg.name))
      const problems = checkWorkspace(tree, settings)
        .filter((r) => names.has(basename(r.member)))
        .flatMap((r) => r.problems.map((p) => `${r.member}: ${p}`))
      if (problems.length > 0) throw new Error(problems.join('\n'))

      const list = pending.map((t) => `${t.pkg.name} ${t.pkg.version}`).join(', ')
      if (pending.length > NEW_CRATE_BURST)
        console.log(
          `crates.io takes ${NEW_CRATE_BURST} new crates at once, then one every ten minutes. ` +
            `Publishing ${pending.length} waits in between, so leave it running.`,
        )
      if (dryRun) console.log('Dry run: nothing is uploaded or changed.')
      else if (
        !options.yes &&
        !(await confirm(`Publish ${list} to crates.io? A published version cannot be removed.`))
      ) {
        console.log('Nothing published.')
        return 1
      }
    }

    /** Adds the trusted publisher, then the tag and release. The tag comes last, so it marks a finished crate. */
    const finish = async ({ pkg, repository, published }: Target): Promise<boolean> => {
      const { name, version } = pkg
      const tag = `${name}/v${version}`
      const [owner, repo] = repository.split('/') as [string, string]
      const publisher = `repository ${repository}, workflow ${workflow}, environment ${environment}`
      console.log(`\n${name}`)
      if (dryRun || token === null) {
        console.log(`  would add the trusted publisher: ${publisher}`)
        console.log(`  would create the tag and GitHub release ${tag}`)
        return true
      }
      try {
        const added = await addTrustedPublisher(
          {
            crate: name,
            repository_owner: owner,
            repository_name: repo,
            workflow_filename: workflow,
            environment,
          },
          token,
        )
        console.log(
          added
            ? `  added the trusted publisher: ${publisher}`
            : '  already has the trusted publisher',
        )
      } catch (e) {
        console.error(`  the trusted publisher was not added: ${(e as Error).message}
    Run this again to finish ${name}. It needs ${publisher}.`)
        return false
      }
      try {
        const view = spawnRunner('gh').run(['release', 'view', tag, '--repo', repository], {
          cwd: root,
        })
        if (view.exitCode === 0) {
          console.log(`  already has the GitHub release ${tag}`)
          return true
        }
        const source = published
          ? await publishedSource(pkg, scratch)
          : {
              commit,
              changelog: readFileSync(join(dirname(pkg.manifest_path), 'CHANGELOG.md'), 'utf8'),
            }
        capture(
          'gh',
          [
            'release',
            'create',
            tag,
            '--repo',
            repository,
            '--target',
            source.commit,
            '--title',
            `${name} v${version}`,
            '--notes',
            releaseNotes(source.changelog, version),
          ],
          root,
        )
        console.log(`  created the tag and GitHub release ${tag}`)
        return true
      } catch (e) {
        console.error(`  the GitHub release ${tag} was not created: ${(e as Error).message}
    Run this again.`)
        return false
      }
    }

    let failed = false
    for (const target of targets) if (target.published && !(await finish(target))) failed = true

    // Builds in the checkout's target folder, so dependencies are reused.
    const targetDir =
      process.env['CARGO_TARGET_DIR'] ?? join(root, settings.rustWorkspace, 'target')
    for (let round = 0; pending.length > 0; round++) {
      const argv = [
        'publish',
        // Else cargo uses its configured default registry, and fails when `publish` lists two.
        '--registry',
        'crates-io',
        '--locked',
        // The worktree differs from the commit only by the removed holds.
        '--allow-dirty',
        // cargo builds every crate before the first upload, so round one checked them all.
        ...(round > 0 ? ['--no-verify'] : []),
        ...pending.flatMap((t) => ['--package', t.pkg.name]),
        ...(dryRun ? ['--dry-run'] : []),
      ]
      console.log(`\ncargo ${argv.join(' ')}`)
      const run = await tee('cargo', argv, workspace, { CARGO_TARGET_DIR: targetDir })
      const live = new Set([...run.stderr.matchAll(/^\s*Uploaded (\S+) v/gm)].map((m) => m[1]))
      const done = run.exitCode === 0 ? pending : pending.filter((t) => live.has(t.pkg.name))
      pending = pending.filter((t) => !done.includes(t))
      for (const target of done) if (!(await finish(target))) failed = true
      if (pending.length === 0) break

      const until = dryRun ? null : retryTime(run.stderr)
      if (until === null) {
        console.error(
          dryRun
            ? 'cargo publish failed.'
            : 'cargo publish failed. Fix the cause and run this again: a crate that was published is not published twice.',
        )
        return 1
      }
      const left = pending.map((t) => t.pkg.name).join(', ')
      console.log(`
crates.io takes no more new crates until ${until.toLocaleTimeString()}. Left: ${left}.
Waiting, then going on. Ctrl-C stops; run the same command again to go on later.`)
      if (!(await (options.wait ?? waitUntil)(until))) {
        console.log(`Stopped. Not published: ${left}.`)
        return 1
      }
    }

    const held = [...stillHeld].filter(([, files]) => files.length > 0)
    if (held.length > 0 && !dryRun) {
      console.log('\nCI still skips these crates. Remove each hold in a pull request:')
      for (const [name, files] of held) console.log(`  ${name}: in ${files.join(' and ')}`)
    }
    return failed ? 1 : 0
  } finally {
    git.try.worktreeRemove(tree, { force: true })
    rmSync(scratch, { recursive: true, force: true })
    process.off('SIGINT', ignoreInterrupt)
  }
}
