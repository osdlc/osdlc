/**
 * Per-tool trust: a grant for one runner lets that runner run while the rest
 * stay withheld, a runner a tool manager wraps needs the manager trusted too,
 * and a revoke withholds it again. `env` has no PATH, so no tool is found and
 * nothing runs; `skippedForExec` says what the gate decided.
 */

import { join } from 'node:path'

import { afterAll, describe, expect, test } from 'vitest'

import type { Catalog } from '@osdlc/system-model/detect'

import { CONFIG_ENV_VAR } from '../src/app.ts'
import { mergeCatalogs } from '../src/catalog.ts'
import { createSession, type Session } from '../src/core/session.ts'
import { withheldLabel } from '../src/vocabulary.ts'
import { captureIo } from '@osdlc/cli-tool'
import { makeGitFixture } from '@osdlc/typed-git/testing'

import { main } from '../src/cli.ts'
import { fixtureRoot, homeBeside, removeRoot } from './support.ts'

const roots: string[] = []
afterAll(async () => {
  await Promise.all(roots.map(removeRoot))
})

async function root(files: Record<string, string>): Promise<string> {
  const dir = await fixtureRoot(files)
  roots.push(dir)
  return dir
}

/** mise as a runner and a tool manager, and moon, which mise wraps. */
const MISE_AND_MOON = {
  'mise.toml': '[tasks.hello]\nrun = "echo hi"\n',
  '.moon/workspace.yml': 'projects: {}\n',
}

function withheld(catalog: Catalog): string[] {
  return catalog.reports.filter((r) => r.skippedForExec).map((r) => r.runner)
}

async function open(
  dir: string,
  home = homeBeside(dir),
  env: Record<string, string> = {},
): Promise<Session> {
  return createSession({ dir, cwd: dir, env, home })
}

