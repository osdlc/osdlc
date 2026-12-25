/**
 * The five operations against a real bare authority on disk. Network-free.
 */

import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { managedProcessRunner } from '@osdlc/command-seam'
import { Git } from '@osdlc/typed-git'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import {
  buildLeaseCommit,
  casCreate,
  casDelete,
  casReplace,
  CasFailed,
  fetchNamespace,
  fetchRef,
  GitFailed,
  PayloadUnreadable,
  RefLeaseError,
  RefNotFound,
  type MirrorSkip,
} from '@osdlc/ref-lease'

import { failing, makePair, type Pair, REF, samplePayload, thrownBy } from './_fixture.ts'

let env: Pair

beforeEach(() => {
  env = makePair()
})

afterEach(() => {
  env.cleanup()
})

const at = (cwd: string) => ({ cwd })
const authoritySha = (ref: string) => env.authorityGit.resolveRef(ref)
const localSha = (ref: string) => env.workerGit.resolveRef(ref)
const commit = (over: Record<string, unknown> = {}, parentSha?: string) =>
  buildLeaseCommit(samplePayload(over), { cwd: env.worker, parentSha: parentSha ?? null })

/**
 * Hold `<ref>.lock` in `repo` for ~120ms from another process, as a concurrent
 * fetch would: about a third of the fetch's retry budget (25+50+75+100+125ms
 * of backoff), so neither a fast machine nor a loaded one runs out of attempts
 * before it is freed.
 */
async function holdRefLock(repo: string, ref: string): Promise<{ release: () => void }> {
  const lock = join(repo, '.git', `${ref}.lock`)
  mkdirSync(dirname(lock), { recursive: true })
  const proc = managedProcessRunner('sh').run(
    ['-c', `touch '${lock}'; sleep 0.12; rm -f '${lock}'`],
    { cwd: repo },
  )
  const until = Date.now() + 2000
  while (!existsSync(lock) && Date.now() < until) await new Promise((r) => setTimeout(r, 5))
  return {
    release: () => {
      proc.kill()
      rmSync(lock, { force: true })
    },
  }
}

/**
 * Git options for `repo` whose first fetch that needs a pack loses a race: git
 * runs the hook after the fetch read the local refs and before it locks them,
 * and the hook runs `command`, as another process in the ref store would.
 * `raced` tells whether that worked. git ignores the hook in a repository's own
 * config, hence `GIT_CONFIG_GLOBAL`.
 */
function raceTheFetch(repo: string, command: string) {
  const file = (name: string) => join(env.root, name).replaceAll('\\', '/')
  writeFileSync(
    file('race.sh'),
    `[ -e '${file('raced')}' ] || { ${command} && : > '${file('raced')}'; }\nexec "$@"\n`,
  )
  writeFileSync(
    file('race.gitconfig'),
    `[uploadpack]\n\tpackObjectsHook = "sh '${file('race.sh')}'"\n`,
  )
  return {
    raced: () => existsSync(file('raced')),
    opts: { cwd: repo, env: { GIT_CONFIG_GLOBAL: file('race.gitconfig') } },
  }
}

function installAuthorityHook(name: string, body: string): void {
  const hook = join(env.authority, 'hooks', name)
  mkdirSync(dirname(hook), { recursive: true })
  writeFileSync(hook, `#!/bin/sh\n${body}\n`)
  chmodSync(hook, 0o755)
}

/** What git prints on Windows when another process has the object's file open. */
const OBJECT_BUSY =
  'error: unable to write file .git/objects/9a/a09bb4461562a0342bf208cd12ff48f5f8c936: Permission denied\n' +
  'fatal: failed to write object\nfatal: unpack-objects failed\n'

