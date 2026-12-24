import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

import { PathGuard, type Resolver } from '../src/index.ts'
import { nodeGuard, nodeResolver } from '../src/node.ts'
import {
  CASE_KEYS,
  HOST,
  INPUT_KEYS,
  WINDOWS,
  checkInput,
  inScratch,
  landsIn,
  outcome,
  readSuite,
  run,
} from './conformance.ts'
import type { Case, Tree } from './conformance.ts'

/**
 * Runs `packages/conformance/path-guard/suite.json`, the cases this package
 * and the Rust `path-guard` crate must agree on. `conformance.ts` holds the
 * runner, which also writes the suite's expected values. The tests here add
 * what the suite's values cannot say on their own: the Windows check of the
 * on-disk cases that pin the POSIX `..` rule, and the on-disk sections again
 * through an in-memory resolver. The suite's sections must be exactly the
 * ones this package runs, and every case's shape and input are checked on
 * every host, before `platforms` and `skip` filter the cases, as the Rust
 * runner does.
 */

const suite = readSuite()
const sections = suite.sections

/**
 * A section's cases, or none: a missing section then fails the section-set
 * test below, not the collection of this file.
 */
const casesOf = (name: string): Case[] => sections[name]?.cases ?? []

/**
 * A section's cases for `unix` only: those with a `..`, which pin the POSIX
 * rule, and one with a name too long for the filesystem.
 */
const unixOnly = (name: string): Case[] =>
  casesOf(name).filter((c) => c.platforms !== undefined && !c.platforms.includes('windows'))

/**
 * Whether Windows can hold every name in a path. A longer one lands nowhere,
 * so there is no place on disk to compare the guard's answer with.
 */
const fitsOnWindows = (path: string): boolean => path.split('/').every((name) => name.length <= 255)

/** The on-disk sections whose `unix`-only cases the Windows test below checks. */
const CHECKED_ON_WINDOWS = ['resolve_on_disk', 'contains_on_disk']

/** Whether a case runs on this host. */
function runsHere(c: Case): boolean {
  if (c.skip?.['ts'] !== undefined) return false
  return c.platforms === undefined || c.platforms.includes(HOST)
}

describe('conformance suite', () => {
  test('is the path-guard suite, with this package as its reference', () => {
    expect([suite.family, suite.reference]).toEqual(['path-guard', 'ts'])
  })

  test('has exactly the sections this implementation runs', () => {
    // Checked before any case runs: a section missing, or one whose cases all
    // skip on this host, would otherwise pass.
    expect(Object.keys(sections).sort()).toEqual(Object.keys(INPUT_KEYS).sort())
  })

  // On every host, before `platforms` and `skip` filter the cases.
  test('every case has a shape this implementation knows', () => {
    for (const [name, section] of Object.entries(sections)) {
      for (const c of section.cases) {
        expect(
          Object.keys(c).filter((k) => !CASE_KEYS.includes(k)),
          c.name,
        ).toEqual([])
        const outcomes = ['expect', 'error'].filter((k) => k in c)
        expect(outcomes, `${c.name}: exactly one of expect and error`).toHaveLength(1)
        // An error holds its kind only: the implementations' messages differ by design.
        expect(Object.keys(c.error ?? { kind: '' }), c.name).toEqual(['kind'])
        checkInput(name, c.input)
      }
    }
  })

  test('runs some case of every section here', () => {
    for (const [name, section] of Object.entries(sections)) {
      const here = section.cases.filter(runsHere).length
      // On Windows the test below checks an on-disk section's `unix`-only cases.
      const onWindows = WINDOWS && CHECKED_ON_WINDOWS.includes(name) ? unixOnly(name).length : 0
      expect(here + onWindows, name).toBeGreaterThan(0)
    }
  })

  for (const [name, section] of Object.entries(sections)) {
    describe(name, () => {
      for (const c of section.cases) {
        test.skipIf(!runsHere(c))(c.name, () => {
          expect(run(name, c.input)).toEqual(
            c.error === undefined ? { expect: c.expect } : { error: { kind: c.error.kind } },
          )
        })
      }
    })
  }
})

// A case with a `..` pins the POSIX rule, where `link/..` is the parent of the
// link's target, so it runs on `unix` only. Node on Windows folds `..` as text
// first, so there the guard must agree with where the filesystem puts the path.
describe.runIf(WINDOWS)('on-disk cases for unix only, on Windows', () => {
  describe('resolve_on_disk', () => {
    for (const c of unixOnly('resolve_on_disk')) {
      const input = c.input as unknown as Tree & { root: string; path: string }
      test.runIf(fitsOnWindows(input.path))(c.name, () => {
        inScratch(input, (scratch) => {
          // Asks the guard, then writes a file there and sees where it lands.
          const root = join(scratch, input.root)
          const inside = nodeGuard.tryResolve(root, input.path) !== null
          const path = join(root, input.path)
          writeFileSync(path, '')
          expect(inside).toBe(landsIn(root, path))
        })
      })
    }
  })

  describe('contains_on_disk', () => {
    for (const c of unixOnly('contains_on_disk')) {
      test(c.name, () => {
        const input = c.input as unknown as Tree & { outer: string; inner: string }
        inScratch(input, (scratch) => {
          // Concatenated, not `join`ed, which would fold the `..`.
          const [outer, inner] = [`${scratch}/${input.outer}`, `${scratch}/${input.inner}`]
          const got = nodeGuard.contains(outer, inner)
          mkdirSync(inner, { recursive: true })
          expect(got).toBe(landsIn(outer, inner))
        })
      })
    }
  })
})

