/**
 * `packageHistory` over fixture repositories whose histories have every
 * shape the walk and the release-unit grouping must handle: a package moved
 * between directories, a branch that straddles that move, a boilerplate file
 * git pairs with an unrelated package's file, a feature branch merged into an
 * integration branch and then into main, a squash merge, a merge commit, a
 * commit on main with no PR, a partial move, single files moved in, a package
 * at the repository root, and a Cargo crate.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Git } from '@osdlc/typed-git'
import { makeGitFixture, type GitFixture } from '@osdlc/typed-git/testing'

import { PackageHistoryError } from '../src/error.ts'
import {
  defaultBranchRef,
  type PackageHistory,
  packageHistory,
  type PackageHistoryOptions,
  prFromSubject,
} from '../src/history.ts'

const LICENSE = 'MIT License\n\nPermission is hereby granted, free of charge.\n'
const PKG = 'packages/ts/widget'
const BODY = (name: string): string =>
  `export function ${name}(): number {\n  const x = 1\n  const y = 2\n  return x + y\n}\n`

function merge(fx: GitFixture, branch: string, message: string): string {
  fx.git.rawChecked(['merge', '--no-ff', '--quiet', '-m', message, branch])
  return fx.git.revParse('HEAD')!
}

const history = (fx: GitFixture, opts: PackageHistoryOptions): PackageHistory =>
  packageHistory(fx.git, opts)

// ── the main fixture ────────────────────────────────────────────────────────

let fx: GitFixture
const sha: Record<string, string> = {}
let out: PackageHistory

beforeAll(() => {
  fx = makeGitFixture()
  sha['seed'] = fx.commit('chore: seed the repository', {
    'packages/other/LICENSE': LICENSE,
    'packages/other/index.ts': 'export const other = 1\n',
    'packages/third/LICENSE': LICENSE,
    'packages/third/index.ts': 'export const third = 1\n',
    'packages/gone/LICENSE': 'draft licence\n',
    'packages/gone/index.ts': 'export const gone = 1\n',
    'old/widget/package.json': '{ "name": "widget", "exports": { ".": "./index.ts" } }\n',
    'old/widget/index.ts':
      "export * from './util.ts'\nexport function a(): number {\n  return 1\n}\n",
    'old/widget/util.ts': 'export function u(): number {\n  return 2\n}\n',
    'old/widget/internal.test.ts': 'test\n',
  })
  // Unrelated history on a file whose content will match the widget's LICENSE.
  sha['gone'] = fx.commit('feat(gone): unrelated work (#100)', {
    'packages/gone/LICENSE': LICENSE,
  })

  // feat-a → integration → main: one unit, named by the main merge.
  fx.git.rawChecked(['checkout', '--quiet', '-b', 'integration'])
  fx.git.rawChecked(['checkout', '--quiet', '-b', 'feat-a'])
  sha['featA'] = fx.commit('feat(widget): add b', {
    'old/widget/index.ts':
      "export * from './util.ts'\nexport function a(): number {\n  return 1\n}\nexport function b(): number {\n  return 3\n}\n",
  })
  fx.git.rawChecked(['checkout', '--quiet', 'integration'])
  sha['intoIntegration'] = merge(fx, 'feat-a', 'Merge pull request #120 from x/feat-a')
  fx.git.rawChecked(['checkout', '--quiet', 'main'])
  sha['intoMain'] = merge(fx, 'integration', 'Merge pull request #121 from x/integration')

  // A branch that forks before the move and merges after it.
  fx.git.rawChecked(['checkout', '--quiet', '-b', 'straddle'])
  sha['straddle'] = fx.commit('feat(widget): add c', {
    'old/widget/package.json':
      '{ "name": "widget", "version": "0.2.0", "exports": { ".": "./index.ts" } }\n',
  })
  fx.git.rawChecked(['checkout', '--quiet', 'main'])

  // Squash-style move on main: the package moves, gains a LICENSE, and the
  // identical packages/gone/LICENSE is deleted in the same commit, so git
  // pairs the two as a rename.
  mkdirSync(join(fx.dir, 'packages/ts'), { recursive: true })
  fx.git.rawChecked(['mv', 'old/widget', PKG])
  rmSync(join(fx.dir, 'packages/gone/LICENSE'))
  sha['move'] = fx.commit('refactor: move widget under packages/ts (#123)', {
    [`${PKG}/LICENSE`]: LICENSE,
  })
  sha['straddleMerge'] = merge(fx, 'straddle', 'Merge pull request #126 from x/straddle')

  // A merge commit carrying a body-only fix.
  fx.git.rawChecked(['checkout', '--quiet', '-b', 'fix'])
  sha['fix'] = fx.commit('fix(widget): u returns 4', {
    [`${PKG}/util.ts`]: 'export function u(): number {\n  return 4\n}\n',
  })
  fx.git.rawChecked(['checkout', '--quiet', 'main'])
  sha['fixMerge'] = merge(fx, 'fix', 'Merge pull request #124 from x/fix')

  // A commit on main with no PR.
  sha['docs'] = fx.commit('docs(widget): add a readme', { [`${PKG}/README.md`]: '# widget\n' })

  // A licence update across every package: boilerplate only.
  sha['licence'] = fx.commit('chore: licence wording (#125)', {
    'packages/other/LICENSE': `${LICENSE}Copyright.\n`,
    'packages/third/LICENSE': `${LICENSE}Copyright.\n`,
    [`${PKG}/LICENSE`]: `${LICENSE}Copyright.\n`,
  })

  out = history(fx, { packageDir: PKG })
})

afterAll(() => fx.cleanup())

const unitOf = (commit: string, from: PackageHistory = out) =>
  from.units.find((u) => u.commits.some((c) => c.sha === commit))

describe('package history: moves, units and PRs', () => {
  test('follows the package to its old directory', () => {
    expect(out.homes).toEqual([
      { kind: 'dir', paths: [PKG], movedAt: null },
      { kind: 'dir', paths: ['old/widget'], movedAt: sha['move']! },
    ])
    expect(out.truncated).toBe(false)
    expect(unitOf(sha['seed']!)?.files).toEqual([
      'index.ts',
      'internal.test.ts',
      'package.json',
      'util.ts',
    ])
  })

  test('a branch that forked before the move and merged after it is kept', () => {
    const unit = unitOf(sha['straddle']!)!
    expect(unit.merge).toBe(sha['straddleMerge']!)
    expect(unit.pr).toBe(126)
    expect(unit.files).toEqual(['package.json'])
  })

  test('a shared boilerplate file does not drag in unrelated history', () => {
    // The trap is real: git pairs the unrelated LICENSE with the widget's.
    const moved = fx.git.rawChecked(['diff-tree', '-r', '-M', '--name-status', sha['move']!]).stdout
    expect(moved).toContain(`packages/gone/LICENSE\t${PKG}/LICENSE`)
    expect(out.homes.some((h) => h.paths.some((p) => p.startsWith('packages/gone')))).toBe(false)
    expect(unitOf(sha['gone']!)).toBeUndefined()
    expect(out.ignoreRule.boilerplateFiles).toEqual(['LICENSE'])
    expect(out.ignoreRule.sharedMin).toBe(2)
  })

  test('a branch merged into an integration branch, then main, is one unit', () => {
    const unit = unitOf(sha['featA']!)!
    expect(unit.merge).toBe(sha['intoMain']!)
    expect(unit.onDefault).toBe(true)
    expect(unit.pr).toBe(121)
    expect(unit.prSource).toBe('subject')
    expect(unit.commits.map((c) => c.sha)).toEqual([sha['featA']!])
    expect(unit.touchesPublicApi).toBe(true)
    expect(unit.publicDeclChanges).toEqual([
      {
        commit: sha['featA']!,
        file: 'index.ts',
        change: '+',
        line: 'export function b(): number {',
      },
    ])
  })

  test('a squash merge is its own unit, named by (#N)', () => {
    const unit = unitOf(sha['move']!)!
    expect(unit.merge).toBe(sha['move']!)
    expect(unit.pr).toBe(123)
  })

  test('a merge commit is named by "Merge pull request #N"', () => {
    const unit = unitOf(sha['fix']!)!
    expect(unit.merge).toBe(sha['fixMerge']!)
    expect(unit.pr).toBe(124)
    expect(unit.files).toEqual(['util.ts'])
    expect(unit.touchesPublicApi).toBe(true)
    expect(unit.publicDeclChanges).toEqual([])
  })

  test('a commit with no PR in its subject has none when there is nobody to ask', () => {
    const unit = unitOf(sha['docs']!)!
    expect(unit.merge).toBe(sha['docs']!)
    expect(unit.pr).toBeNull()
    expect(unit.prSource).toBeNull()
    expect(unit.touchesPublicApi).toBe(false)
  })

  test('a boilerplate-only unit says so', () => {
    expect(unitOf(sha['licence']!)?.boilerplateOnly).toBe(true)
    expect(unitOf(sha['fix']!)?.boilerplateOnly).toBe(false)
  })

  test('units run oldest first along the first-parent line', () => {
    expect(out.units.map((u) => u.merge)).toEqual([
      sha['seed']!,
      sha['intoMain']!,
      sha['move']!,
      sha['straddleMerge']!,
      sha['fixMerge']!,
      sha['docs']!,
      sha['licence']!,
    ])
  })

  test('the fields of a history', () => {
    expect(Object.keys(out).sort()).toEqual(
      [
        'defaultBranch',
        'ecosystem',
        'homes',
        'ignoreRule',
        'package',
        'publicFiles',
        'ref',
        'refSha',
        'shallow',
        'truncated',
        'units',
      ].sort(),
    )
    expect(out.ecosystem).toBe('npm')
    expect(out.publicFiles).toEqual(['index.ts', 'util.ts'])
    expect(Object.keys(out.units[0]!).sort()).toEqual(
      [
        'boilerplateOnly',
        'commits',
        'date',
        'files',
        'merge',
        'onDefault',
        'pr',
        'prSource',
        'publicDeclChanges',
        'subject',
        'touchesPublicApi',
      ].sort(),
    )
  })

  test('the code host names a PR the subject does not', () => {
    const viaHost = history(fx, {
      packageDir: PKG,
      hostPr: (s) => (s === sha['docs'] ? 999 : null),
    })
    const unit = viaHost.units.find((u) => u.merge === sha['docs'])!
    expect(unit.pr).toBe(999)
    expect(unit.prSource).toBe('host')
  })

  test('user git settings that reshape output do not change the result', () => {
    const hostile = {
      'diff.noprefix': 'true',
      'diff.mnemonicPrefix': 'true',
      'diff.srcPrefix': 'x/',
      'diff.dstPrefix': 'y/',
      'color.ui': 'always',
      'color.diff': 'always',
      'core.quotePath': 'true',
    }
    for (const [k, v] of Object.entries(hostile)) fx.git.configSet(k, v)
    try {
      const again = history(fx, { packageDir: PKG })
      expect(again).toEqual(out)
    } finally {
      for (const k of Object.keys(hostile)) fx.git.rawChecked(['config', '--unset', k])
    }
  })

  test('a commit the default branch does not contain is its own unit', () => {
    fx.git.rawChecked(['checkout', '--quiet', '-b', 'ahead'])
    const ahead = fx.commit('feat(widget): not merged yet', {
      [`${PKG}/util.ts`]: 'export const v = 1\n',
    })
    fx.git.rawChecked(['checkout', '--quiet', 'main'])
    const res = history(fx, { packageDir: PKG, ref: 'ahead' })
    const unit = res.units.at(-1)!
    expect(unit.merge).toBe(ahead)
    expect(unit.onDefault).toBe(false)
    expect(unit.publicDeclChanges.map((d) => d.change).sort()).toEqual(['+', '-'])
  })
})

// ── homes: partial moves, single files, deleted internals ──────────────────

describe('package history: how earlier homes are inferred', () => {
  let px: GitFixture
  let partialMove: string
  let fileMove: string
  let dropInternal: string
  let res: PackageHistory

  beforeAll(() => {
    px = makeGitFixture()
    px.commit('seed', {
      'shared/x/a.ts': BODY('a'),
      'shared/x/b.ts': BODY('b'),
      'shared/y.ts': BODY('y'),
      'util/helper.ts': BODY('helper'),
      'pkgs/p/package.json': '{ "name": "p", "exports": { ".": "./index.ts" } }\n',
      'pkgs/p/internal.ts': 'export const internal = 1\n',
    })
    // Only shared/x moves; shared/ itself stays behind.
    mkdirSync(join(px.dir, 'pkgs/p/x'), { recursive: true })
    renameSync(join(px.dir, 'shared/x/a.ts'), join(px.dir, 'pkgs/p/x/a.ts'))
    renameSync(join(px.dir, 'shared/x/b.ts'), join(px.dir, 'pkgs/p/x/b.ts'))
    partialMove = px.commit('refactor: move shared/x into p (#1)')
    // A lone file moves in under a new name.
    renameSync(join(px.dir, 'util/helper.ts'), join(px.dir, 'pkgs/p/index.ts'))
    fileMove = px.commit('refactor: helper becomes p (#2)')
    rmSync(join(px.dir, 'pkgs/p/internal.ts'))
    dropInternal = px.commit('refactor: drop an internal module (#3)')
    res = history(px, { packageDir: 'pkgs/p' })
  })

  afterAll(() => px.cleanup())

  test('a partial move descends to the subdirectory that moved', () => {
    expect(res.homes).toContainEqual({ kind: 'dir', paths: ['shared/x'], movedAt: partialMove })
  })

  test('a file moved in under a new name is a files home', () => {
    expect(res.homes).toContainEqual({
      kind: 'files',
      paths: ['util/helper.ts'],
      movedAt: fileMove,
    })
    expect(res.units[0]!.files).toEqual([
      'index.ts',
      'internal.ts',
      'package.json',
      'x/a.ts',
      'x/b.ts',
    ])
  })

  test('deleting a file that is not public at the ref is not a public-API change', () => {
    const unit = unitOf(dropInternal, res)!
    expect(unit.files).toEqual(['internal.ts'])
    expect(unit.publicDeclChanges).toEqual([])
    expect(unit.touchesPublicApi).toBe(false)
  })
})

// ── a package at the repository root, and a Cargo crate ────────────────────

describe('package history: other package shapes', () => {
  let rx: GitFixture
  let cx: GitFixture

  beforeAll(() => {
    rx = makeGitFixture()
    rx.commit('feat: first (#1)', {
      'package.json': '{ "name": "root", "main": "./dist/index.js" }\n',
      'src/index.ts': 'export const one = 1\n',
    })
    rx.commit('feat: second (#2)', {
      'src/index.ts': 'export const one = 1\nexport const two = 2\n',
    })

    cx = makeGitFixture()
    cx.commit('feat: crate (#1)', {
      'crates/c/Cargo.toml': '[package]\nname = "c"\n',
      'crates/c/src/lib.rs': 'pub fn a() {}\n',
      'crates/c/tests/it.rs': 'pub fn helper() {}\n',
    })
    cx.commit('refactor: private items (#2)', {
      'crates/c/src/lib.rs': 'pub fn a() {}\npub(crate) fn b() {}\nfn c() {}\n',
    })
    cx.commit('feat: d (#3)', {
      'crates/c/src/lib.rs': 'pub fn a() {}\npub(crate) fn b() {}\nfn c() {}\npub fn d() {}\n',
    })
  })

  afterAll(() => {
    rx.cleanup()
    cx.cleanup()
  })

  test('a package at the repository root', () => {
    const res = history(rx, { packageDir: '.' })
    expect(res.package).toBe('')
    expect(res.homes).toEqual([{ kind: 'dir', paths: [''], movedAt: null }])
    expect(res.publicFiles).toEqual(['src/index.ts'])
    expect(res.units.map((u) => u.pr)).toEqual([1, 2])
    expect(res.units[1]!.publicDeclChanges.map((d) => d.line)).toEqual(['export const two = 2'])
  })

  test('a Cargo crate counts pub items, not pub(crate) or private ones', () => {
    const res = history(cx, { packageDir: 'crates/c' })
    expect(res.ecosystem).toBe('cargo')
    expect(res.publicFiles).toEqual(['src/lib.rs'])
    expect(res.units.map((u) => u.publicDeclChanges.map((d) => d.line))).toEqual([
      ['pub fn a() {}'],
      [],
      ['pub fn d() {}'],
    ])
    expect(res.units[1]!.touchesPublicApi).toBe(true)
  })
})

describe('package history: awkward names and clones', () => {
  let ax: GitFixture

  beforeEach(() => {
    ax = makeGitFixture()
  })

  afterEach(() => ax.cleanup())

  test('a package that moved up to the top level keeps its old directory', () => {
    ax.commit('seed (#1)', {
      'packages/foo/package.json': '{ "exports": "./i.js" }\n',
      'packages/foo/i.js': BODY('i'),
      'packages/foo/gone.js': BODY('gone'),
    })
    rmSync(join(ax.dir, 'packages/foo/gone.js'))
    ax.commit('chore: drop gone (#2)')
    ax.git.rawChecked(['mv', 'packages/foo', 'foo'])
    ax.commit('refactor: move (#3)')
    const res = history(ax, { packageDir: 'foo' })
    expect(res.homes.map((h) => [h.kind, h.paths])).toEqual([
      ['dir', ['foo']],
      ['dir', ['packages/foo']],
    ])
    expect(res.units.map((u) => u.pr)).toEqual([1, 2, 3])
  })

  test('a package that moved down from the top level keeps its old directory', () => {
    ax.commit('seed (#1)', {
      'foo/package.json': '{ "exports": "./i.js" }\n',
      'foo/i.js': BODY('i'),
      'foo/gone.js': BODY('gone'),
    })
    rmSync(join(ax.dir, 'foo/gone.js'))
    ax.commit('chore: drop gone (#2)')
    mkdirSync(join(ax.dir, 'packages'))
    ax.git.rawChecked(['mv', 'foo', 'packages/foo'])
    ax.commit('refactor: move (#3)')
    const res = history(ax, { packageDir: 'packages/foo' })
    expect(res.homes.map((h) => [h.kind, h.paths])).toEqual([
      ['dir', ['packages/foo']],
      ['dir', ['foo']],
    ])
    expect(res.units.map((u) => u.pr)).toEqual([1, 2, 3])
  })

  test('a path that git would read as a pattern is taken as it is', () => {
    ax.commit('one (#1)', { 'q*/a.txt': 'a\n', ':x/a.txt': 'a\n' })
    ax.commit('two (#2)', { 'qq/a.txt': 'a\n' })
    expect(history(ax, { packageDir: 'q*' }).units.map((u) => u.pr)).toEqual([1])
    expect(history(ax, { packageDir: ':x' }).units.map((u) => u.pr)).toEqual([1])
  })

  test('a tag named like the remote branch is not taken for it', () => {
    ax.commit('one', { 'p/a.txt': 'a\n' })
    ax.git.rawChecked(['update-ref', 'refs/remotes/origin/main', 'HEAD'])
    ax.commit('two', { 'p/a.txt': 'b\n' })
    ax.git.rawChecked(['tag', 'origin/main'])
    expect(history(ax, { packageDir: 'p' }).units.map((u) => u.onDefault)).toEqual([true, false])
  })

  test('a tag named like a branch of another remote is not taken for it', () => {
    ax.commit('one', { 'p/a.txt': 'a\n' })
    ax.git.rawChecked(['update-ref', 'refs/remotes/upstream/main', 'HEAD'])
    ax.commit('two', { 'p/a.txt': 'b\n' })
    ax.git.rawChecked(['tag', 'upstream/main'])
    const { units } = history(ax, { packageDir: 'p', defaultBranch: 'upstream/main' })
    expect(units.map((u) => u.onDefault)).toEqual([true, false])
  })

  test('a ref right under refs/remotes is not taken for the branch of its name', () => {
    ax.commit('one', { 'p/a.txt': 'a\n' })
    ax.git.rawChecked(['update-ref', 'refs/remotes/trunk', 'HEAD'])
    ax.commit('two', { 'p/a.txt': 'b\n' })
    ax.git.rawChecked(['branch', '--force', 'trunk', 'HEAD'])
    const { units } = history(ax, { packageDir: 'p', defaultBranch: 'trunk' })
    expect(units.map((u) => u.onDefault)).toEqual([true, true])
  })

  test('a directory with the default branch\u2019s name does not confuse git', () => {
    ax.commit('seed (#1)', { 'main/a.txt': 'a\n' })
    expect(history(ax, { packageDir: 'main' }).units).toHaveLength(1)
  })

  test('paths with a space, a quote or an accent', () => {
    ax.commit('seed (#1)', {
      'p/package.json': '{ "exports": { ".": "./my src/i.js" } }\n',
      'p/my src/i.js': 'export const a = 1\n',
    })
    ax.commit('feat: b (#2)', { 'p/my src/i.js': 'export const a = 1\nexport const b = 2\n' })
    ax.commit('docs: names (#3)', { 'p/we"ird\\.txt': 'x\n', 'p/ünï.txt': 'x\n' })
    const { units } = history(ax, { packageDir: 'p' })
    expect(units[1]!.publicDeclChanges.map((d) => d.line)).toEqual(['export const b = 2'])
    expect(units[2]!.files).toEqual(['we"ird\\.txt', 'ünï.txt'])
  })

  test('a shallow clone says so', () => {
    ax.commit('one', { 'p/a.txt': 'a\n' })
    ax.commit('two', { 'p/a.txt': 'b\n' })
    expect(history(ax, { packageDir: 'p' }).shallow).toBe(false)
    const clone = mkdtempSync(join(tmpdir(), 'package-history-'))
    try {
      ax.git.rawChecked(['clone', '--quiet', '--depth', '1', `file://${ax.dir}`, clone])
      const res = packageHistory(new Git(clone), { packageDir: 'p' })
      expect(res.shallow).toBe(true)
      expect(res.units).toHaveLength(1)
    } finally {
      rmSync(clone, { recursive: true, force: true })
    }
  })
})

