/**
 * claim, updateWithRetry and release against a real bare authority.
 */

import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { spawnRunner, type CommandRunner } from '@osdlc/command-seam'
import { Git } from '@osdlc/typed-git'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  buildLeaseCommit,
  casCreate,
  casReplace,
  CasFailed,
  claim,
  fetchRef,
  GitFailed,
  PayloadUnreadable,
  release,
  updateWithRetry,
} from '@osdlc/ref-lease'

import { failing, makePair, REF, thrownBy, type Pair } from './_fixture.ts'

interface P {
  holder: string
  n: number
  live: boolean
}
const decode = (v: unknown): P => v as P

// Each pass is a few pushes; a busy machine needs more than the default 5s.
vi.setConfig({ testTimeout: 30_000 })

let env: Pair
beforeEach(() => {
  env = makePair()
})
afterEach(() => env.cleanup())

const read = () => fetchRef(env.authority, REF, { cwd: env.worker, decode })
const base = () => ({ cwd: env.worker, decode })
/** Move the ref behind a caller's back. */
function interfere(patch: Partial<P>): void {
  const cur = read()
  const sha = buildLeaseCommit(
    { ...cur.payload, ...patch },
    { cwd: env.worker, parentSha: cur.sha },
  )
  casReplace(env.authority, REF, cur.sha, sha, { cwd: env.worker })
}

const opts = (holder: string, extra: Record<string, unknown> = {}) => ({
  ...base(),
  build: (): P => ({ holder, n: 0, live: true }),
  isLive: (p: P) => p.live,
  ...extra,
})

describe('claim', () => {
  test('creates when absent, then reports the live holder', () => {
    const a = claim(env.authority, REF, opts('a'))
    expect(a).toMatchObject({ won: true, payload: { holder: 'a' } })
    expect(read().sha).toBe((a as { sha: string }).sha)
    expect(claim(env.authority, REF, opts('b'))).toEqual({
      won: false,
      payload: { holder: 'a', n: 0, live: true },
    })
  })

  test('takes over a lease that is not live, building from the previous one', () => {
    claim(env.authority, REF, opts('a'))
    interfere({ live: false })
    const seen: (P | null)[] = []
    const b = claim(env.authority, REF, {
      ...opts('b'),
      build: (prev: P | null): P => {
        seen.push(prev)
        return { holder: 'b', n: 1, live: true }
      },
    })
    expect(b.won).toBe(true)
    expect(seen).toEqual([{ holder: 'a', n: 0, live: false }])
    expect(read().payload.holder).toBe('b')
  })

  test('takes over its own live lease when isMine says so', () => {
    claim(env.authority, REF, opts('a'))
    const again = claim(env.authority, REF, opts('a', { isMine: (p: P) => p.holder === 'a' }))
    expect(again.won).toBe(true)
  })

  test('a lost swap reads again and then reports the new holder', () => {
    claim(env.authority, REF, opts('a'))
    interfere({ live: false })
    let first = true
    const r = claim(env.authority, REF, {
      ...opts('b'),
      isLive: (p: P) => {
        if (first) {
          first = false
          // Between our read and our swap, c takes it.
          claim(env.authority, REF, { ...opts('c'), isLive: () => false })
          return false
        }
        return p.live
      },
    })
    expect(r).toMatchObject({ won: false, payload: { holder: 'c' } })
  })

  test('gives up with CasFailed after `attempts` lost swaps', () => {
    claim(env.authority, REF, opts('a'))
    interfere({ live: false })
    let builds = 0
    const err = thrownBy(() =>
      claim(env.authority, REF, {
        ...opts('b'),
        attempts: 3,
        isLive: () => false,
        build: (): P => {
          builds += 1
          interfere({ n: builds + 100 })
          return { holder: 'b', n: 0, live: true }
        },
      }),
    )
    expect(err).toBeInstanceOf(CasFailed)
    expect(builds).toBe(3)
  })
})