describe('per-tool trust', () => {
  test('with no grant, each exec runner is withheld and names the scopes it needs', async () => {
    const dir = await root(MISE_AND_MOON)
    const session = await open(dir)
    const snap = await session.catalog()
    expect(withheld(snap.catalog).sort()).toEqual(['mise', 'moon'])
    const moon = session.unknowns(snap).find((u) => u.kind === 'withheld' && u.runner === 'moon')
    expect(moon).toEqual({
      kind: 'withheld',
      runner: 'moon',
      reason: 'untrusted',
      missing: ['moon', 'mise'],
      label: withheldLabel('untrusted'),
    })
    expect(session.settings().trustedTools).toEqual([])
  })

  test('a grant in the main checkout lets runners run in its worktree, until it is removed there', async () => {
    const base = await root({})
    const repo = makeGitFixture({ dir: join(base, 'main') })
    repo.commit('first', MISE_AND_MOON)
    const worktree = join(base, 'wt')
    repo.git.worktreeAdd(worktree, { branch: 'other' })
    const home = homeBeside(base)
    const runnersWithheld = async () =>
      withheld((await (await open(worktree, home)).catalog()).catalog).sort()

    expect(await runnersWithheld()).toEqual(['mise', 'moon'])
    await (await open(repo.dir, home)).grantTrust('mise')
    expect(await runnersWithheld()).toEqual(['moon'])
    expect(await (await open(worktree, home)).revokeTrust('mise')).toEqual({ changed: true })
    expect(await runnersWithheld()).toEqual(['mise', 'moon'])
    await (await open(repo.dir, home)).grantTrust()
    expect(await runnersWithheld()).toEqual([])
    expect(await (await open(worktree, home)).revokeTrust()).toEqual({ changed: true })
    expect((await open(repo.dir, home)).gate.trusted).toBe(false)
  })

  test('a repository-wide grant lets every runner run', async () => {
    const dir = await root(MISE_AND_MOON)
    const session = await open(dir)
    await session.grantTrust()
    const snap = await session.catalog()
    expect(withheld(snap.catalog)).toEqual([])
    expect(session.missingScopes('moon')).toBeUndefined()
    expect(session.unknowns(snap).filter((u) => u.kind === 'withheld')).toEqual([])
  })

  test('with a tool grant, progress names every runner once, before the first report', async () => {
    const dir = await root(MISE_AND_MOON)
    const session = await open(dir)
    await session.grantTrust('mise')
    const events: string[] = []
    const snap = await session.catalog({
      progress: {
        onRunners: (runners) => events.push(`runners ${[...runners].sort().join(',')}`),
        onRunner: (report) => events.push(`report ${report.runner}`),
      },
    })
    const ids = snap.catalog.reports.map((r) => r.runner).sort()
    expect(events[0]).toBe(`runners ${ids.join(',')}`)
    expect(events.slice(1).sort()).toEqual(ids.map((id) => `report ${id}`))
  })

  test('a tool-only grant lets that runner run and keeps the others withheld', async () => {
    const dir = await root(MISE_AND_MOON)
    const session = await open(dir)
    expect(await session.grantTrust('mise')).toEqual({ changed: true })
    // The repository as a whole is still not trusted.
    expect(session.gate.allowExec).toBe(false)
    const snap = await session.catalog()
    expect(withheld(snap.catalog)).toEqual(['moon'])
    const moon = session.unknowns(snap).find((u) => u.kind === 'withheld')
    expect(moon).toMatchObject({
      runner: 'moon',
      reason: 'tool-untrusted',
      missing: ['moon'],
      label: 'withheld: moon is not trusted',
    })
    expect(session.settings().trustedTools).toEqual(['mise'])

    // The grant lasts: a new session reads it from the store.
    const again = await open(dir)
    expect(withheld((await again.catalog()).catalog)).toEqual(['moon'])
  })

  test('a runner a tool manager wraps needs the manager granted too', async () => {
    const dir = await root(MISE_AND_MOON)
    const session = await open(dir)
    await session.grantTrust('moon')
    const first = await session.catalog()
    expect(withheld(first.catalog).sort()).toEqual(['mise', 'moon'])
    const moon = session.unknowns(first).find((u) => u.kind === 'withheld' && u.runner === 'moon')
    expect(moon).toMatchObject({ missing: ['mise'], label: 'withheld: mise is not trusted' })

    await session.grantTrust('mise')
    expect(withheld((await session.catalog()).catalog)).toEqual([])
  })

  test('without a wrapping tool manager, the runner alone is enough', async () => {
    const dir = await root({ '.moon/workspace.yml': 'projects: {}\n' })
    const session = await open(dir)
    await session.grantTrust('moon')
    expect(withheld((await session.catalog()).catalog)).toEqual([])
  })

  test('a revoke withholds the runner again on the next probe', async () => {
    const dir = await root(MISE_AND_MOON)
    const session = await open(dir)
    await session.grantTrust('mise')
    expect(withheld((await session.catalog()).catalog)).toEqual(['moon'])
    expect(await session.revokeTrust('mise')).toEqual({ changed: true })
    expect(await session.revokeTrust('mise')).toEqual({ changed: false })
    expect(withheld((await session.catalog()).catalog).sort()).toEqual(['mise', 'moon'])
    expect(session.settings().trustedTools).toEqual([])
  })

  test('trust.tools in the user config grants one tool with no marker', async () => {
    const dir = await root(MISE_AND_MOON)
    const user = await root({
      'config.json': JSON.stringify({ trust: { tools: { mise: { paths: [dir] } } } }),
    })
    const session = await open(dir, dir, { [CONFIG_ENV_VAR]: `${user}/config.json` })
    expect(withheld((await session.catalog()).catalog)).toEqual(['moon'])
    // Revoking the marker cannot undo a config rule.
    await session.revokeTrust('mise')
    expect(withheld((await session.catalog()).catalog)).toEqual(['moon'])
  })

  test('--cached keeps the split: a granted runner is read as granted', async () => {
    const dir = await root(MISE_AND_MOON)
    const session = await open(dir)
    await session.grantTrust('mise')
    await session.catalog()
    const stored = await session.catalog({ cached: true })
    expect(withheld(stored.catalog)).toEqual(['moon'])
  })

  test('the two halves of a split listing are as old as the older one', () => {
    const half = (generatedAt: string, runner: string) =>
      ({ generatedAt, reports: [{ runner }] }) as unknown as Catalog
    const old = '2026-01-01T00:00:00.000Z'
    const later = '2026-01-01T01:00:00.000Z'
    expect(mergeCatalogs(half(old, 'mise'), half(later, 'make'))).toMatchObject({
      generatedAt: old,
      reports: [{ runner: 'mise' }, { runner: 'make' }],
    })
    expect(mergeCatalogs(half(later, 'mise'), half(old, 'make')).generatedAt).toBe(old)
  })

  test('a granted runner that --exclude or --only leaves out is not collected, fresh or cached', async () => {
    const dir = await root(MISE_AND_MOON)
    await (await open(dir)).grantTrust('mise')
    // The grant probes and stores mise, so the cached reads below have an entry to find.
    await (await open(dir)).catalog()
    for (const flags of [{ exclude: ['mise'] }, { only: ['moon'] }]) {
      const session = await createSession({ dir, cwd: dir, env: {}, home: homeBeside(dir), flags })
      const fresh = await session.catalog()
      expect(fresh.catalog.reports.map((r) => r.runner)).not.toContain('mise')
      expect(withheld(fresh.catalog)).toEqual(['moon'])
      const cached = await session.catalog({ cached: true })
      expect(cached.catalog.reports.map((r) => r.runner)).not.toContain('mise')
      expect(withheld(cached.catalog)).toEqual(['moon'])
    }
  })

  test('a tool grant is refused when trust does not decide execution', async () => {
    const dir = await root(MISE_AND_MOON)
    const session = await createSession({
      dir,
      cwd: dir,
      env: {},
      home: dir,
      flags: { allowExec: false },
    })
    await expect(session.grantTrust('mise')).rejects.toMatchObject({ code: 'not-trustable' })
    const snap = await session.catalog()
    const unknown = session.unknowns(snap).find((u) => u.kind === 'withheld')
    expect(unknown).toMatchObject({ reason: 'exec-off' })
    expect(unknown).not.toHaveProperty('missing')
  })

  test('the reserved scope * is not a tool grant', async () => {
    const dir = await root(MISE_AND_MOON)
    const session = await open(dir)
    await expect(session.grantTrust('*')).rejects.toMatchObject({ code: 'bad-arguments' })
  })

  test('way trust --scope grants one tool, and way list --json shows the rest withheld', async () => {
    const dir = await root(MISE_AND_MOON)
    const way = async (argv: string[]) => {
      const io = captureIo()
      const code = await main(argv, {}, homeBeside(dir), io)
      return { code, out: io.out, err: io.err }
    }
    expect((await way(['trust', '--scope', 'mise', '-C', dir])).code).toBe(0)
    const listed = await way(['list', '--json', '-C', dir])
    const doc = JSON.parse(listed.out) as {
      unknowns: Array<{ kind: string; runner: string; missing?: string[]; label: string }>
      trustedTools: string[]
    }
    expect(doc.trustedTools).toEqual(['mise'])
    const withheldNow = doc.unknowns.filter((u) => u.kind === 'withheld')
    expect(withheldNow).toEqual([
      {
        kind: 'withheld',
        runner: 'moon',
        reason: 'tool-untrusted',
        missing: ['moon'],
        label: 'withheld: moon is not trusted',
      },
    ])
  })

  test('way list --json has no trusted tools before a tool grant', async () => {
    const dir = await root(MISE_AND_MOON)
    const io = captureIo()
    expect(await main(['list', '--json', '-C', dir], {}, dir, io)).toBe(0)
    expect((JSON.parse(io.out) as { trustedTools: string[] }).trustedTools).toEqual([])
  })
})
