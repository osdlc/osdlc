// Runs `changeset version`, then rewrites each CHANGELOG entry it wrote in
// Keep a Changelog form (https://keepachangelog.com/en/1.1.0/).
//
//   node scripts/changeset-version.ts
//
// Changesets writes an entry as `## 1.2.0` with `### Minor Changes` and
// `### Patch Changes` groups. Its changelog formatter only writes the lines,
// so this script rewrites the entry after it: the heading becomes
// `## [1.2.0] - <today, UTC>`, the items go under Added, Changed, Deprecated,
// Removed, Fixed and Security, and the entry goes under an
// `## [Unreleased]` heading. A summary picks its group with a prefix such as
// `Fixed: `; one without a prefix goes under Changed. The "Updated
// dependencies" lines become one item. packages/README.md has the convention.
//
// Only the packages whose version `changeset version` changed are touched,
// and in each only the new entry, so older entries stay as they are. The new
// entry is found by comparing each CHANGELOG.md before and after the run, so
// it does not matter where changesets put it.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** The Keep a Changelog groups, in the order an entry lists them. */
export const GROUPS = ['Added', 'Changed', 'Deprecated', 'Removed', 'Fixed', 'Security'] as const
export type Group = (typeof GROUPS)[number]

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** A `## ` heading line, outside fenced code, at each index of `lines`. */
function headingLines(lines: string[]): boolean[] {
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

/**
 * The entry `changeset version` added to a CHANGELOG: `after` is `before`
 * with one block inserted, and the block starts at the `## <version>` line.
 * `before` is null when the file did not exist. Throws when `after` is not
 * `before` plus one such block.
 */
export function addedEntry(before: string | null, after: string, version: string): string {
  const heading = new RegExp(`^## ${escape(version)}[ \\t]*$`, 'm').exec(after)
  if (heading === null) throw new Error(`no "## ${version}" heading`)
  const start = heading.index
  if (before === null) return after.slice(start).trim()
  const size = after.length - before.length
  // Changesets adds a newline or two around the block, so the block may
  // start just before the heading.
  for (let at = start; at >= Math.max(0, start - 3); at--) {
    if (after.slice(0, at) + after.slice(at + size) === before)
      return after.slice(at, at + size).trim()
  }
  throw new Error(`the "## ${version}" entry is not the only change to the file`)
}

/** Each `- ` item under a changesets entry, with its indented lines. */
function items(lines: string[]): string[][] {
  const out: string[][] = []
  for (const line of lines) {
    if (line.startsWith('### ')) continue
    if (line.startsWith('- ')) out.push([line])
    else if (out.length > 0) out[out.length - 1]!.push(line)
    else if (line.trim() !== '') out.push([line])
  }
  return out.map((item) => {
    const lines = item.map((line) => line.trimEnd())
    while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
    return lines
  })
}

/**
 * A changesets entry (`## 1.2.0` and its `### ... Changes` groups) in Keep a
 * Changelog form, dated `date` (YYYY-MM-DD).
 */
export function keepAChangelogEntry(entry: string, version: string, date: string): string {
  const [, ...body] = entry.split('\n')
  const grouped = new Map<Group, string[]>()
  const dependencies: string[] = []
  for (const item of items(body)) {
    const first = /^- (?:([0-9a-f]{7,40}): )?(.*)$/.exec(item[0]!)
    if (first === null) {
      grouped.set('Changed', [...(grouped.get('Changed') ?? []), item.join('\n')])
      continue
    }
    const [, commit, text = ''] = first
    if (/^Updated dependencies( \[[0-9a-f]+\])?$/.test(text)) {
      for (const line of item.slice(1))
        if (line.startsWith('  - ') && !dependencies.includes(line)) dependencies.push(line)
      continue
    }
    const prefix =
      /^(\*\*Breaking:\*\*\s+)?(Added|Changed|Deprecated|Removed|Fixed|Security):\s+(.*)$/.exec(
        text,
      )
    const group: Group = (prefix?.[2] as Group | undefined) ?? 'Changed'
    const rest = prefix ? `${prefix[1] ?? ''}${prefix[3]}` : text
    const line = `- ${commit ? `${commit}: ` : ''}${rest}`
    grouped.set(group, [...(grouped.get(group) ?? []), [line, ...item.slice(1)].join('\n')])
  }
  if (dependencies.length > 0) {
    grouped.set('Changed', [
      ...(grouped.get('Changed') ?? []),
      ['- Updated dependencies:', ...dependencies].join('\n'),
    ])
  }
  const sections = GROUPS.filter((g) => grouped.has(g)).map(
    (g) => `### ${g}\n\n${grouped.get(g)!.join('\n')}`,
  )
  return [`## [${version}] - ${date}`, ...sections].join('\n\n')
}

/**
 * `changelog` with `entry` added as its newest version: under
 * `## [Unreleased]`, which is added above the newest version when missing.
 * `changelog` is null for a package with no CHANGELOG.md; `name` titles a new one.
 */
export function insertEntry(changelog: string | null, entry: string, name: string): string {
  const text = changelog ?? `# ${name}\n`
  const lines = text.replace(/\n+$/, '').split('\n')
  const headings = headingLines(lines)
  const unreleased = lines.findIndex(
    (line, i) => headings[i] && /^## \[?unreleased\]?\s*$/i.test(line),
  )
  let at: number
  let insert: string[]
  if (unreleased >= 0) {
    const next = headings.findIndex((h, i) => h && i > unreleased)
    at = next >= 0 ? next : lines.length
    insert = [entry, '']
  } else {
    const first = headings.indexOf(true)
    at = first >= 0 ? first : lines.length
    insert = ['## [Unreleased]', '', entry, '']
  }
  const before = lines.slice(0, at)
  while (before.length > 0 && before[before.length - 1] === '') before.pop()
  const after = lines.slice(at)
  return [...before, '', ...insert, ...after].join('\n').replace(/\n+$/, '') + '\n'
}

/** The CHANGELOG.md `after` should be: `before` with the new entry for `version` rewritten. */
export function rewriteChangelog(
  before: string | null,
  after: string,
  version: string,
  date: string,
  name: string,
): string {
  const entry = keepAChangelogEntry(addedEntry(before, after, version), version, date)
  return insertEntry(before, entry, name)
}

type Pkg = { name: string; dir: string; version: string | undefined; changelog: string | null }

function workspace(root: string): Pkg[] {
  const listed = JSON.parse(
    execFileSync('pnpm', ['-r', 'ls', '--depth', '-1', '--json'], { cwd: root, encoding: 'utf8' }),
  ) as { name?: string; path: string }[]
  return listed
    .filter((p) => p.path !== root && p.name !== undefined)
    .map((p) => {
      const file = join(p.path, 'CHANGELOG.md')
      const manifest = JSON.parse(readFileSync(join(p.path, 'package.json'), 'utf8')) as {
        version?: string
      }
      return {
        name: p.name!,
        dir: p.path,
        version: manifest.version,
        changelog: existsSync(file) ? readFileSync(file, 'utf8') : null,
      }
    })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.cwd()
  const before = workspace(root)
  execFileSync('pnpm', ['exec', 'changeset', 'version'], { cwd: root, stdio: 'inherit' })
  const date = new Date().toISOString().slice(0, 10)
  const old = new Map(before.map((p) => [p.dir, p]))
  for (const pkg of workspace(root)) {
    const was = old.get(pkg.dir)
    if (pkg.version === undefined || pkg.version === was?.version) continue
    if (pkg.changelog === null || pkg.changelog === (was?.changelog ?? null)) continue
    try {
      const text = rewriteChangelog(
        was?.changelog ?? null,
        pkg.changelog,
        pkg.version,
        date,
        pkg.name,
      )
      writeFileSync(join(pkg.dir, 'CHANGELOG.md'), text)
    } catch (err) {
      throw new Error(
        `${pkg.name}: cannot rewrite the ${pkg.version} entry of CHANGELOG.md: ${(err as Error).message}`,
      )
    }
  }
}
