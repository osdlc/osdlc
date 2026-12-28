/**
 * Tests for `src/placement.ts` through the store: a store inside the repository
 * it is asked about, and a linked worktree that shares its main checkout's grant.
 */

import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { runChecked, spawnRunner } from '@osdlc/command-seam'
import { makeGitFixture } from '@osdlc/typed-git/testing'
import { afterEach, describe, expect, test } from 'vitest'

import {
  policyExecGate,
  resolveExecGate,
  resolveTrustRoot,
  trustStore,
  TrustStoreInRepositoryError,
} from '../src/index.ts'

const dirs: string[] = []
function tmp(): string {
  const d = realpathSync.native(mkdtempSync(join(tmpdir(), 'trust-repo-place-')))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const windows = process.platform === 'win32'

describe('a store inside the repository', () => {
  function setup() {
    const base = tmp()
    const repo = join(base, 'repo')
    mkdirSync(repo)
    return { base, repo }
  }

  test('is refused by trust, and is no grant for isTrusted and the gate', async () => {
    const { repo } = setup()
    for (const dir of [join(repo, '.t'), join(repo, 'deep', 'new', 'trusted'), repo]) {
      const store = trustStore({ tool: 'tooly', dir })
      expect(await store.isTrusted(repo)).toBe(false)
      await expect(store.trust(repo)).rejects.toMatchObject({
        store: dir,
        root: await resolveTrustRoot(repo),
      })
      expect(await resolveExecGate(store, { root: repo, configured: true })).toMatchObject({
        allowExec: false,
        reason: 'untrusted',
      })
    }
  })

  test('is refused when XDG_STATE_HOME puts it there', async () => {
    const { base, repo } = setup()
    const store = trustStore({ tool: 'tooly', env: { XDG_STATE_HOME: repo }, home: base })
    await expect(store.trust(repo, 'just')).rejects.toThrow(TrustStoreInRepositoryError)
  })

  test('is allowed beside it, and for another repository', async () => {
    const { base, repo } = setup()
    const beside = trustStore({ tool: 'tooly', dir: join(base, 'repo-state') })
    await beside.trust(repo)
    expect(await beside.isTrusted(repo)).toBe(true)
    const inside = trustStore({ tool: 'tooly', dir: join(repo, '.t') })
    expect(await inside.isTrusted(join(base, 'other'))).toBe(false)
    expect(await inside.isTrusted({ repo: 'github.com/acme/api' })).toBe(false)
  })

  test('a path that only passes through the repository as text is allowed', async () => {
    const { base, repo } = setup()
    const store = trustStore({ tool: 'tooly', dir: `${repo}/../state` })
    expect(await store.isTrusted(repo)).toBe(false)
    expect((await store.trust(repo)).root).toBe(await resolveTrustRoot(repo))
    expect(base).not.toBe(repo)
  })

  test.skipIf(windows)('is found through links, into the repository and out of it', async () => {
    const { base, repo } = setup()
    mkdirSync(join(repo, 'state'))
    mkdirSync(join(base, 'away'))
    symlinkSync(join(repo, 'state'), join(base, 'link'))
    symlinkSync(join(base, 'away'), join(repo, 'out'))
    symlinkSync('repo/out', join(base, 'through'))
    for (const at of ['link', 'repo/out', 'through']) {
      const dir = join(base, at, 'trusted')
      const store = trustStore({ tool: 'tooly', dir })
      await expect(store.trust(repo)).rejects.toThrow(TrustStoreInRepositoryError)
    }
  })

  test('a per-run flag still answers, and untrust still cleans up', async () => {
    const { base, repo } = setup()
    const store = trustStore({ tool: 'tooly', dir: join(repo, '.t') })
    const args = { root: repo, configured: true, flag: true }
    const allowed = { allowExec: true, trusted: false, reason: 'allowed-by-flag' }
    expect(await resolveExecGate(store, args)).toMatchObject(allowed)
    expect(await policyExecGate(store, { paths: [], owners: [] }, args)).toMatchObject(allowed)

    // A grant made elsewhere and copied in with the repository.
    const outside = trustStore({ tool: 'tooly', dir: join(base, 'state') })
    await outside.trust(repo)
    cpSync(join(base, 'state'), join(repo, '.t'), { recursive: true })
    expect(await store.isTrusted(repo)).toBe(false)
    expect(await store.untrust(repo)).toBe(true)
    expect(await store.list()).toEqual([])
  })
})

describe('shareWorktrees', () => {
  function setup() {
    const base = tmp()
    const main = join(base, 'main')
    const worktree = join(base, 'wt')
    mkdirSync(main)
    const fixture = makeGitFixture({ dir: main })
    fixture.commit('a', { 'a.txt': 'a' })
    const git = (...args: string[]) => runChecked(spawnRunner('git'), args, { cwd: main })
    git('worktree', 'add', '-q', worktree)
    const options = { tool: 'tooly', dir: join(base, 'state') }
    return {
      base,
      main: fixture.dir,
      worktree,
      git,
      each: trustStore(options),
      shared: trustStore({ ...options, shareWorktrees: true }),
    }
  }

  test('is off by default: a worktree has its own grant', async () => {
    const { main, worktree, each } = setup()
    await each.trust(main)
    expect(await each.isTrusted(worktree)).toBe(false)
  })

  test('a registered worktree shares the grant, whole or per scope', async () => {
    const { main, worktree, shared } = setup()
    expect(await shared.isTrusted(worktree)).toBe(false)
    await shared.trust(main, 'just')
    expect(await shared.isTrusted(worktree, 'just')).toBe(true)
    expect(await shared.isTrusted(worktree, 'mise')).toBe(false)
    await shared.trust(main)
    const gate = await resolveExecGate(shared, { root: worktree, configured: true })
    expect(gate).toMatchObject({ allowExec: true, root: await resolveTrustRoot(worktree) })
  })

  test('a grant given in a worktree is the main checkout’s, and is removed from there', async () => {
    const { main, worktree, shared } = setup()
    const { root, marker } = await shared.trust(worktree)
    expect(root).toBe(await resolveTrustRoot(main))
    expect(marker).toBe(await shared.markerPath(main))
    expect(await shared.isTrusted(main)).toBe(true)
    expect(await shared.untrust(worktree)).toBe(true)
    expect(await shared.isTrusted(main)).toBe(false)
  })

  test('a grant from before the tool opted in still counts, and untrust removes both', async () => {
    const { main, worktree, each, shared } = setup()
    await each.trust(worktree)
    expect(await shared.isTrusted(worktree)).toBe(true)
    expect(await shared.isTrusted(main)).toBe(false)
    await shared.trust(main, 'just')
    expect(await shared.untrustAll(worktree)).toEqual(['*', 'just'])
    expect(await shared.listGrants()).toEqual([])
  })

  test('a relative registration counts', async () => {
    const { main, worktree, shared } = setup()
    // Git hides the file on Windows, and a hidden file cannot be opened to replace it.
    rmSync(join(worktree, '.git'))
    writeFileSync(join(worktree, '.git'), 'gitdir: ../main/.git/worktrees/wt\n')
    writeFileSync(join(main, '.git', 'worktrees', 'wt', 'gitdir'), '../../../../wt/.git\n')
    await shared.trust(main)
    expect(await shared.isTrusted(worktree)).toBe(true)
  })

  test('a folder that only claims to be a worktree shares nothing', async () => {
    const { base, main, worktree, shared } = setup()
    await shared.trust(main)
    const claim = readFileSync(join(worktree, '.git'), 'utf-8')
    const folder = join(base, 'claims')
    mkdirSync(folder)
    for (const text of [claim, `gitdir: ${join(main, '.git')}\n`, 'gitdir: \n', 'nonsense']) {
      writeFileSync(join(folder, '.git'), text)
      expect(await shared.isTrusted(folder), text).toBe(false)
    }
    // Its own fake registration does not name the main checkout as common folder.
    const fake = join(folder, 'x', '.git', 'worktrees', 'wt')
    mkdirSync(fake, { recursive: true })
    writeFileSync(join(fake, 'gitdir'), `${join(folder, '.git')}\n`)
    writeFileSync(join(fake, 'commondir'), `${join(main, '.git')}\n`)
    writeFileSync(join(folder, '.git'), `gitdir: ${fake}\n`)
    expect(await shared.isTrusted(folder)).toBe(false)
  })

  test.skipIf(windows)('a .git that is a link shares nothing', async () => {
    const { main, worktree, shared } = setup()
    await shared.trust(main)
    const inner = join(worktree, 'unpacked')
    mkdirSync(inner)
    symlinkSync('../.git', join(inner, '.git'))
    expect(await shared.isTrusted(inner)).toBe(false)
  })

  test('a removed worktree shares nothing', async () => {
    const { main, worktree, git, shared } = setup()
    const claim = readFileSync(join(worktree, '.git'), 'utf-8')
    await shared.trust(main)
    git('worktree', 'remove', worktree)
    mkdirSync(worktree)
    writeFileSync(join(worktree, '.git'), claim)
    expect(await shared.isTrusted(worktree)).toBe(false)
  })

  test('a store inside the worktree or the main checkout is refused', async () => {
    const { main, worktree } = setup()
    for (const dir of [join(worktree, '.t'), join(main, '.t')]) {
      const store = trustStore({ tool: 'tooly', dir, shareWorktrees: true })
      expect(await store.isTrusted(worktree)).toBe(false)
      await expect(store.trust(worktree)).rejects.toThrow(TrustStoreInRepositoryError)
    }
  })
})