describe('compare-and-swap writes', () => {
  test('casCreate writes a new ref', () => {
    const sha = commit()
    casCreate(env.authority, REF, sha, at(env.worker))
    expect(authoritySha(REF)).toBe(sha)
  })

  test('casReplace moves a ref from the expected sha', () => {
    const first = commit()
    casCreate(env.authority, REF, first, at(env.worker))
    const second = commit({ state: 'renewed' }, first)
    casReplace(env.authority, REF, first, second, at(env.worker))
    expect(authoritySha(REF)).toBe(second)
  })

  test('casDelete removes a ref at the expected sha', () => {
    const sha = commit()
    casCreate(env.authority, REF, sha, at(env.worker))
    casDelete(env.authority, REF, sha, at(env.worker))
    expect(authoritySha(REF)).toBeNull()
  })

  test('an authority given as a remote name works like a path', () => {
    const sha = commit()
    casCreate('authority', REF, sha, at(env.worker))
    expect(authoritySha(REF)).toBe(sha)
  })

  test('env is passed to every git call', () => {
    // GIT_DIR points git at the worker from any cwd: proof the env reached git.
    const sha = commit()
    casCreate(env.authority, REF, sha, {
      cwd: env.root,
      env: { GIT_DIR: join(env.worker, '.git') },
    })
    expect(authoritySha(REF)).toBe(sha)
  })

  test('each write keeps the local mirror current without a fetch', () => {
    const first = commit()
    casCreate(env.authority, REF, first, at(env.worker))
    expect(localSha(REF)).toBe(first)
    const second = commit({ state: 'renewed' }, first)
    casReplace(env.authority, REF, first, second, at(env.worker))
    expect(localSha(REF)).toBe(second)
    casDelete(env.authority, REF, second, at(env.worker))
    expect(localSha(REF)).toBeNull()
  })

  test('a stalled writer leaves a mirror another process moved, and reports the skip', () => {
    const sha0 = commit()
    casCreate(env.authority, REF, sha0, at(env.worker))
    const sha1 = commit({ state: 'a' }, sha0)
    const sha2 = commit({ state: 'b' }, sha1)
    // Another process sharing the ref store already moved the mirror to sha2.
    env.workerGit.rawChecked(['update-ref', REF, sha2])
    const skips: MirrorSkip[] = []
    casReplace(env.authority, REF, sha0, sha1, {
      cwd: env.worker,
      onMirrorSkip: (s) => skips.push(s),
    })
    expect(authoritySha(REF)).toBe(sha1)
    expect(localSha(REF)).toBe(sha2)
    expect(skips).toEqual([{ ref: REF, expectedSha: sha0, newSha: sha1 }])
  })

  test('a stalled delete leaves a mirror that a new claim already wrote', () => {
    const sha0 = commit()
    casCreate(env.authority, REF, sha0, at(env.worker))
    const reclaim = commit({ holder: 'worker-b' })
    env.workerGit.rawChecked(['update-ref', REF, reclaim])
    const skips: MirrorSkip[] = []
    casDelete(env.authority, REF, sha0, { cwd: env.worker, onMirrorSkip: (s) => skips.push(s) })
    expect(localSha(REF)).toBe(reclaim)
    expect(skips).toEqual([{ ref: REF, expectedSha: sha0, newSha: null }])
  })

  test('a mirror that is already where the write put it is not reported as skipped', () => {
    const sha0 = commit()
    casCreate(env.authority, REF, sha0, at(env.worker))
    const sha1 = commit({ state: 'a' }, sha0)
    const skips: MirrorSkip[] = []
    const opts = { cwd: env.worker, onMirrorSkip: (s: MirrorSkip) => skips.push(s) }
    // Another process sharing the ref store fetched our write before we moved the mirror.
    env.workerGit.rawChecked(['update-ref', REF, sha1])
    casReplace(env.authority, REF, sha0, sha1, opts)
    // And one pruned it before we removed it.
    env.workerGit.rawChecked(['update-ref', '-d', REF])
    casDelete(env.authority, REF, sha1, opts)
    expect(skips).toEqual([])
  })

  test('a repository that never had the mirror reports the skip', () => {
    const sha0 = commit()
    casCreate(env.authority, REF, sha0, at(env.worker))
    const sha1 = commit({ state: 'a' }, sha0)
    env.workerGit.rawChecked(['update-ref', '-d', REF])
    const skips: MirrorSkip[] = []
    casReplace(env.authority, REF, sha0, sha1, {
      cwd: env.worker,
      onMirrorSkip: (s) => skips.push(s),
    })
    expect(skips).toEqual([{ ref: REF, expectedSha: sha0, newSha: sha1 }])
    expect(localSha(REF)).toBeNull()
  })
})

