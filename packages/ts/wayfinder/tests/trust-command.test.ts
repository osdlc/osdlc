/**
 * `way trust`: cli-tool's shared `trust` command over wayfinder's store and
 * the user file's policy. HOME is a throwaway directory in every case, so no
 * test grants trust on the developer's machine.
 */

import { afterAll, describe, expect, test } from 'vitest'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { resolveTrustRoot, trustStore } from '@osdlc/trust-repo'
import { makeGitFixture } from '@osdlc/typed-git/testing'

import { appTrustStore } from '../src/trust-store.ts'
import { runWay, wayApp } from './app-support.ts'
import { CONFIG_HOME, STATE_HOME, fixtureRoot, removeRoot } from './support.ts'

const roots: string[] = []
afterAll(async () => {
  await Promise.all(roots.map(removeRoot))
})

async function root(): Promise<string> {
  const dir = await fixtureRoot({})
  roots.push(dir)
  return dir
}

/** Write a user-layer trust policy at `home`. */
async function userTrust(home: string, trust: Record<string, unknown>): Promise<void> {
  await mkdir(join(home, CONFIG_HOME, 'wayfinder'), { recursive: true })
  await writeFile(join(home, CONFIG_HOME, 'wayfinder', 'config.json'), JSON.stringify({ trust }))
}

async function setup() {
  const dir = await root()
  const home = await root()
  return {
    dir,
    home,
    key: await resolveTrustRoot(dir),
    store: appTrustStore({ env: {}, home }),
    run: (argv: string[], at: string = dir) => runWay(argv, { cwd: at, home }),
  }
}

describe('way trust', () => {
  test('grants, names the root it keyed on, and says when it was already trusted', async () => {
    const s = await setup()
    const first = await s.run(['trust'])
    expect(first).toMatchObject({ exit: 0, out: `trusted ${s.key}\n` })
    expect(await s.store.list()).toEqual([s.key])
    expect((await s.run(['trust'])).out).toBe(`already trusted ${s.key}\n`)
  })

  test('the store is under the state home', async () => {
    const s = await setup()
    await s.run(['trust'])
    expect(s.store.dir()).toBe(join(s.home, STATE_HOME, 'wayfinder', 'trusted'))
  })

  test('--json answers { action, changed, roots } with what decided', async () => {
    const s = await setup()
    const ran = await s.run(['trust', '--json'])
    expect(ran.json()).toEqual({
      schemaVersion: 1,
      kind: 'trust',
      action: 'trust',
      changed: true,
      roots: [{ root: s.key, trusted: true, by: 'marker' }],
    })
  })

  test('-C names the repository', async () => {
    const s = await setup()
    const elsewhere = await root()
    expect((await s.run(['trust', '-C', s.dir], elsewhere)).exit).toBe(0)
    expect(await s.store.list()).toEqual([s.key])
  })

  test('a project config that will not parse fails the grant, writing nothing', async () => {
    const s = await setup()
    await writeFile(join(s.dir, 'wayfinder.config.json'), '{ not json')
    const ran = await s.run(['trust'])
    expect(ran.exit).toBe(1)
    expect(ran.err).toContain('invalid JSON')
    expect(await s.store.list()).toEqual([])
  })
})

