// Checks that each public package's CHANGELOG.md gives its version a dated
// heading and holds no notes under `## [Unreleased]`.
//
//   node scripts/changelog-check.ts            # exits 1 and lists the problems
//   node scripts/changelog-check.ts --write    # fixes what it can, dated today (UTC)
//
// `changeset version` writes the entry for every release but a package's
// first: a new package arrives with its version already set, and
// packages-publish.yml publishes it as it is. So the pull request that adds
// the package has to write that entry itself. When its notes were left under
// `## [Unreleased]` instead, the version shipped without a heading, its GitHub
// release had no notes, and the next release's entry went below them.
//
// Private packages are skipped. A bare `## 1.2.0` heading, as changesets wrote
// it before scripts/changeset-version.ts, is accepted for older versions only.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

export type Pkg = {
  name: string
  dir: string
  private: boolean
  version: string | undefined
  changelog: string | null
}

/** Every package of the pnpm workspace at `root`, but the root itself. */
export function workspace(root: string): Pkg[] {
  const listed = JSON.parse(
    execFileSync('pnpm', ['-r', 'ls', '--depth', '-1', '--json'], { cwd: root, encoding: 'utf8' }),
  ) as { name?: string; path: string }[]
  return listed
    .filter((p) => p.path !== root && p.name !== undefined)
    .map((p) => {
      const file = join(p.path, 'CHANGELOG.md')
      const manifest = JSON.parse(readFileSync(join(p.path, 'package.json'), 'utf8')) as {
        version?: string
        private?: boolean
      }
      return {
        name: p.name!,
        dir: p.path,
        private: manifest.private === true,
        version: manifest.version,
        changelog: existsSync(file) ? readFileSync(file, 'utf8') : null,
      }
    })
}

/** A `## ` heading line, outside fenced code, at each index of `lines`. */
export function headingLines(lines: string[]): boolean[] {
  let fence: string | null = null
  return lines.map((line) => {
    const f = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence !== null) {
      if (f !== undefined && f[0] === fence[0] && f.length >= fence.length) fence = null
      return false
    }
    if (f !== undefined) {
      fence = f
      return false
    }
    return line.startsWith('## ')
  })
}

type Heading = {
  line: number
  /** The version it names, or null for `## [Unreleased]` and any other heading. */
  version: string | null
  unreleased: boolean
  dated: boolean
  /** `## [1.2.0]`, not changesets' `## 1.2.0`. */
  bracketed: boolean
  /** Whether anything but blank lines follows, before the next heading. */
  notes: boolean
}

function parse(lines: string[]): Heading[] {
  const at = headingLines(lines).flatMap((h, i) => (h ? [i] : []))
  return at.map((line, n) => {
    const text = lines[line]!
    const version = /^## (\[?)(\d+\.\d+\.\d+[^\]\s]*)/.exec(text)
    return {
      line,
      version: version?.[2] ?? null,
      unreleased: /^## \[?unreleased\]?\s*$/i.test(text),
      dated: / - \d{4}-\d{2}-\d{2}(\s+\[YANKED\])?\s*$/i.test(text),
      bracketed: version?.[1] === '[',
      notes: lines.slice(line + 1, at[n + 1]).some((l) => l.trim() !== ''),
    }
  })
}

/** What is wrong with the headings of the CHANGELOG of a package at `version`. */
export function changelogProblems(changelog: string, version: string): string[] {
  const headings = parse(changelog.split('\n'))
  const current = headings.find((h) => h.version === version)
  const problems: string[] = []
  if (current === undefined) problems.push(`no "## [${version}] - <date>" heading`)
  for (const h of headings) {
    if (h.version !== null && !h.dated && (h.bracketed || h === current))
      problems.push(`the ${h.version} heading has no date`)
    if (h.unreleased && h.notes)
      problems.push(
        current === undefined
          ? `the ${version} notes are under Unreleased`
          : 'there are notes under Unreleased; put them in a changeset, or under the version that shipped them',
      )
  }
  return problems
}

/**
 * `changelog` with a heading dated `date` for `version`: the notes under
 * `## [Unreleased]` move under it when it is missing, and a heading that has
 * no date gets one. Any other problem is left as it is.
 */
export function dateVersion(changelog: string, version: string, date: string): string {
  const lines = changelog.split('\n')
  const headings = parse(lines)
  const heading = `## [${version}] - ${date}`
  const current = headings.find((h) => h.version === version)
  if (current !== undefined) {
    if (!current.dated) lines[current.line] = heading
    return lines.join('\n')
  }
  const unreleased = headings.find((h) => h.unreleased && h.notes)
  if (unreleased !== undefined) lines.splice(unreleased.line + 1, 0, '', heading)
  return lines.join('\n')
}

/** The problems of every public package, each line starting with the file it is in. */
export function workspaceProblems(root: string, packages: Pkg[]): string[] {
  return packages.flatMap((pkg) => {
    if (pkg.private || pkg.version === undefined) return []
    const file = relative(root, join(pkg.dir, 'CHANGELOG.md'))
    if (pkg.changelog === null) return [`${file}: missing`]
    return changelogProblems(pkg.changelog, pkg.version).map((problem) => `${file}: ${problem}`)
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.cwd()
  if (process.argv.includes('--write')) {
    const date = new Date().toISOString().slice(0, 10)
    for (const pkg of workspace(root)) {
      if (pkg.private || pkg.version === undefined || pkg.changelog === null) continue
      const text = dateVersion(pkg.changelog, pkg.version, date)
      if (text !== pkg.changelog) writeFileSync(join(pkg.dir, 'CHANGELOG.md'), text)
    }
  }
  const problems = workspaceProblems(root, workspace(root))
  if (problems.length > 0) {
    console.error(`changelog-check: ${problems.length} problem(s)`)
    for (const problem of problems) console.error(`  - ${problem}`)
    console.error(
      'For a first release, `pnpm run check:changelogs --write` moves the notes under a dated heading.',
    )
    process.exit(1)
  }
  console.log('changelog-check: ok')
}