describe('lost races raise CasFailed', () => {
  test('a create of a ref that exists at the same sha', () => {
    const sha = commit()
    casCreate(env.authority, REF, sha, at(env.worker))
    const e = thrownBy(() => casCreate(env.authority, REF, sha, at(env.worker)))
    expect(e).toBeInstanceOf(CasFailed)
    expect((e as CasFailed).actualSha).toBe(sha)
  })

  test('a create of a ref that exists at another sha', () => {
    const first = commit()
    casCreate(env.authority, REF, first, at(env.worker))
    expect(() =>
      casCreate(env.authority, REF, commit({ state: 'x' }, first), at(env.worker)),
    ).toThrow(CasFailed)
  })

  test('a replace from the wrong sha', () => {
    const first = commit()
    casCreate(env.authority, REF, first, at(env.worker))
    const e = thrownBy(() =>
      casReplace(env.authority, REF, 'f'.repeat(40), commit({ s: 1 }, first), at(env.worker)),
    )
    expect(e).toBeInstanceOf(CasFailed)
    expect((e as CasFailed).expectedSha).toBe('f'.repeat(40))
    expect((e as Error).message).toContain('stale info')
  })

  test('a replace from the wrong sha to the sha the ref already holds', () => {
    // git answers "up to date" before it checks the lease, so this must not pass as a success.
    const first = commit()
    casCreate(env.authority, REF, first, at(env.worker))
    const second = commit({ s: 1 }, first)
    casReplace(env.authority, REF, first, second, at(env.worker))
    const e = thrownBy(() => casReplace(env.authority, REF, 'f'.repeat(40), second, at(env.worker)))
    expect(e).toBeInstanceOf(CasFailed)
    expect((e as CasFailed).actualSha).toBe(second)
  })

  test('a replace that keeps the sha it expected succeeds', () => {
    const first = commit()
    casCreate(env.authority, REF, first, at(env.worker))
    expect(() => casReplace(env.authority, REF, first, first, at(env.worker))).not.toThrow()
  })

  test('a delete of a ref that is already gone', () => {
    const sha = commit()
    casCreate(env.authority, REF, sha, at(env.worker))
    casDelete(env.authority, REF, sha, at(env.worker))
    expect(() => casDelete(env.authority, REF, sha, at(env.worker))).toThrow(CasFailed)
  })

  test('a delete from the wrong sha', () => {
    casCreate(env.authority, REF, commit(), at(env.worker))
    expect(() => casDelete(env.authority, REF, 'f'.repeat(40), at(env.worker))).toThrow(CasFailed)
  })

  test('a replace of a ref that is gone', () => {
    const first = commit()
    expect(() =>
      casReplace(env.authority, REF, first, commit({ s: 1 }, first), at(env.worker)),
    ).toThrow(CasFailed)
  })

  test('a race lost at the authority after the client-side check passed', () => {
    const first = commit()
    casCreate(env.authority, REF, first, at(env.worker))
    const next = commit({ s: 'mine' }, first)
    const other = commit({ s: 'theirs' }, first)
    env.workerGit.rawChecked(['push', env.authority, `${other}:refs/scratch/other`])
    const marker = join(env.root, 'hook-entered')
    installAuthorityHook('pre-receive', `touch '${marker}'\nsleep 2`)
    const mover = managedProcessRunner('sh').run(
      [
        '-c',
        `while [ ! -e '${marker}' ]; do sleep 0.05; done; git -C '${env.authority}' update-ref '${REF}' ${other}`,
      ],
      { cwd: env.root },
    )
    let e: unknown
    try {
      e = thrownBy(() => casReplace(env.authority, REF, first, next, at(env.worker)))
    } finally {
      mover.kill()
    }
    expect(e).toBeInstanceOf(CasFailed)
    expect((e as Error).message).toContain('but expected')
  })
})