describe('way trust --untrust', () => {
  test('removes the grant', async () => {
    const s = await setup()
    await s.store.trust(s.dir)
    expect(await s.run(['trust', '--untrust'])).toMatchObject({
      exit: 0,
      out: `untrusted ${s.key}\n`,
    })
    expect(await s.store.list()).toEqual([])
  })

  test('exits 1 when there was nothing to remove, still answering under --json', async () => {
    const s = await setup()
    const ran = await s.run(['trust', '--untrust', '--json'])
    expect(ran.exit).toBe(1)
    expect(ran.json()).toMatchObject({ action: 'untrust', changed: false })
    expect(ran.err).toContain(`not trusted: ${s.key}`)
  })

  test('removes the grant of a repository whose directory is gone', async () => {
    const s = await setup()
    const gone = join(s.dir, 'gone')
    await mkdir(join(gone, '.git'), { recursive: true })
    await s.run(['trust', '-C', gone])
    await s.run(['trust', '--scope', 'mise', '-C', gone])
    const grants = async () => (await s.run(['trust', '--list'])).out
    expect(await grants()).toContain('mise')
    await rm(gone, { recursive: true })
    const ran = await s.run(['trust', '--untrust', '-C', gone])
    expect(ran.exit).toBe(0)
    expect((await s.run(['trust', '--untrust-all', '-C', gone])).exit).toBe(0)
    expect(await grants()).not.toContain(gone)
    // Nothing left to remove: a directory that does not exist is the error again.
    for (const mode of ['--untrust', '--untrust-all']) {
      const typo = await s.run(['trust', mode, '-C', gone])
      expect(typo.exit).toBe(1)
      expect(typo.err).toContain('no such directory')
    }
    expect((await s.run(['trust', '-C', gone])).exit).toBe(1)
  })

  test('removes the grant although the project config will not parse', async () => {
    const s = await setup()
    await s.run(['trust'])
    await writeFile(join(s.dir, 'wayfinder.config.json'), '{ nope')
    const ran = await s.run(['trust', '--untrust'])
    expect(ran.exit).toBe(0)
    expect(await s.store.list()).toEqual([])
  })

  test('a removal names the user rule that still trusts, with the directory gone or the project config broken', async () => {
    const s = await setup()
    await userTrust(s.home, { paths: [`${s.key}/**`] })
    // A root is stored with `/` on Windows too, which `join` would not give.
    const gone = `${s.key}/gone`
    await mkdir(join(gone, '.git'), { recursive: true })
    await s.run(['trust', '-C', gone])
    await rm(gone, { recursive: true })
    const still = { roots: [{ root: gone, trusted: true, by: 'path' }] }
    expect((await s.run(['trust', '--untrust', '--json', '-C', gone])).json()).toMatchObject(still)

    await mkdir(join(gone, '.git'), { recursive: true })
    await s.run(['trust', '-C', gone])
    await writeFile(join(gone, 'wayfinder.config.json'), '{ nope')
    expect((await s.run(['trust', '--untrust', '--json', '-C', gone])).json()).toMatchObject(still)
  })

  test('a user config that will not parse does not stop a removal, which says so', async () => {
    const s = await setup()
    await s.run(['trust'])
    await mkdir(join(s.home, CONFIG_HOME, 'wayfinder'), { recursive: true })
    await writeFile(join(s.home, CONFIG_HOME, 'wayfinder', 'config.json'), '{ nope')
    const ran = await s.run(['trust', '--untrust'])
    expect(ran.exit).toBe(0)
    expect(ran.err).toContain('its trust rules were not checked')
    expect(await s.store.list()).toEqual([])
  })

  test('notes when the owner policy still trusts the root', async () => {
    const base = await root()
    const repo = makeGitFixture({ dir: join(base, 'repo') })
    repo.git.remoteAdd('origin', 'https://github.com/AcmeOwner/dev.git')
    const home = await root()
    await userTrust(home, { owners: ['acmeowner'] })
    await runWay(['trust'], { cwd: repo.dir, home })
    const ran = await runWay(['trust', '--untrust'], { cwd: repo.dir, home })
    expect(ran.exit).toBe(0)
    expect(ran.err).toContain("is still trusted by owner ('acmeowner')")
  })
})

describe('way trust --show', () => {
  test('reports either answer and exits 0', async () => {
    const s = await setup()
    expect((await s.run(['trust', '--show'])).out).toBe(`not trusted ${s.key}\n`)
    await s.store.trust(s.dir)
    expect((await s.run(['trust', '--show'])).out).toBe(`trusted ${s.key} (by marker)\n`)
  })

  test('a trust.paths policy trusts with no marker, and a marker wins once there is one', async () => {
    const s = await setup()
    await userTrust(s.home, { paths: [s.dir] })
    const policy = await s.run(['trust', '--show', '--json'])
    expect(policy.json()).toMatchObject({ roots: [{ trusted: true, by: 'path', rule: s.dir }] })
    expect((await s.run(['trust', '--show'])).out).toBe(`trusted ${s.key} (by path '${s.dir}')\n`)
    await s.store.trust(s.dir)
    const marker = await s.run(['trust', '--show', '--json'])
    expect(marker.json()).toMatchObject({ roots: [{ trusted: true, by: 'marker' }] })
  })

  test('a trust.owners policy covers a root by its origin owner', async () => {
    const base = await root()
    const repo = makeGitFixture({ dir: join(base, 'repo') })
    repo.git.remoteAdd('origin', 'https://github.com/AcmeOwner/dev.git')
    const home = await root()
    await userTrust(home, { owners: ['acmeowner'] })
    const ran = await runWay(['trust', '--show', '--json'], { cwd: repo.dir, home })
    expect(ran.json()).toMatchObject({
      roots: [{ trusted: true, by: 'owner', rule: 'acmeowner' }],
    })
  })
})

