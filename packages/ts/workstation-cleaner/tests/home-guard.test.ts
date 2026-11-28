import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

import {
  BUILT_IN_PLUGINS,
  clean,
  inspect,
  outsideHomeNote,
  plan,
  pluginKit,
  survey,
  type Candidate,
  type Plugin,
  type RunCtx,
} from '../src/index.ts'
import { accountHome, isAccountHome } from '../src/helpers.ts'
import { settingsIssues } from '../src/settings.ts'

import { plain } from './plain.ts'

const tempDir = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'wc-home-guard-')))

/** A plugin that reads state outside home, and records every hook it is asked. */
function outside(name = 'daemon'): Plugin & { asked: string[] } {
  const asked: string[] = []
  const c: Candidate = {
    id: `thing:${name}`,
    kind: 'thing',
    ref: name,
    owner: name,
    why: 'unused',
    evidence: { v: 1 },
  }
  return {
    name,
    readsOutsideHome: true,
    asked,
    detect: () => (asked.push('detect'), true),
    scope: () => (asked.push('scope'), []),
    discover: () => (asked.push('discover'), [c]),
    object: () => (asked.push('object'), []),
    prepare: () => void asked.push('prepare'),
    delete: () => (asked.push('delete'), 'removed'),
    deleted: () => void asked.push('deleted'),
  }
}

/** A plugin that stays in home: it proposes one ref and deletes it. */
const local = (): Plugin => ({
  name: 'local',
  detect: () => true,
  discover: () => [
    { id: 'thing:local', kind: 'thing', ref: 'local', owner: 'local', why: 'old', evidence: {} },
  ],
  delete: () => 'removed',
})

/** A run in a throwaway home, against an account home elsewhere. */
const fakeHome = (over: Partial<RunCtx> = {}): RunCtx => ({
  cwd: '/',
  targets: [],
  allow: [],
  home: tempDir(),
  accountHome: tempDir(),
  ...over,
})

describe('a plugin that reads state outside home', () => {
  test('is left out with a note, and none of its hooks run, when the home is not the account’s', async () => {
    const p = outside()
    const s = await survey([local(), p], fakeHome())
    expect(s.plugins.map((q) => q.name)).toEqual(['local'])
    expect(s.notes).toEqual({ daemon: outsideHomeNote() })
    expect(s.guarded).toEqual(['daemon'])
    expect(s.candidates.map((c) => c.id)).toEqual(['thing:local'])
    expect(s.warnings).toEqual([])
    expect(p.asked).toEqual([])
  })

  test('the note says why, and whether it still refuses offline', () => {
    expect(outsideHomeNote()).toBe(
      'skipped: HOME is not your real home, and this plugin reads state outside it',
    )
    expect(outsideHomeNote({ found: false })).toBe(
      'skipped: your real home could not be found, and this plugin reads state outside it',
    )
    expect(outsideHomeNote({ offline: true })).toBe(
      'skipped: HOME is not your real home, and this plugin reads state outside it; it still refuses what it can tell without reading outside it',
    )
  })

  test('runs when outsideHome names it', async () => {
    const p = outside()
    const s = await survey([p], fakeHome({ outsideHome: ['daemon'] }))
    expect(s.plugins.map((q) => q.name)).toEqual(['daemon'])
    expect(s.notes).toEqual({})
    expect(p.asked).toEqual(['detect', 'scope', 'discover', 'object'])
  })

  test('outsideHome naming another plugin does not run it', async () => {
    const p = outside()
    const s = await survey([p], fakeHome({ outsideHome: ['other'] }))
    expect(s.plugins).toEqual([])
    expect(p.asked).toEqual([])
  })

  test('runs in the account’s home, reached through a link', async () => {
    const real = tempDir()
    const link = join(tempDir(), 'home')
    symlinkSync(real, link)
    const p = outside()
    const s = await survey([p], fakeHome({ home: link, accountHome: real }))
    expect(s.plugins.map((q) => q.name)).toEqual(['daemon'])
    expect(s.notes).toEqual({})
  })

  test('an account home that is not known counts as another home', async () => {
    const home = tempDir()
    const p = outside()
    const s = await survey([p], fakeHome({ home, accountHome: null }))
    expect(s.plugins).toEqual([])
    expect(s.notes.daemon).toBe(outsideHomeNote({ found: false }))
  })

  test('a plugin without the flag runs in any home', async () => {
    const s = await survey([local()], fakeHome())
    expect(s.plugins.map((q) => q.name)).toEqual(['local'])
    expect(s.notes).toEqual({})
  })

  test('inspect lists it not detected, with the note, and asks it nothing', async () => {
    const p = outside()
    const found = await inspect([p], fakeHome())
    expect(found.plugins).toEqual([
      {
        name: 'daemon',
        detected: false,
        guarded: true,
        note: outsideHomeNote(),
        roots: [],
        selfRoots: [],
      },
    ])
    expect(p.asked).toEqual([])
  })

  test('the advice for a skipped plugin names the config key first, and a --plugin list of this run with it', async () => {
    // Two plugins are guarded: the list for one names the run's others, not the other guarded one.
    const s = await survey([local(), outside('daemon'), outside('agent')], fakeHome())
    const flags = (name: string): Array<string | undefined> =>
      (s.noteExplain[name]?.todo ?? []).map((t) => t.flag)
    expect(flags('daemon')).toEqual(['plugins.daemon.outsideHome: true', '--plugin local,daemon'])
    expect(flags('agent')).toEqual(['plugins.agent.outsideHome: true', '--plugin local,agent'])
  })

  test('a plugin the config disables is listed as skipped before the home is looked at', async () => {
    const p = outside()
    const found = await inspect([p], fakeHome(), { skip: () => true })
    expect(found.plugins[0]).toMatchObject({ detected: false, skipped: true })
    expect(found.plugins[0]?.note).toBeUndefined()
  })

  test('clean with the same plugins never calls its prepare, delete or deleted', async () => {
    const p = outside()
    const ctx = fakeHome()
    const s = await survey([local(), p], ctx)
    const receipt = await clean(plan(s, { select: ['thing:local'] }), [local(), p], ctx)
    expect(receipt.steps.map((x) => [x.id, x.result])).toEqual([['thing:local', 'ok']])
    expect(receipt.steps[0]?.preparedBy).not.toContain('daemon')
    expect(p.asked).toEqual([])
  })
})