describe('a read that fails is not an unreadable payload', () => {
  const spawnError = {
    exitCode: 1,
    stderr: '',
    neverExited: true,
    reason: 'spawn',
    error: 'spawnSync git EAGAIN',
  } as const

  test.each([
    ['git show exits 128', failing('show')],
    ['git show never ran', failing('show', spawnError)],
    ['the ref lookup after the fetch exits 128', failing('rev-parse')],
  ])('%s: GitFailed, and the live lease is left alone', (_name, runner) => {
    claim(env.authority, REF, opts('a'))
    const before = read()
    expect(() => fetchRef(env.authority, REF, { cwd: env.worker, runner })).toThrow(GitFailed)
    expect(() => claim(env.authority, REF, opts('b', { runner }))).toThrow(GitFailed)
    expect(() => updateWithRetry<P>(env.authority, REF, () => null, { ...base(), runner })).toThrow(
      GitFailed,
    )
    expect(read()).toEqual(before)
  })
})

describe('a damaged object is not an unreadable payload', () => {
  /** A reader whose fetched objects can be truncated, as a crash may leave them. */
  function damagedReader() {
    const dir = env.reader('damaged')
    const git = new Git(dir)
    // Fetched objects stay loose, whatever the user's git config says.
    git.rawChecked(['config', 'fetch.unpackLimit', '1000'])
    return {
      mine: { cwd: dir },
      truncate(rev: string) {
        const oid = git.resolveRef(rev)!
        const loose = join(dir, '.git', 'objects', oid.slice(0, 2), oid.slice(2))
        rmSync(loose)
        writeFileSync(loose, '')
      },
    }
  }

  test.each([
    ['blob', `:lease.json`],
    ['tree', '^{tree}'],
    ['commit', ''],
  ])('a truncated %s: GitFailed, and the live lease is left alone', (_name, suffix) => {
    claim(env.authority, REF, opts('a'))
    const { sha } = read()
    // A reader that holds the lease already, so its next fetch brings no objects.
    const { mine, truncate } = damagedReader()
    fetchRef(env.authority, REF, mine)
    truncate(`${sha}${suffix}`)
    expect(() => fetchRef(env.authority, REF, mine)).toThrow(GitFailed)
    expect(() => claim(env.authority, REF, { ...opts('b'), ...mine })).toThrow(GitFailed)
    expect(read()).toMatchObject({ sha, payload: { holder: 'a' } })
  })

  test('a payload file in a folder: a damaged folder is a GitFailed, a missing file is not', () => {
    // `buildLeaseCommit` writes no folders; another tool may.
    const git = env.workerGit
    const write = (argv: string[], input: string) => git.rawChecked(argv, { input }).stdout.trim()
    const blob = write(['hash-object', '-w', '--stdin'], '{"holder":"a"}')
    const folder = write(['mktree'], `100644 blob ${blob}\tlease.json\n`)
    const tree = write(['mktree'], `040000 tree ${folder}\tdir\n100644 blob ${blob}\tfile\n`)
    const sha = write(['commit-tree', tree, '-m', 'x'], '')
    casCreate(env.authority, REF, sha, { cwd: env.worker })
    const { mine, truncate } = damagedReader()
    const at = (payloadFile: string) => () => fetchRef(env.authority, REF, { ...mine, payloadFile })

    expect(at('dir/lease.json')().payload).toEqual({ holder: 'a' })
    for (const absent of ['dir/other.json', 'none/lease.json', 'file/lease.json']) {
      expect(at(absent), absent).toThrow(PayloadUnreadable)
    }
    truncate(`${sha}:dir`)
    expect(at('dir/lease.json')).toThrow(GitFailed)
    expect(at('dir/other.json')).toThrow(GitFailed)
    expect(at('none/lease.json')).toThrow(PayloadUnreadable)
    const drop = { ...base(), ...mine, payloadFile: 'dir/lease.json' }
    expect(() => updateWithRetry<P>(env.authority, REF, () => null, drop)).toThrow(GitFailed)
    expect(env.authorityGit.resolveRef(REF)).toBe(sha)
  })

  test('a tree that is unreadable only for the first reads does not lose the lease', () => {
    claim(env.authority, REF, opts('a'))
    const { sha } = read()
    // What git answers while the tree cannot be read: 128 from show, 1 from a quiet rev-parse.
    // Reads of the lease's commit fail `n` times, then work.
    const flaky = (n: number): CommandRunner => {
      const real = spawnRunner('git', { absolutePathOnly: true })
      let left = n
      return {
        binary: 'git',
        run: (argv, o) => {
          const reads =
            ['show', 'rev-parse'].includes(argv[0]!) && argv.some((a) => a.startsWith(sha))
          if (!reads || left === 0) return real.run(argv, o)
          left -= 1
          return { exitCode: argv[0] === 'show' ? 128 : 1, stdout: '', stderr: '' }
        },
      }
    }
    for (let n = 0; n <= 6; n++) {
      let got: unknown
      try {
        got = fetchRef(env.authority, REF, { cwd: env.worker, runner: flaky(n) }).sha
      } catch (e) {
        got = e
      }
      // The lease or git's failure, never "no payload".
      if (got !== sha) expect(got, `${n} failed reads`).toBeInstanceOf(GitFailed)
    }
    expect(claim(env.authority, REF, opts('b', { runner: flaky(2) })).won).toBe(false)
  })

  test('a lookup that fails while a miss is confirmed is a GitFailed', () => {
    const sha = buildLeaseCommit({}, { cwd: env.worker, payloadFile: 'other.json' })
    casCreate(env.authority, REF, sha, { cwd: env.worker })
    const git = { cwd: env.worker }
    expect(() => fetchRef(env.authority, REF, git)).toThrow(PayloadUnreadable)
    const runner = failing('rev-parse', {}, (argv) => argv.at(-1)!.includes(':lease.json'))
    expect(() => fetchRef(env.authority, REF, { ...git, runner })).toThrow(GitFailed)
  })
})