describe('other git failures raise GitFailed, never CasFailed', () => {
  function expectGitFailed(fn: () => unknown, contains?: RegExp): GitFailed {
    const e = thrownBy(fn)
    expect(e).toBeInstanceOf(GitFailed)
    expect(e).not.toBeInstanceOf(CasFailed)
    if (contains) expect((e as Error).message).toMatch(contains)
    return e as GitFailed
  }

  test('an authority that does not exist', () => {
    const e = expectGitFailed(() =>
      casCreate(join(env.root, 'nowhere'), REF, commit(), at(env.worker)),
    )
    expect(e.op).toBe('CAS-CREATE')
    expect(e.exitCode).not.toBe(0)
  })

  test('a malformed URL', () => {
    expectGitFailed(
      () => casCreate('https://bad host.invalid/x.git', REF, commit(), at(env.worker)),
      /URL rejected/,
    )
  })

  test('a pre-receive hook decline', () => {
    installAuthorityHook('pre-receive', 'echo "policy says no" >&2\nexit 1')
    expectGitFailed(
      () => casCreate(env.authority, REF, commit(), at(env.worker)),
      /pre-receive hook declined/,
    )
  })

  test('a local pre-push hook decline', () => {
    const hook = join(env.worker, '.git', 'hooks', 'pre-push')
    mkdirSync(dirname(hook), { recursive: true })
    writeFileSync(hook, '#!/bin/sh\necho "blocked" >&2\nexit 1\n')
    chmodSync(hook, 0o755)
    expectGitFailed(() => casCreate(env.authority, REF, commit(), at(env.worker)))
  })

  test('a directory/file ref clash at the authority', () => {
    const sha = commit()
    env.workerGit.rawChecked(['push', env.authority, `${sha}:${REF}/child`])
    expectGitFailed(
      () => casCreate(env.authority, REF, sha, at(env.worker)),
      /failed to update ref|refname conflict/,
    )
  })

  test("a GitFailed keeps typed-git's classified failure as its cause", () => {
    const e = expectGitFailed(() =>
      casCreate(join(env.root, 'nowhere'), REF, commit(), at(env.worker)),
    )
    expect((e.cause as { kind?: string } | undefined)?.kind).toBeTypeOf('string')
  })

  test('git that never ran has no exit code', () => {
    const e = expectGitFailed(() =>
      casCreate(env.authority, REF, commit(), at(join(env.root, 'nowhere'))),
    )
    expect(e.exitCode).toBeNull()
    expect(e.stderr).toContain('does not exist')
  })

  test('a fetch from an authority that does not exist', () => {
    const e = expectGitFailed(() => fetchRef(join(env.root, 'nowhere'), REF, at(env.worker)))
    expect(e.op).toBe('FETCH-REF')
    expect(() => fetchNamespace(join(env.root, 'nowhere'), 'refs/locks', at(env.worker))).toThrow(
      GitFailed,
    )
  })
})