describe('objectOffline', () => {
  /** `outside()` refusing the local candidate offline, as orca refuses worktrees under its workspaces folder. */
  const refusing = (): Plugin & { asked: string[] } => {
    const p = outside()
    return {
      ...p,
      objectOffline: (all) => (
        p.asked.push('objectOffline'),
        all
          .filter((c) => c.owner === 'local')
          .map((c) => ({
            by: 'daemon',
            candidate: c.id,
            level: 'refuse' as const,
            code: 'daemon-unreachable',
            reason: 'not asked',
          }))
      ),
    }
  }

  test('is asked in place of object when the plugin is left out, and its refusals stand', async () => {
    const p = refusing()
    const s = await survey([local(), p], fakeHome())
    expect(s.notes.daemon).toBe(outsideHomeNote({ offline: true }))
    expect(s.objections).toEqual([
      expect.objectContaining({
        by: 'daemon',
        candidate: 'thing:local',
        code: 'daemon-unreachable',
      }),
    ])
    expect(p.asked).toEqual(['objectOffline'])
    const receipt = await clean(plan(s), [local(), p], fakeHome(), { dryRun: true })
    expect(receipt.steps).toEqual([])
    expect(receipt.dropped).toEqual([])
  })

  test('is not asked when the plugin runs', async () => {
    const p = refusing()
    const s = await survey([local(), p], fakeHome({ outsideHome: ['daemon'] }))
    expect(s.objections).toEqual([])
    expect(p.asked).toEqual(['detect', 'scope', 'discover', 'object'])
  })

  test('one that throws refuses every candidate, as object does', async () => {
    const p: Plugin = {
      ...outside(),
      objectOffline: () => {
        throw new Error('broken')
      },
    }
    const s = await survey([local(), p], fakeHome())
    expect(s.objections).toEqual([
      expect.objectContaining({ by: 'daemon', candidate: 'thing:local', code: 'plugin-error' }),
    ])
    expect(s.warnings).toEqual(['daemon: objectOffline failed: broken'])
  })
})

