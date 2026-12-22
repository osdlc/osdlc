// Fails when the compiled data differs from what the published version package.json names ships,
// and no changeset releases this package. The data is built, not committed, so a change to the
// corpus reaches consumers only if a release is cut; a changeset is what cuts it.
//
//   node scripts/check-release.ts
//
// "Differs" ignores where the data came from: the commit, and the start of every basis link. Two
// files that agree there hold the same harnesses, subjects and values, from statements at the
// same paths. It passes when package.json's version is not on npm yet, because its release is
// already on its way. A checkout behind npm is compared with its own version, not the newest.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const PACKAGE = resolve(import.meta.dirname, '..')
const CHANGESETS = resolve(PACKAGE, '../../../.changeset')
const DATA_FILE = 'harness-knowledge.json'
const SCHEMA_FILE = 'harness-knowledge.schema.json'

interface Compiled {
  corpus: { repo: string; commit: string; path: string }
  values: { basis: string }[]
}

/**
 * The compiled file as text with where it came from taken out: the `corpus` block, and the
 * repository, commit and corpus folder at the start of each `basis`.
 */
export function withoutSource(text: string): string {
  const k = JSON.parse(text) as Compiled
  const prefix = `https://github.com/${k.corpus.repo}/blob/${k.corpus.commit}/${k.corpus.path}/`
  const values = k.values.map((v) => {
    if (!v.basis.startsWith(prefix)) throw new Error(`basis is outside the corpus: ${v.basis}`)
    return { ...v, basis: v.basis.slice(prefix.length) }
  })
  return JSON.stringify({ ...k, corpus: null, values }, null, 2)
}

/** Whether a changeset file's front matter names `name` with a bump other than `none`. */
export function releasesPackage(changeset: string, name: string): boolean {
  const front = /^\s*---([\s\S]*?)\n\s*---/.exec(changeset)?.[1] ?? ''
  return front.split('\n').some((l) => {
    const line = l.replace(/["']/g, '').trim()
    return line.startsWith(name) && /^\s*:\s*(?!none\b)\w/.test(line.slice(name.length))
  })
}

const run = (cmd: string, args: string[], cwd?: string): string =>
  execFileSync(cmd, args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

function main(): void {
  const pkg = JSON.parse(readFileSync(join(PACKAGE, 'package.json'), 'utf-8')) as {
    name: string
    version: string
  }
  const spec = `${pkg.name}@${pkg.version}`
  let published: string[]
  try {
    published = JSON.parse(run('npm', ['view', pkg.name, 'versions', '--json'])) as string[]
  } catch (e) {
    // Only a 404 means unpublished; a registry or network failure must not pass the check. With
    // --json the error is on stdout as JSON, whatever npm's log level.
    if (!/"code":\s*"E404"/.test(String((e as { stdout?: unknown }).stdout))) throw e
    published = []
  }
  if (!published.includes(pkg.version)) {
    process.stdout.write(`ok: ${spec} is not on npm yet, so a release is pending\n`)
    return
  }
  const work = mkdtempSync(join(tmpdir(), 'hk-release-'))
  try {
    const tarball = run('npm', ['pack', spec, '--silent'], work)
    run('tar', ['-xf', tarball], work)
    const read = (dir: string, file: string): string => readFileSync(join(dir, file), 'utf-8')
    const shipped = join(work, 'package/data')
    const here = join(PACKAGE, 'data')
    if (
      withoutSource(read(shipped, DATA_FILE)) === withoutSource(read(here, DATA_FILE)) &&
      read(shipped, SCHEMA_FILE) === read(here, SCHEMA_FILE)
    ) {
      process.stdout.write(`ok: the data is what ${spec} ships\n`)
      return
    }
    const named = readdirSync(CHANGESETS)
      .filter((f) => f.endsWith('.md') && f !== 'README.md')
      .some((f) => releasesPackage(readFileSync(join(CHANGESETS, f), 'utf-8'), pkg.name))
    if (!named)
      throw new Error(
        `the compiled data differs from ${spec} and no changeset releases ` +
          `${pkg.name}. Add one to .changeset/ so the corpus change is released.`,
      )
    process.stdout.write('ok: the data changed, and a changeset releases the package\n')
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  try {
    main()
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`)
    process.exitCode = 1
  }
}