describe('fetchRef', () => {
  test('returns the sha and the parsed payload, in a fresh reader', () => {
    const sha = commit()
    casCreate(env.authority, REF, sha, at(env.worker))
    const got = fetchRef(env.authority, REF, at(env.reader('reader')))
    expect(got).toEqual({ sha, payload: samplePayload() })
  })

  test('runs decode over the parsed payload', () => {
    casCreate(env.authority, REF, commit(), at(env.worker))
    const got = fetchRef(env.authority, REF, {
      cwd: env.worker,
      decode: (v) => (v as { holder: string }).holder.toUpperCase(),
    })
    expect(got.payload).toBe('WORKER-A')
  })

  test("propagates decode's own error unchanged", () => {
    casCreate(env.authority, REF, commit(), at(env.worker))
    const boom = new Error('bad payload')
    expect(
      thrownBy(() =>
        fetchRef(env.authority, REF, {
          cwd: env.worker,
          decode: () => {
            throw boom
          },
        }),
      ),
    ).toBe(boom)
  })

  test('reads a payload file of another name', () => {
    const sha = buildLeaseCommit({ a: 1 }, { cwd: env.worker, payloadFile: 'state.json' })
    casCreate(env.authority, REF, sha, at(env.worker))
    expect(
      fetchRef(env.authority, REF, { cwd: env.worker, payloadFile: 'state.json' }).payload,
    ).toEqual({
      a: 1,
    })
  })

  test('raises RefNotFound for a missing ref', () => {
    const e = thrownBy(() => fetchRef(env.authority, REF, at(env.worker)))
    expect(e).toBeInstanceOf(RefNotFound)
    expect((e as RefNotFound).ref).toBe(REF)
  })

  test('raises PayloadUnreadable when the commit has no payload file', () => {
    const sha = buildLeaseCommit({ a: 1 }, { cwd: env.worker, payloadFile: 'other.json' })
    casCreate(env.authority, REF, sha, at(env.worker))
    const e = thrownBy(() => fetchRef(env.authority, REF, at(env.worker)))
    expect(e).toBeInstanceOf(PayloadUnreadable)
    expect((e as PayloadUnreadable).sha).toBe(sha)
  })

  test('raises PayloadUnreadable when the payload is not JSON', () => {
    const blob = env.workerGit
      .rawChecked(['hash-object', '-w', '--stdin'], { input: '{nope' })
      .stdout.trim()
    const tree = env.workerGit
      .rawChecked(['mktree'], { input: `100644 blob ${blob}\tlease.json\n` })
      .stdout.trim()
    const sha = env.workerGit.rawChecked(['commit-tree', tree, '-m', 'x']).stdout.trim()
    casCreate(env.authority, REF, sha, at(env.worker))
    const e = thrownBy(() => fetchRef(env.authority, REF, at(env.worker)))
    expect(e).toBeInstanceOf(PayloadUnreadable)
    expect((e as Error).cause).toBeInstanceOf(SyntaxError)
  })

  test('raises PayloadUnreadable when the ref points at a blob', () => {
    const blob = env.workerGit
      .rawChecked(['hash-object', '-w', '--stdin'], { input: 'x' })
      .stdout.trim()
    env.workerGit.rawChecked(['push', env.authority, `${blob}:${REF}`])
    expect(() => fetchRef(env.authority, REF, at(env.worker))).toThrow(PayloadUnreadable)
  })

  test('reads the payload from a subdirectory of the repository', () => {
    const sha = commit()
    casCreate(env.authority, REF, sha, at(env.worker))
    const sub = join(env.worker, 'sub')
    mkdirSync(sub)
    expect(fetchRef(env.authority, REF, at(sub)).sha).toBe(sha)
    const none = buildLeaseCommit({ a: 1 }, { cwd: env.worker, payloadFile: 'other.json' })
    casReplace(env.authority, REF, sha, none, at(env.worker))
    expect(() => fetchRef(env.authority, REF, at(sub))).toThrow(PayloadUnreadable)
  })

  test('brings no tags with it, so a tag of the same name does not fail it', () => {
    const sha = commit()
    casCreate(env.authority, REF, sha, at(env.worker))
    env.workerGit.rawChecked(['push', env.authority, `${sha}:refs/tags/v1`])
    const dir = env.reader('tags')
    const reader = new Git(dir)
    reader.rawChecked(['remote', 'add', 'origin', env.authority])
    fetchRef('origin', REF, at(dir))
    fetchNamespace('origin', 'refs/locks', at(dir))
    expect(reader.resolveRef('refs/tags/v1')).toBeNull()

    // A remote set to fetch every tag, and a local tag that differs.
    reader.rawChecked(['config', 'remote.origin.tagOpt', '--tags'])
    reader.rawChecked(['tag', 'v1'])
    expect(fetchRef('origin', REF, at(dir)).sha).toBe(sha)
    expect(fetchNamespace('origin', 'refs/locks', at(dir))).toEqual({ [REF]: sha })
  })

  test('concurrent readers in one ref store all succeed while the lease moves', async () => {
    // Other processes fetch the same ref into the same repository while the
    // authority's ref keeps moving: their forced updates collide with ours
    // ("cannot lock ref ... is at X but expected Y", or a held .lock file),
    // which the fetch retries.
    const s1 = commit({ n: 1 })
    const s2 = commit({ n: 2 })
    casCreate(env.authority, REF, s1, at(env.worker))
    env.workerGit.rawChecked(['push', env.authority, `${s2}:refs/scratch/s2`])
    const reader = env.reader('busy')
    // Each loop stops at the marker file; waiting for it to exit means no git
    // child is still writing into the repository when the fixture is removed.
    const stop = join(env.root, 'stop-loops')
    const loop = (body: string) =>
      managedProcessRunner('sh').run(['-c', `while [ ! -e '${stop}' ]; do ${body}; done`], {
        cwd: env.root,
      })
    const loops = [
      loop(
        `git -C '${env.authority}' update-ref '${REF}' ${s2}; git -C '${env.authority}' update-ref '${REF}' ${s1}`,
      ),
      loop(`git -C '${reader}' fetch -q '${env.authority}' '+${REF}:${REF}' 2>/dev/null`),
      loop(`git -C '${reader}' fetch -q '${env.authority}' '+${REF}:${REF}' 2>/dev/null`),
    ]
    try {
      await new Promise((r) => setTimeout(r, 100))
      for (let i = 0; i < 30; i++) {
        expect([s1, s2]).toContain(fetchRef(env.authority, REF, at(reader)).sha)
      }
    } finally {
      writeFileSync(stop, '')
      await Promise.all(loops.map((l) => l.exited))
    }
  }, 30_000)

  test('retries when another process deletes the local ref during the fetch', () => {
    const s1 = commit({ n: 1 })
    casCreate(env.authority, REF, s1, at(env.worker))
    const reader = env.reader('deleted')
    fetchRef(env.authority, REF, at(reader))
    const s2 = commit({ n: 2 }, s1)
    casReplace(env.authority, REF, s1, s2, at(env.worker))
    // The hook runs in the authority, with GIT_DIR set to it.
    const gitDir = join(reader, '.git').replaceAll('\\', '/')
    const race = raceTheFetch(reader, `git --git-dir='${gitDir}' update-ref -d ${REF}`)
    expect(fetchRef(env.authority, REF, race.opts).sha).toBe(s2)
    expect(race.raced()).toBe(true)
  })

  test('retries when another process has the file of the same object open', () => {
    // Windows only refuses the write then, so a runner gives git's message once.
    const sha = commit()
    casCreate(env.authority, REF, sha, at(env.worker))
    const reader = env.reader('object')
    let fetches = 0
    const runner = failing('fetch', { stderr: OBJECT_BUSY }, () => ++fetches === 1)
    expect(fetchRef(env.authority, REF, { cwd: reader, runner }).sha).toBe(sha)
    expect(fetches).toBe(2)
  })

  test('an object write that stays refused is a GitFailed after the last attempt', () => {
    const sha = commit()
    casCreate(env.authority, REF, sha, at(env.worker))
    const reader = env.reader('refused')
    let fetches = 0
    const runner = failing('fetch', { stderr: OBJECT_BUSY }, () => ++fetches > 0)
    const err = thrownBy(() => fetchRef(env.authority, REF, { cwd: reader, runner }))
    expect(err).toBeInstanceOf(GitFailed)
    expect((err as GitFailed).stderr).toContain('Permission denied')
    expect(fetches).toBe(6)
  })

  test('retries while another process holds the local ref lock', async () => {
    const sha = commit()
    casCreate(env.authority, REF, sha, at(env.worker))
    const reader = env.reader('locked')
    const held = await holdRefLock(reader, REF)
    try {
      expect(fetchRef(env.authority, REF, at(reader)).sha).toBe(sha)
    } finally {
      held.release()
    }
  })
})