describe('updateWithRetry', () => {
  const seed = () => claim(env.authority, REF, opts('a'))

  test('creates when absent (current is null)', () => {
    const out = updateWithRetry<P>(
      env.authority,
      REF,
      (cur) => {
        expect(cur).toBeNull()
        return { holder: 'a', n: 1, live: true }
      },
      base(),
    )
    expect(out.kind).toBe('written')
    expect(read().payload.n).toBe(1)
  })

  test('re-reads after a lost swap, so a concurrent change is merged', () => {
    seed()
    let raced = false
    const out = updateWithRetry<P>(
      env.authority,
      REF,
      (cur) => {
        if (!raced) {
          raced = true
          interfere({ n: 10 })
        }
        return { ...cur!.payload, n: cur!.payload.n + 1 }
      },
      base(),
    )
    expect(out).toMatchObject({ kind: 'written', payload: { n: 11 } })
    expect(read().payload.n).toBe(11)
  })

  test('is bounded by attempts', () => {
    seed()
    let calls = 0
    const err = thrownBy(() =>
      updateWithRetry<P>(
        env.authority,
        REF,
        (cur) => {
          calls += 1
          interfere({ n: calls })
          return cur!.payload
        },
        { ...base(), attempts: 2 },
      ),
    )
    expect(err).toBeInstanceOf(CasFailed)
    expect(calls).toBe(2)
  })

  test('null deletes; null on an absent ref changes nothing', () => {
    seed()
    expect(updateWithRetry<P>(env.authority, REF, () => null, base())).toEqual({ kind: 'deleted' })
    expect(updateWithRetry<P>(env.authority, REF, () => null, base())).toEqual({
      kind: 'unchanged',
    })
  })

  test('backoff is asked for after each lost swap', () => {
    seed()
    const waits: number[] = []
    let raced = false
    updateWithRetry<P>(
      env.authority,
      REF,
      (cur) => {
        if (!raced) {
          raced = true
          interfere({ n: 5 })
        }
        return cur!.payload
      },
      {
        ...base(),
        backoffMs: (a) => {
          waits.push(a)
          return 0
        },
      },
    )
    expect(waits).toEqual([1])
  })
})

describe('release', () => {
  test('deletes the ref only at our sha', () => {
    const won = claim(env.authority, REF, opts('a'))
    if (!won.won) throw new Error('lost')
    interfere({ n: 1 })
    // The lease moved on: not ours any more, and left alone.
    expect(release(env.authority, REF, won.sha, { cwd: env.worker })).toBe(false)
    expect(read().payload.n).toBe(1)
    expect(release(env.authority, REF, read().sha, { cwd: env.worker })).toBe(true)
    // Absent now: false, not a throw.
    expect(release(env.authority, REF, won.sha, { cwd: env.worker })).toBe(false)
  })
})
