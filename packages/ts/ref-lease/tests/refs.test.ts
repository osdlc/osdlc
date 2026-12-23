import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import {
  buildLeaseCommit,
  casCreate,
  casDelete,
  casReplace,
  CasFailed,
  checkNamespaceConflict,
  fetchNamespace,
  fetchRef,
  release,
} from '@osdlc/ref-lease'

import { makePair, REF, type Pair } from './_fixture.ts'

let env: Pair
beforeEach(() => {
  env = makePair()
})
afterEach(() => {
  env.cleanup()
})

describe('refs outside a namespace of your own are refused before git runs', () => {
  test.each(['refs/heads', 'refs/heads/', 'refs/tags', 'refs/remotes/origin', 'refs', 'locks'])(
    'fetchNamespace(%j)',
    (prefix) => {
      expect(() => fetchNamespace(env.authority, prefix, { cwd: env.worker })).toThrow(TypeError)
    },
  )

  test('fetchNamespace on refs/heads would have deleted local branches; it does not run', () => {
    const before = env.workerGit.resolveRef('refs/heads/main')
    expect(before).not.toBeNull()
    expect(() => fetchNamespace(env.authority, 'refs/heads', { cwd: env.worker })).toThrow(
      /holds your own refs/,
    )
    expect(env.workerGit.resolveRef('refs/heads/main')).toBe(before)
  })

  test.each(['refs/heads/main', 'refs/tags/v1', 'locks/x'])('every operation refuses %j', (ref) => {
    const sha = buildLeaseCommit({}, { cwd: env.worker })
    const cwd = { cwd: env.worker }
    expect(() => casCreate(env.authority, ref, sha, cwd)).toThrow(TypeError)
    expect(() => casReplace(env.authority, ref, sha, sha, cwd)).toThrow(TypeError)
    expect(() => casDelete(env.authority, ref, sha, cwd)).toThrow(TypeError)
    expect(() => fetchRef(env.authority, ref, cwd)).toThrow(TypeError)
  })

  test('checkNamespaceConflict refuses a reserved namespace', () => {
    expect(() => checkNamespaceConflict(env.authority, 'refs/heads', { cwd: env.worker })).toThrow(
      TypeError,
    )
  })
})

describe('refs with a character no ref name may hold are refused before git runs', () => {
  test('fetchRef on refs/* would have overwritten local branches; it does not run', () => {
    const sha = buildLeaseCommit({}, { cwd: env.worker })
    env.workerGit.rawChecked(['push', env.authority, `${sha}:refs/heads/feature`])
    env.workerGit.rawChecked(['branch', 'feature'])
    const before = env.workerGit.resolveRef('refs/heads/feature')
    expect(before).not.toBe(sha)
    for (const ref of ['refs/*', 'refs/h*']) {
      expect(() => fetchRef(env.authority, ref, { cwd: env.worker }), ref).toThrow(TypeError)
    }
    expect(env.workerGit.resolveRef('refs/heads/feature')).toBe(before)
  })

  test.each(['*', '?', '[', '\\', '^', '~', ':', ' ', '\n', '\x7f'])(
    'every operation refuses %j',
    (c) => {
      const ref = `refs/locks/a${c}b`
      const sha = buildLeaseCommit({}, { cwd: env.worker })
      const cwd = { cwd: env.worker }
      expect(() => casCreate(env.authority, ref, sha, cwd)).toThrow(TypeError)
      expect(() => casReplace(env.authority, ref, sha, sha, cwd)).toThrow(TypeError)
      expect(() => casDelete(env.authority, ref, sha, cwd)).toThrow(TypeError)
      expect(() => fetchRef(env.authority, ref, cwd)).toThrow(TypeError)
      expect(() => fetchNamespace(env.authority, ref, cwd)).toThrow(TypeError)
      expect(() => checkNamespaceConflict(env.authority, ref, cwd)).toThrow(TypeError)
    },
  )
})

describe('the all-zero id names no commit', () => {
  const ZERO = '0'.repeat(40)

  test('as a new sha it is a TypeError; git would have deleted the ref', () => {
    const cwd = { cwd: env.worker }
    const sha = buildLeaseCommit({}, cwd)
    casCreate(env.authority, REF, sha, cwd)
    expect(() => casReplace(env.authority, REF, sha, ZERO, cwd)).toThrow(TypeError)
    expect(() => casCreate(env.authority, 'refs/locks/other', ZERO, cwd)).toThrow(TypeError)
    expect(env.authorityGit.resolveRef(REF)).toBe(sha)
  })

  test('as the expected sha it is a lost race, on an absent ref too', () => {
    const cwd = { cwd: env.worker }
    const sha = buildLeaseCommit({}, cwd)
    expect(() => casReplace(env.authority, REF, ZERO, sha, cwd)).toThrow(CasFailed)
    expect(env.authorityGit.resolveRef(REF)).toBeNull()
    expect(() => casDelete(env.authority, REF, ZERO, cwd)).toThrow(CasFailed)
    expect(release(env.authority, REF, ZERO, cwd)).toBe(false)
  })
})

describe('shas must be full lowercase object ids', () => {
  test.each([
    ['abbreviated', (sha: string) => sha.slice(0, 12)],
    ['upper case', (sha: string) => sha.toUpperCase()],
    ['empty', () => ''],
  ])('%s', (_name, mangle) => {
    const sha = buildLeaseCommit({}, { cwd: env.worker })
    const cwd = { cwd: env.worker }
    expect(() => casCreate(env.authority, REF, mangle(sha), cwd)).toThrow(TypeError)
    expect(() => casReplace(env.authority, REF, mangle(sha), sha, cwd)).toThrow(TypeError)
    expect(() => casDelete(env.authority, REF, mangle(sha), cwd)).toThrow(TypeError)
  })
})