describe('fetchNamespace', () => {
  test('lists every ref under the prefix', () => {
    const a = commit()
    const b = commit({ holder: 'b' })
    casCreate(env.authority, REF, a, at(env.worker))
    casCreate(env.authority, 'refs/locks/other', b, at(env.worker))
    casCreate(env.authority, 'refs/elsewhere/x', b, at(env.worker))
    expect(fetchNamespace(env.authority, 'refs/locks', at(env.reader('r')))).toEqual({
      [REF]: a,
      'refs/locks/other': b,
    })
  })

  test('lists only refs under the prefix, not a ref at the prefix itself', () => {
    const a = commit()
    casCreate(env.authority, 'refs/locks/b', a, at(env.worker))
    casCreate(env.authority, 'refs/locks/bc', a, at(env.worker))
    expect(fetchNamespace(env.authority, 'refs/locks/b', at(env.worker))).toEqual({})
  })

  test('ignores a trailing slash on the prefix', () => {
    const a = commit()
    casCreate(env.authority, REF, a, at(env.worker))
    expect(fetchNamespace(env.authority, 'refs/locks/', at(env.worker))).toEqual({ [REF]: a })
  })

  test('an empty prefix is an empty success', () => {
    expect(fetchNamespace(env.authority, 'refs/locks', at(env.worker))).toEqual({})
  })

  test('prunes local refs the authority deleted', () => {
    const a = commit()
    casCreate(env.authority, REF, a, at(env.worker))
    const reader = env.reader('r')
    fetchNamespace(env.authority, 'refs/locks', at(reader))
    env.authorityGit.rawChecked(['update-ref', '-d', REF])
    expect(fetchNamespace(env.authority, 'refs/locks', at(reader))).toEqual({})
  })

  test('retries when another process deletes a local ref during the fetch', () => {
    const s1 = commit({ n: 1 })
    casCreate(env.authority, REF, s1, at(env.worker))
    const reader = env.reader('deleted-ns')
    fetchNamespace(env.authority, 'refs/locks', at(reader))
    const s2 = commit({ n: 2 }, s1)
    casReplace(env.authority, REF, s1, s2, at(env.worker))
    // The hook runs in the authority, with GIT_DIR set to it.
    const gitDir = join(reader, '.git').replaceAll('\\', '/')
    const race = raceTheFetch(reader, `git --git-dir='${gitDir}' update-ref -d ${REF}`)
    expect(fetchNamespace(env.authority, 'refs/locks', race.opts)).toEqual({ [REF]: s2 })
    expect(race.raced()).toBe(true)
  })

  test('retries while another process holds a local ref lock', async () => {
    const sha = commit()
    casCreate(env.authority, REF, sha, at(env.worker))
    const reader = env.reader('locked-ns')
    const held = await holdRefLock(reader, REF)
    try {
      expect(fetchNamespace(env.authority, 'refs/locks', at(reader))[REF]).toBe(sha)
    } finally {
      held.release()
    }
  })
})

test('every error the operations throw is a RefLeaseError', () => {
  expect(thrownBy(() => fetchRef(env.authority, REF, at(env.worker)))).toBeInstanceOf(RefLeaseError)
})