/** A case's own outcome, as {@link outcome} spells it. */
const want = (c: Case) => (c.error === undefined ? { expect: c.expect } : { error: c.error })

/**
 * `tree` as an in-memory {@link Resolver} rooted at `/s`, with the POSIX rules:
 * `link/..` is the parent of the link's target. Nothing touches the disk.
 */
function memory(tree: Tree): { resolver: Resolver; scratch: string } {
  const scratch = '/s'
  type Entry = { type: 'dir' } | { type: 'file' } | { type: 'link'; target: string }
  const entries = new Map<string, Entry>([['/', { type: 'dir' }]])
  const names = (path: string) => path.split('/').filter((s) => s !== '' && s !== '.')
  const at = (dir: string, name: string) => (dir === '/' ? `/${name}` : `${dir}/${name}`)
  const parent = (dir: string) => dir.slice(0, dir.lastIndexOf('/')) || '/'
  const add = (rel: string, entry: Entry) => {
    let dir = '/'
    const segs = names(`${scratch}/${rel}`)
    for (const seg of segs.slice(0, -1)) {
      dir = at(dir, seg)
      if (!entries.has(dir)) entries.set(dir, { type: 'dir' })
    }
    entries.set(at(dir, segs.at(-1)!), entry)
  }
  for (const dir of tree.dirs ?? []) add(dir, { type: 'dir' })
  for (const file of tree.files ?? []) add(file, { type: 'file' })
  for (const [link, target] of Object.entries(tree.links ?? {})) {
    add(link, { type: 'link', target: target.startsWith('/') ? scratch + target : target })
  }
  const fail = (code: string): never => {
    throw Object.assign(new Error(code), { code })
  }
  const realpath = (path: string): string => {
    if (!path.startsWith('/')) fail('ENOENT')
    let current = '/'
    let hops = 0
    const queue = names(path)
    for (let seg = queue.shift(); seg !== undefined; seg = queue.shift()) {
      if (seg === '..') {
        current = parent(current)
        continue
      }
      const next = at(current, seg)
      if (seg.length > 255) fail('ENAMETOOLONG')
      const entry = entries.get(next) ?? fail('ENOENT')
      if (entry.type === 'link') {
        if (++hops > 40) fail('ELOOP')
        if (entry.target.startsWith('/')) current = '/'
        queue.unshift(...names(entry.target))
      } else if (entry.type === 'file' && queue.length > 0) fail('ENOTDIR')
      else current = next
    }
    return current
  }
  const readlink = (path: string): string => {
    const name = path.slice(path.lastIndexOf('/') + 1)
    if (name === '' || name === '.' || name === '..') fail('EINVAL')
    const entry = entries.get(at(realpath(path.slice(0, path.lastIndexOf('/')) || '/'), name))
    return entry?.type === 'link' ? entry.target : fail('EINVAL')
  }
  return { resolver: { realpath, readlink }, scratch }
}

// The on-disk sections again, through an in-memory `Resolver`: the guard needs
// no disk. The tree follows the POSIX rules, so this runs where they hold.
describe.skipIf(WINDOWS)('the on-disk sections over an in-memory filesystem', () => {
  const strip = (scratch: string, path: string) => path.slice(scratch.length + 1)

  describe('resolve_on_disk', () => {
    for (const c of casesOf('resolve_on_disk')) {
      test(c.name, () => {
        const input = c.input as unknown as Tree & { root: string; path: string }
        const { resolver, scratch } = memory(input)
        const got = outcome(
          () => new PathGuard(resolver).resolve(`${scratch}/${input.root}`, input.path),
          (p) => ({ path: strip(scratch, p) }),
        )
        expect(got).toEqual(want(c))
      })
    }
  })

  describe('contains_on_disk', () => {
    for (const c of casesOf('contains_on_disk')) {
      test(c.name, () => {
        const input = c.input as unknown as Tree & { outer: string; inner: string }
        const { resolver, scratch } = memory(input)
        const guard = new PathGuard(resolver)
        const got = outcome(
          () => guard.contains(`${scratch}/${input.outer}`, `${scratch}/${input.inner}`),
          (contains) => ({ contains }),
        )
        expect(got).toEqual(want(c))
      })
    }
  })

  describe('real_path', () => {
    for (const c of casesOf('real_path')) {
      test(c.name, () => {
        const input = c.input as unknown as Tree & { path: string }
        const { resolver, scratch } = memory(input)
        const rooted = (path: string) => (path.startsWith('/') ? scratch + path : path)
        const got = outcome(
          () => new PathGuard(resolver).realPath(rooted(input.path)),
          (p) => ({ path: p.startsWith(`${scratch}/`) ? p.slice(scratch.length) : p }),
        )
        expect(got).toEqual(want(c))
      })
    }
  })

  test('the in-memory resolver agrees with nodeResolver on a real tree', () => {
    const tree: Tree = { dirs: ['root/a'], files: ['root/a/f.md'], links: { 'root/l': 'a' } }
    const { resolver, scratch } = memory(tree)
    inScratch(tree, (disk) => {
      const real = realpathSync.native(disk)
      for (const rel of ['root', 'root/l', 'root/l/f.md', 'root/l/..', 'root/a/../l/f.md']) {
        expect(resolver.realpath(`${scratch}/${rel}`).slice(scratch.length)).toBe(
          nodeResolver.realpath(`${disk}/${rel}`).slice(real.length),
        )
      }
      expect(resolver.readlink(`${scratch}/root/l`)).toBe(nodeResolver.readlink(`${disk}/root/l`))
    })
  })
})