// ── errors and the default branch ──────────────────────────────────────────

describe('package history: what is not there', () => {
  let ex: GitFixture

  beforeAll(() => {
    ex = makeGitFixture()
    ex.commit('seed', { 'p/index.ts': 'export const p = 1\n', 'q/a.txt': 'a\n' })
  })

  afterAll(() => ex.cleanup())

  const codeOf = (git: Git, opts: PackageHistoryOptions): unknown => {
    try {
      packageHistory(git, opts)
      return null
    } catch (e) {
      return e instanceof PackageHistoryError ? e.code : e
    }
  }

  test.each<[PackageHistoryOptions, string]>([
    [{ packageDir: '..' }, 'NO_FILES'],
    [{ packageDir: '/' }, 'NO_FILES'],
    [{ packageDir: 'empty' }, 'NO_FILES'],
    [{ packageDir: 'p', ref: 'no-such-ref' }, 'REF_NOT_FOUND'],
    [{ packageDir: 'p', defaultBranch: 'no-such-branch' }, 'REF_NOT_FOUND'],
  ])('%o fails with %s', (opts, code) => {
    expect(codeOf(ex.git, opts)).toBe(code)
  })

  test('outside a repository', () => {
    const dir = mkdtempSync(join(tmpdir(), 'package-history-'))
    try {
      expect(codeOf(new Git(dir), { packageDir: 'p' })).toBe('NO_REPOSITORY')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('the client may start in any directory, and the path may be written loosely', () => {
    const want = history(ex, { packageDir: 'p' })
    expect(packageHistory(ex.git.at(join(ex.dir, 'q')), { packageDir: './p/' })).toEqual(want)
    expect(want.units).toHaveLength(1)
  })

  test('defaultBranchRef: the name given, else origin HEAD, else main, each at origin when it is there', () => {
    expect(defaultBranchRef(ex.git)).toBe('main')
    expect(defaultBranchRef(ex.git, 'dev')).toBe('dev')
    ex.git.rawChecked(['update-ref', 'refs/remotes/origin/main', 'HEAD'])
    expect(defaultBranchRef(ex.git)).toBe('origin/main')
    ex.git.rawChecked(['update-ref', 'refs/remotes/origin/trunk', 'HEAD'])
    expect(defaultBranchRef(ex.git, 'trunk')).toBe('origin/trunk')
    ex.git.rawChecked(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk'])
    expect(defaultBranchRef(ex.git)).toBe('origin/trunk')
    ex.git.rawChecked(['update-ref', '-d', 'refs/remotes/origin/trunk'])
    expect(defaultBranchRef(ex.git)).toBe('origin/main')
  })
})

describe('prFromSubject', () => {
  test.each([
    ['feat: x (#123)', 123],
    ['Merge pull request #124 from a/b', 124],
    ['docs: no pr', null],
    ['fix: mentions #5 in passing', null],
  ])('%s', (subject, want) => {
    expect(prFromSubject(subject)).toBe(want)
  })
})
