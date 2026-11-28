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
    expect(s.notes).toEqual({ daemon: outsideHomeNote('daemon') })
    expect(s.candidates.map((c) => c.id)).toEqual(['thing:local'])
    expect(s.warnings).toEqual([])
    expect(p.asked).toEqual([])
  })

  test('the note names the plugin and both ways to run it', () => {
    expect(outsideHomeNote('orca')).toBe(
      'skipped: HOME is not your real home, and this plugin reads state outside it; enable it with --plugin orca, or plugins.orca.enabled: true in the config',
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
    expect(s.notes.daemon).toBe(outsideHomeNote('daemon'))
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
        note: outsideHomeNote('daemon'),
        roots: [],
        selfRoots: [],
      },
    ])
    expect(p.asked).toEqual([])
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

describe('the shipped plugins', () => {
  test('orca, docker, ollama and toolchains read state outside home; the others do not', () => {
    const env = { PATH: '' }
    const flagged = BUILT_IN_PLUGINS.filter((d) => {
      const settings = d.settings.parse({}) as Record<string, unknown>
      const plugin = d.create({ settings, env, kit: pluginKit(d.name, { env }) })
      return plugin.readsOutsideHome === true
    }).map((d) => d.name)
    expect(flagged).toEqual(['orca', 'docker', 'ollama', 'toolchains'])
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
