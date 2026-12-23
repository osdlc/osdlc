import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { resolveGitDirs } from '@osdlc/typed-git'
import ignore, { type Ignore } from 'ignore'

import { compileGitPattern, type Matcher } from '../glob.ts'
import { isWithin } from '../paths.ts'
import { stripBom } from '../scan/kinds.ts'

/** Never counted, as a directory or a file: version-control metadata and installed packages. */
export const SKIPPED_DIRECTORIES: readonly string[] = ['.git', '.hg', '.svn', '.jj', 'node_modules']

interface Scope {
  /** The directory the rules apply under, relative to the root; `''` is the root. */
  base: string
  rules: Ignore
  /** The rules' text, and whether letter case is ignored. */
  text: string
  ignorecase: boolean
  /**
   * The rules one by one, set inside a directory they leave out and a deeper
   * `.gitignore` lets back in: `rules` leaves out all it holds, where git
   * tries each pattern on each entry.
   */
  each: readonly Rule[] | null
}

/** One line of a `.gitignore`. */
interface Rule {
  matches: Matcher
  negated: boolean
  directoryOnly: boolean
}

function readText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/**
 * The git directory whose `info/exclude` and `info/attributes` apply at
 * `root`: `.git` itself, or for a worktree, whose `.git` is a file naming its
 * own git directory, the common directory that one points to. Read with
 * typed-git's `resolveGitDirs`, which runs no git; null when there is no `.git`,
 * or it cannot be read.
 */
export function gitDirOf(root: string): string | null {
  try {
    return resolveGitDirs(root, { invalid: 'null' })?.commonDir ?? null
  } catch {
    return null
  }
}

/**
 * Whether the repository's own config sets `core.ignoreCase`, as `git init`
 * does on a case-insensitive disk: patterns then match in any case.
 */
function ignoresCase(gitDir: string | null): boolean {
  const config = gitDir === null ? null : readText(join(gitDir, 'config'))
  let core = false
  let out = false
  for (const line of config?.split('\n') ?? []) {
    const section = /^\s*\[([^\]]*)\]/.exec(line)
    if (section !== null) core = section[1]!.trim().toLowerCase() === 'core'
    const value = /^\s*(?:\[[^\]]*\])?\s*ignorecase\s*(?:=\s*"?(\w*)"?\s*(?:[;#].*)?)?$/i.exec(line)
    if (core && value !== null) out = /^(?:true|yes|on|[1-9]\d*)$/i.test(value[1] ?? 'true')
  }
  return out
}

/** `.gitignore` in `dir`, and at the root also `info/exclude` in the git directory, which git reads first. */
function scopesAt(root: string, dir: string, gitDir: string | null, ignorecase: boolean): Scope[] {
  const texts = [
    dir !== '' || gitDir === null ? null : readText(join(gitDir, 'info', 'exclude')),
    readText(join(root, dir, '.gitignore')),
  ]
    .filter((t) => t !== null)
    .map(stripBom)
  if (texts.length === 0) return []
  // `add` splits a string on newlines, so each file's text is added whole.
  const rules = ignore({ ignorecase })
  for (const text of texts) rules.add(text)
  return [{ base: dir, rules, text: texts.join('\n'), ignorecase, each: null }]
}

/** The lines of a scope's text as {@link Rule}s. */
function rulesOf({ text, ignorecase }: Scope): Rule[] {
  const rules: Rule[] = []
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('#')) continue
    const negated = line.startsWith('!')
    // Trailing spaces go, but not one a backslash escapes.
    const pattern = line.slice(negated ? 1 : 0).replace(/(?<![\\ ]) +$|(?<=\\ ) +$/, '')
    const directoryOnly = pattern.endsWith('/')
    const glob = directoryOnly ? pattern.slice(0, -1) : pattern
    if (glob.trim() === '') continue
    const matches = compileGitPattern(ignorecase ? glob.toLowerCase() : glob)
    rules.push({ matches, negated, directoryOnly })
  }
  return rules
}

/** What `scope` says of `path`: left out, let back in, or null for nothing. */
function verdict(scope: Scope, path: string, isDir: boolean): 'out' | 'in' | null {
  const rel = scope.base === '' ? path : path.slice(scope.base.length + 1)
  if (scope.each === null) {
    const test = scope.rules.test(isDir ? `${rel}/` : rel)
    return test.ignored ? 'out' : test.unignored ? 'in' : null
  }
  const name = scope.ignorecase ? rel.toLowerCase() : rel
  for (let i = scope.each.length - 1; i >= 0; i -= 1) {
    const rule = scope.each[i]!
    if ((isDir || !rule.directoryOnly) && rule.matches(name)) return rule.negated ? 'in' : 'out'
  }
  return null
}

/** Git's rule: the last pattern that matches decides, deeper files after shallower ones. */
function ignored(scopes: readonly Scope[], path: string, isDir: boolean): boolean {
  let last: 'out' | 'in' | null = null
  for (const s of scopes) last = verdict(s, path, isDir) ?? last
  return last === 'out'
}

/** `scopes` as they apply inside the directory `path`, which is not left out. */
function inside(scopes: readonly Scope[], path: string): readonly Scope[] {
  return scopes.map((s) =>
    s.each === null && verdict(s, path, true) === 'out' ? { ...s, each: rulesOf(s) } : s,
  )
}

/** Whether `dir` holds, or lies inside, one of `paths`; true for every directory when `paths` is empty. */
function wanted(dir: string, paths: readonly string[]): boolean {
  if (paths.length === 0) return true
  return paths.some((p) => isWithin(p, dir) || isWithin(dir, p))
}

function within(file: string, paths: readonly string[]): boolean {
  return paths.length === 0 || paths.some((p) => isWithin(file, p))
}

/**
 * The regular files under `root`, as `/`-separated paths relative to it, in
 * order: those under `paths` when any are given, without those a
 * `.gitignore` on the way down (or `.git/info/exclude`) leaves out, and
 * never inside {@link SKIPPED_DIRECTORIES}. Symlinks are not followed and not
 * listed, matching `listTree`, which counts a commit's regular files only. With
 * `inRepository`, a directory holding its own `.git` (a submodule or a nested
 * repository) is left out as well, since git lists none of its files.
 */
export function listFiles(
  root: string,
  paths: readonly string[] = [],
  inRepository = false,
): string[] {
  const out: string[] = []
  const gitDir = gitDirOf(root)
  const ignorecase = ignoresCase(gitDir)
  const walk = (dir: string, scopes: readonly Scope[]) => {
    const inScope = [...scopes, ...scopesAt(root, dir, gitDir, ignorecase)]
    const entries = readdirSync(join(root, dir), { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )
    for (const entry of entries) {
      const path = dir === '' ? entry.name : `${dir}/${entry.name}`
      if (SKIPPED_DIRECTORIES.includes(entry.name)) continue
      if (entry.isDirectory()) {
        if (!wanted(path, paths)) continue
        if (inRepository && existsSync(join(root, path, '.git'))) continue
        if (!ignored(inScope, path, true)) walk(path, inside(inScope, path))
      } else if (entry.isFile() && within(path, paths) && !ignored(inScope, path, false)) {
        out.push(path)
      }
    }
  }
  if (statSync(root).isDirectory()) walk('', [])
  return out
}