describe('way trust --scope', () => {
  test('grants one tool, which leaves the whole repository untrusted', async () => {
    const s = await setup()
    const ran = await s.run(['trust', '--scope', 'mise', '--json'])
    expect(ran.json()).toMatchObject({
      changed: true,
      roots: [{ root: s.key, trusted: true, by: 'marker', scope: 'mise' }],
    })
    expect(await s.store.isTrusted(s.dir, 'mise')).toBe(true)
    expect(await s.store.isTrusted(s.dir)).toBe(false)
    expect((await s.run(['trust', '--show', '--scope', 'mise'])).out).toBe(
      `trusted ${s.key} (mise) (by marker)\n`,
    )
    expect((await s.run(['trust', '--scope', 'just'])).out).toBe(`trusted ${s.key} (just)\n`)
  })

  test('trust.tools.<tool> trusts that tool alone, with no marker', async () => {
    const s = await setup()
    await userTrust(s.home, { tools: { just: { paths: [s.dir] } } })
    const just = await s.run(['trust', '--show', '--scope', 'just', '--json'])
    expect(just.json()).toMatchObject({
      roots: [{ trusted: true, by: 'path', rule: s.dir, scope: 'just' }],
    })
    const mise = await s.run(['trust', '--show', '--scope', 'mise', '--json'])
    expect(mise.json()).toMatchObject({ roots: [{ trusted: false, by: null, scope: 'mise' }] })
  })

  test('--untrust --scope removes that scope only', async () => {
    const s = await setup()
    await s.store.trust(s.dir)
    await s.store.trust(s.dir, 'mise')
    expect((await s.run(['trust', '--untrust', '--scope', 'mise'])).exit).toBe(0)
    expect(await s.store.isTrusted(s.dir)).toBe(true)
    expect((await s.store.listGrants()).map((g) => g.scope)).toEqual(['*'])
    // None left for mise: the whole repository's grant is what trusts it.
    const again = await s.run(['trust', '--untrust', '--scope', 'mise'])
    expect(again.exit).toBe(1)
    expect(again.err).toContain(
      `${s.key} (mise) has no grant to remove; the whole repository is trusted`,
    )
  })

  test("'*' and an empty scope are usage errors", async () => {
    const s = await setup()
    expect((await s.run(['trust', '--scope', '*'])).exit).toBe(2)
    expect((await s.run(['trust', '--scope', ''])).exit).toBe(2)
    expect(await s.store.listGrants()).toEqual([])
  })
})

describe('way trust --list and --untrust-all', () => {
  test('--list prints every grant, scopes named', async () => {
    const s = await setup()
    expect((await s.run(['trust', '--list'])).out).toBe('')
    await s.store.trust(s.dir)
    await s.store.trust(s.dir, 'mise')
    expect((await s.run(['trust', '--list'])).out).toBe(`${s.key}\n${s.key} (mise)\n`)
  })

  test('--list needs no config, so a broken project file does not break it', async () => {
    const s = await setup()
    await writeFile(join(s.dir, 'wayfinder.config.json'), '{ nope')
    expect((await s.run(['trust', '--list'])).exit).toBe(0)
  })

  test('--untrust-all removes every grant of the root', async () => {
    const s = await setup()
    await s.store.trust(s.dir)
    await s.store.trust(s.dir, 'just')
    const ran = await s.run(['trust', '--untrust-all', '--json'])
    expect(ran.exit).toBe(0)
    expect(ran.json()).toMatchObject({ action: 'untrust-all', changed: true })
    expect(await s.store.listGrants()).toEqual([])
    expect((await s.run(['trust', '--untrust-all'])).exit).toBe(1)
  })

  test('two modes together are a usage error', async () => {
    const s = await setup()
    expect((await s.run(['trust', '--show', '--list'])).exit).toBe(2)
  })
})