describe('a plan made where the plugin ran, cleaned in a home that is not the account’s', () => {
  /** `outside()` noting the local candidate, as orca notes a worktree it manages. */
  const noting = (): Plugin & { asked: string[] } => {
    const p = outside()
    return {
      ...p,
      object: (all) => (
        p.asked.push('object'),
        all
          .filter((c) => c.owner === 'local')
          .map((c) => ({
            by: 'daemon',
            candidate: c.id,
            level: 'note' as const,
            code: 'daemon-managed',
            reason: 'managed',
          }))
      ),
    }
  }

  test('blocks what the plugin objected to and drops what it owns, saying why, and asks it nothing', async () => {
    const home = tempDir()
    const p = noting()
    const made = await survey([local(), p], fakeHome({ home, accountHome: home }))
    const planned = plan(made, { pick: ['thing:daemon'] })
    expect(planned.candidates.map((c) => c.id)).toEqual(['thing:local', 'thing:daemon'])
    p.asked.length = 0
    const receipt = await clean(planned, [local(), p], fakeHome({ home }))
    expect(receipt.steps).toEqual([])
    const skipped = `daemon was ${outsideHomeNote()}`
    for (const d of receipt.dropped) {
      expect(d.explain, d.id).toMatchObject({ title: expect.any(String) })
    }
    expect(plain(receipt.dropped)).toEqual([
      {
        id: 'thing:local',
        reason: 'blocked',
        detail: `daemon objected to it in the plan, and ${skipped}`,
      },
      { id: 'thing:daemon', reason: 'gone', detail: `its owner ${skipped}` },
    ])
    expect(p.asked).toEqual([])
  })

  test('with the plugin named to run, the plan runs as made', async () => {
    const home = tempDir()
    const p = noting()
    const planned = plan(await survey([local(), p], fakeHome({ home, accountHome: home })))
    const receipt = await clean(planned, [local(), p], fakeHome({ home, outsideHome: ['daemon'] }))
    expect(receipt.steps.map((x) => [x.id, x.result])).toEqual([
      ['thing:local', 'ok'],
      ['thing:daemon', 'ok'],
    ])
  })
})

describe('the shipped plugins', () => {
  test('orca, docker, ollama and toolchains read state outside home; the others do not', () => {
    const env = { PATH: '' }
    const flagged = BUILT_IN_PLUGINS.filter((d) => {
      const settings = d.settings.parse({}) as Record<string, unknown>
      const plugin = d.create({ settings, env, kit: pluginKit(d.name, { env }) })
      return plugin.readsOutsideHome === true
    }).map((d) => d.name)
    expect(flagged).toEqual(['orca', 'docker', 'ollama', 'toolchains'])
    const defined = BUILT_IN_PLUGINS.filter((d) => d.readsOutsideHome === true).map((d) => d.name)
    expect(defined).toEqual(flagged)
  })

  test('only those take the outsideHome setting', () => {
    expect(
      settingsIssues({ orca: { outsideHome: true }, toolchains: { outsideHome: false } }),
    ).toEqual([])
    expect(settingsIssues({ git: { outsideHome: true } })).toEqual([
      expect.stringContaining('plugins.git'),
    ])
    expect(settingsIssues({ docker: { outsideHome: 'yes' } })).toEqual([
      expect.stringContaining('plugins.docker.outsideHome'),
    ])
  })
})

describe('isAccountHome', () => {
  test('compares by real path, so a link to the home is the home', () => {
    const real = tempDir()
    const link = join(tempDir(), 'h')
    symlinkSync(real, link)
    expect(isAccountHome(link, real)).toBe(true)
    expect(isAccountHome(`${real}/`, real)).toBe(true)
    expect(isAccountHome(real, tempDir())).toBe(false)
  })

  test('a folder inside the home is not the home', () => {
    const real = tempDir()
    mkdirSync(join(real, 'sub'))
    expect(isAccountHome(join(real, 'sub'), real)).toBe(false)
  })

  test('null or an empty home is never the account’s', () => {
    expect(isAccountHome(tempDir(), null)).toBe(false)
    expect(isAccountHome('', tempDir())).toBe(false)
  })

  test('on Windows, case does not matter', () => {
    expect(isAccountHome('C:\\Users\\Me', 'c:\\users\\me', 'win32')).toBe(true)
    expect(isAccountHome('/Users/Me', '/users/me', 'linux')).toBe(false)
  })

  test('the account’s home comes from the password entry, not HOME or USERPROFILE', () => {
    const before = accountHome()
    const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
    const elsewhere = tempDir()
    try {
      process.env.HOME = elsewhere
      process.env.USERPROFILE = elsewhere
      expect(accountHome()).toBe(before)
      expect(accountHome()).not.toBe(elsewhere)
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })
})