describe('way trust in a linked worktree', () => {
  async function worktrees() {
    const base = await root()
    const home = await root()
    const repo = makeGitFixture({ dir: join(base, 'main') })
    repo.commit('first', { 'a.txt': 'a' })
    const worktree = join(base, 'wt')
    repo.git.worktreeAdd(worktree, { branch: 'other' })
    return {
      base,
      worktree,
      main: await resolveTrustRoot(repo.dir),
      key: await resolveTrustRoot(worktree),
      home,
      store: appTrustStore({ env: {}, home }),
      run: (argv: string[], at: string) => runWay(argv, { cwd: at, home }),
    }
  }

  test('shares the trust of its main checkout', async () => {
    const s = await worktrees()
    expect((await s.run(['trust', '--show'], s.worktree)).out).toBe(`not trusted ${s.key}\n`)
    await s.run(['trust'], s.main)
    expect((await s.run(['trust', '--show'], s.worktree)).out).toContain(`trusted ${s.key}`)
    expect((await s.run(['trust'], s.worktree)).out).toBe(`already trusted ${s.main}\n`)
  })

  test('a grant and its removal there are the main checkout’s, and name it', async () => {
    const s = await worktrees()
    expect((await s.run(['trust'], s.worktree)).out).toBe(`trusted ${s.main}\n`)
    expect(await s.store.list()).toEqual([s.main])
    expect((await s.run(['trust', '--untrust'], s.worktree)).out).toBe(`untrusted ${s.main}\n`)
    expect((await s.run(['trust', '--show'], s.main)).out).toBe(`not trusted ${s.main}\n`)
    expect(await s.run(['trust', '--untrust'], s.worktree)).toMatchObject({ exit: 1 })
  })

  test('--untrust names the worktree when a rule still trusts it', async () => {
    const s = await worktrees()
    await userTrust(s.home, { paths: [s.key] })
    await s.store.trust(s.main)
    const ran = await s.run(['trust', '--untrust'], s.worktree)
    expect(ran.exit).toBe(0)
    expect(ran.err).toContain(`${s.key} is still trusted by path`)
  })

  test('--untrust says so when a rule still trusts the main checkout', async () => {
    const s = await worktrees()
    await userTrust(s.home, { paths: [s.main] })
    await s.store.trust(s.main)
    const ran = await s.run(['trust', '--untrust', '--json'], s.worktree)
    expect(ran.json()).toMatchObject({
      changed: true,
      roots: [{ root: s.main, trusted: true, by: 'path', rule: s.main }],
    })
    expect(ran.err).toContain(`${s.main} is still trusted by path`)
  })

  test('--untrust --scope ends one tool’s trust in the main checkout', async () => {
    const s = await worktrees()
    await s.store.trust(s.main, 'just')
    const untrust = ['trust', '--untrust', '--scope', 'just']
    expect((await s.run(untrust, s.worktree)).out).toBe(`untrusted ${s.main} (just)\n`)
    expect(await s.store.listGrants()).toEqual([])
    await s.store.trust(s.main)
    await s.store.trust(s.main, 'just')
    expect((await s.run(untrust, s.worktree)).err).toContain('the whole repository is trusted')
    expect(await s.store.isTrusted(s.main)).toBe(true)
  })

  test('a grant from before sharing stays until it is removed in that worktree', async () => {
    const s = await worktrees()
    const { dir } = s.store
    await trustStore({ tool: 'wayfinder', dir: dir() }).trust(s.worktree)
    await s.store.trust(s.main)
    await s.run(['trust', '--untrust'], s.main)
    expect(await s.store.list()).toEqual([s.key])
    await s.store.trust(s.main)
    expect((await s.run(['trust', '--untrust'], s.worktree)).exit).toBe(0)
    expect(await s.store.list()).toEqual([])
  })

  test('--untrust-all leaves and does not report another repository', async () => {
    const s = await worktrees()
    await s.store.trust(s.main)
    await s.store.trust(s.base)
    const ran = await s.run(['trust', '--untrust-all'], s.worktree)
    expect(ran.out).toBe(`untrusted ${s.main}\n`)
    expect(await s.store.list()).toEqual([await resolveTrustRoot(s.base)])
  })

  test('--untrust-all names the folder each grant was for', async () => {
    const s = await worktrees()
    await s.store.trust(s.main)
    await s.store.trust(s.main, 'just')
    const ran = await s.run(['trust', '--untrust-all'], s.worktree)
    expect(ran.out).toBe(`untrusted ${s.main}\nuntrusted ${s.main} (just)\n`)
    expect(await s.store.listGrants()).toEqual([])
  })

  test('a folder that only claims to be a worktree is not trusted', async () => {
    const s = await worktrees()
    await s.store.trust(s.main)
    const folder = join(s.base, 'claims')
    await mkdir(folder)
    await writeFile(join(folder, '.git'), await readFile(join(s.worktree, '.git'), 'utf-8'))
    expect((await s.run(['trust', '--show', '-C', folder], s.base)).out).toMatch(/^not trusted /)
  })
})

describe('way trust over the adapters', () => {
  test('a grant is refused over MCP and HTTP; show, list and untrust are open', async () => {
    const s = await setup()
    const app = wayApp()
    const ctx = { cwd: s.dir, env: { HOME: s.home } }
    for (const surface of ['mcp', 'http'] as const) {
      expect(await app.call(['trust'], {}, ctx, { surface })).toMatchObject({
        status: 'refused',
        reason: 'cli-only',
      })
      expect(await app.call(['trust'], { scope: 'mise' }, ctx, { surface })).toMatchObject({
        status: 'refused',
      })
    }
    expect(await s.store.listGrants()).toEqual([])
    expect(await app.call(['trust'], { show: true }, ctx, { surface: 'mcp' })).toMatchObject({
      status: 'ok',
    })
  })
})
