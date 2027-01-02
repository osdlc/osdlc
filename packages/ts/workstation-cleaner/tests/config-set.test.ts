/** `workstation-cleaner config set` and `config unset`: what they save, and what they refuse. */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { captureContext } from '@osdlc/cli-tool'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { main, type MainDeps } from '../src/cli.ts'
import { FIXTURE, FIXTURE_PLUGIN, nodeModules } from './fixtures/packages.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  vi.unstubAllEnvs()
  while (cleanups.length > 0) cleanups.pop()!()
})

/** A throwaway home with `~/dev`, and the command run in it, with no package installed but `packages`. */
function machine(config?: unknown, packages: MainDeps = { packageRoots: [] }) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'workstation-cleaner-config-set-')))
  cleanups.push(() => rmSync(home, { recursive: true, force: true }))
  mkdirSync(join(home, 'dev'))
  const file = join(home, '.config', 'workstation-cleaner', 'config.json')
  if (config !== undefined) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(config))
  }
  const run = async (argv: string[], deps: MainDeps = {}) => {
    const env: Record<string, string> = { HOME: home, PATH: process.env.PATH ?? '' }
    const ctx = captureContext({ cwd: home, env })
    const code = await main(argv, ctx, { ...packages, ...deps })
    return { code, out: ctx.io.out, err: ctx.io.err }
  }
  return {
    home,
    file,
    run,
    /** The config file's JSON, or null when there is none. */
    saved: (): unknown => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null),
    set: (key: string, value: string, ...flags: string[]) =>
      run(['config', 'set', key, value, ...flags]),
    unset: (key: string, ...flags: string[]) => run(['config', 'unset', key, ...flags]),
  }
}

describe('config set', () => {
  test.each([
    ['targets', '["~/dev"]', { targets: ['~/dev'] }],
    // Too wide for `setup`, and allowed here, as in the file.
    ['targets', '["~"]', { targets: ['~'] }],
    ['ignore', '["~/not/there"]', { ignore: ['~/not/there'] }],
    ['agentFolders', '["/x/worktrees"]', { agentFolders: ['/x/worktrees'] }],
    ['idleHours', '0.5', { idleHours: 0.5 }],
    ['plugins.node.enabled', 'false', { plugins: { node: { enabled: false } } }],
    ['plugins.cargo.idleHours', '48', { plugins: { cargo: { idleHours: 48 } } }],
    ['plugins.orca.outsideHome', 'true', { plugins: { orca: { outsideHome: true } } }],
    ['plugins.docker.keepVolumes', '["db"]', { plugins: { docker: { keepVolumes: ['db'] } } }],
    ['plugins.go.vars.GOPATH', '~/go', { plugins: { go: { vars: { GOPATH: '~/go' } } } }],
  ])('%s %s makes the file', async (key, value, expected) => {
    const m = machine()
    const r = await m.set(key, value)
    expect(r).toMatchObject({ code: 0, err: '' })
    expect(r.out).toMatch(new RegExp(`^Saved ${key} = .* to ${m.file}\\n$`))
    expect(m.saved()).toEqual(expected)
    expect((await m.run(['config'])).code).toBe(0)
  })

  test('keeps every other setting, and says when the value was there already', async () => {
    const m = machine({ plugins: { cargo: { enabled: true } }, targets: [] })
    await m.set('plugins.cargo.idleHours', '48')
    expect(m.saved()).toEqual({ plugins: { cargo: { enabled: true, idleHours: 48 } }, targets: [] })
    expect(await m.set('plugins.cargo.idleHours', '48')).toMatchObject({
      code: 0,
      out: `Nothing to save: ${m.file} has plugins.cargo.idleHours = 48 already\n`,
    })
  })

  test('the rest of the file stays as it was written, and the old text is kept', async () => {
    const m = machine()
    const old = '{\n    "ignore":  ["~/keep"],\n    "idleHours": 3\n}\n'
    mkdirSync(dirname(m.file), { recursive: true })
    writeFileSync(m.file, old)
    expect((await m.set('idleHours', '4')).code).toBe(0)
    expect(readFileSync(m.file, 'utf8')).toBe(old.replace('3', '4'))
    expect(readFileSync(`${m.file}.bak`, 'utf8')).toBe(old)
  })

  // Only `process.env` falls back on the OS account's home; the saved file is in the throwaway one.
  test('with an empty or relative HOME, `~` is refused in targets only, as in a run', async () => {
    const m = machine()
    vi.stubEnv('XDG_CONFIG_HOME', join(m.home, '.config'))
    vi.stubEnv('XDG_STATE_HOME', join(m.home, '.state'))
    const file = join(m.home, 'mine.json')
    for (const value of ['', 'rel']) {
      vi.stubEnv('HOME', value)
      vi.stubEnv('USERPROFILE', value)
      const set = async (key: string) => {
        const ctx = captureContext({ cwd: m.home, env: process.env as Record<string, string> })
        const argv = ['config', 'set', key, '["~/x"]', '--config', file]
        return { code: await main(argv, ctx, { packageRoots: [] }), err: ctx.io.err }
      }
      expect(await set('ignore')).toEqual({ code: 0, err: '' })
      const refused = await set('targets')
      expect(refused.code).toBe(1)
      expect(refused.err).toContain('cannot expand `~` in a target')
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ignore: ['~/x'] })
    }
  })

  test('targets takes several folders, and the list replaces the one set', async () => {
    const m = machine({ targets: ['~/old'] })
    mkdirSync(join(m.home, 'src'))
    expect((await m.set('targets', '["~/dev", "~/src"]')).code).toBe(0)
    expect(m.saved()).toEqual({ targets: ['~/dev', '~/src'] })
    expect((await m.set('targets', '["~/dev", "~/gone"]')).code).toBe(2)
    expect(m.saved()).toEqual({ targets: ['~/dev', '~/src'] })
  })

  test('--config names the file, made when there is none', async () => {
    const m = machine()
    const other = join(m.home, 'c.json')
    expect((await m.set('idleHours', '3', '--config', other)).code).toBe(0)
    expect(JSON.parse(readFileSync(other, 'utf8'))).toEqual({ idleHours: 3 })
    expect(m.saved()).toBeNull()
  })

  test('a config that is a symlink: the file it leads to is written, and the link stays', async () => {
    const m = machine()
    const real = join(m.home, 'dotfiles.json')
    writeFileSync(real, '{}')
    mkdirSync(dirname(m.file), { recursive: true })
    symlinkSync(real, m.file)
    expect((await m.set('idleHours', '3')).code).toBe(0)
    expect(realpathSync(m.file)).toBe(real)
    expect(m.saved()).toEqual({ idleHours: 3 })
  })

  test.each([
    ['idelHours', '1', 'idelHours is not a setting; did you mean: idleHours?'],
    ['zzz', '1', 'have targets, ignore, agentFolders, idleHours, plugins'],
    ['plugins', '{}', 'plugins is not one setting; name it plugins.<name>.<setting>'],
    ['plugins.cargo', '{}', 'plugins.cargo is not one setting'],
    ['plugins.crago.idleHours', '1', 'crago is not a plugin; did you mean: cargo?'],
    [
      'plugins.cargo.idelHours',
      '1',
      'plugins.cargo.idelHours is not a setting; did you mean: plugins.cargo.idleHours?',
    ],
    ['plugins.go.vars', '{}', 'plugins.go.vars is not a setting; did you mean: plugins.go.'],
    ['plugins.cargo.package', 'evil', 'decides which code runs'],
    ['plugins.new.package', 'evil', 'decides which code runs'],
    ['idleHours', '-1', 'idleHours: '],
    ['idleHours', 'soon', 'idleHours: '],
    ['plugins.cargo.idleHours', '"48"', 'plugins.cargo.idleHours: '],
    ['plugins.node.enabled', 'no', 'plugins.node.enabled: '],
    ['plugins.go.vars.GOPATH', 'go', 'plugins.go.vars.GOPATH: '],
    ['targets', '~/dev', 'give a list as JSON'],
    ['targets', '["dev"]', 'targets: dev: it is not a full path'],
    ['targets', '["~/gone"]', 'targets: ~/gone: there is no such folder'],
    ['ignore', '["dev"]', 'ignore: dev: it is not a full path'],
    ['agentFolders', '["dev"]', 'agentFolders: dev: it is not a full path'],
  ])('%s %s is refused with exit 2, and nothing is saved', async (key, value, said) => {
    const m = machine()
    const r = await m.run(['config', 'set', '--', key, value])
    expect([r.code, r.out]).toEqual([2, ''])
    expect(r.err).toContain(said)
    expect(r.err).not.toContain('bad config')
    expect(m.saved()).toBeNull()
  })

  test.each([[['set']], [['set', 'idleHours']], [['set', 'idleHours', '1', '2']], [['unset']]])(
    'config %j lacks or has too many words: exit 2',
    async (words) => {
      const m = machine({ idleHours: 3 })
      expect((await m.run(['config', ...words])).code).toBe(2)
      expect(m.saved()).toEqual({ idleHours: 3 })
    },
  )
})

describe('config unset', () => {
  test('the default applies again, and an entry it left empty goes too', async () => {
    const m = machine({ targets: ['~/dev'], plugins: { cargo: { idleHours: 48 } } })
    const effective = async () => JSON.parse((await m.run(['config', '--format', 'json'])).out)
    expect((await effective()).plugins.cargo.idleHours).toBe(48)
    expect(await m.unset('plugins.cargo.idleHours')).toMatchObject({
      code: 0,
      out: `Removed plugins.cargo.idleHours from ${m.file}\n`,
      err: '',
    })
    expect((await effective()).plugins.cargo.idleHours).toBe(24)
    expect(m.saved()).toEqual({ targets: ['~/dev'] })
    await m.unset('targets')
    expect(m.saved()).toEqual({})
  })

  test('plugins.<name> removes the whole entry, also one that no plugin has', async () => {
    const m = machine({ plugins: { ghost: { a: 1 }, node: { enabled: false, idleHours: 1 } } })
    expect((await m.unset('plugins.ghost')).code).toBe(0)
    expect((await m.unset('plugins.node')).code).toBe(0)
    expect(m.saved()).toEqual({})
  })

  test('a setting that is not in the file: exit 1; a name that is none: exit 2', async () => {
    const m = machine({ idleHours: 3 })
    const r = await m.unset('ignore')
    expect(r.code).toBe(1)
    expect(r.err).toContain(`ignore is not set in ${m.file}`)
    expect((await m.unset('plugins.ghost')).code).toBe(1)
    expect((await m.unset('zzz')).code).toBe(2)
    expect((await m.unset('ignore', '--config', join(m.home, 'none.json'))).code).toBe(2)
    expect(m.saved()).toEqual({ idleHours: 3 })
  })
})

describe('a plugin loaded from a package', () => {
  function withPackage(source = FIXTURE_PLUGIN) {
    const folder = mkdtempSync(join(tmpdir(), 'workstation-cleaner-config-set-nm-'))
    cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
    const nm = nodeModules(folder)
    nm.add(FIXTURE, source)
    return machine({ plugins: { fixture: { package: FIXTURE } } }, { packageRoots: [nm.root] })
  }

  test('its own settings are set and checked, and its package is changed only in the file', async () => {
    const m = withPackage()
    expect((await m.set('plugins.fixture.keep', '["kept"]')).code).toBe(0)
    expect(m.saved()).toEqual({ plugins: { fixture: { package: FIXTURE, keep: ['kept'] } } })
    expect((await m.set('plugins.fixture.keep', '3')).code).toBe(2)
    expect((await m.set('plugins.fixture.package', 'other')).code).toBe(2)
    expect((await m.unset('plugins.fixture.package')).code).toBe(2)
    expect((await m.unset('plugins.fixture')).code).toBe(2)
    expect((await m.unset('plugins.fixture.keep')).code).toBe(0)
    expect(m.saved()).toEqual({ plugins: { fixture: { package: FIXTURE } } })
  })

  test('its package runs only to change a setting it defines', async () => {
    const mark = '__configSetLoaded'
    const loaded = globalThis as Record<string, unknown>
    cleanups.push(() => delete loaded[mark])
    const m = withPackage(`globalThis.${mark} = true\n${FIXTURE_PLUGIN}`)
    for (const argv of [
      ['set', 'plugins.fixture.enabled', 'false'],
      ['set', 'plugins.fixture.enabled', 'off'],
      ['set', 'plugins.fixture.', '1'],
      ['set', 'plugins.fixture.package', 'other'],
      ['unset', 'plugins.fixture'],
      ['set', 'idleHours', '3'],
      ['set', 'nope.fixture', '3'],
      ['set', 'plugins.cargo.idleHours', '3'],
    ]) {
      await m.run(['config', ...argv])
      expect(loaded[mark], argv.join(' ')).toBeUndefined()
    }
    await m.set('plugins.fixture.keep', '["kept"]')
    expect(loaded[mark]).toBe(true)
  })

  // A run skips the entry of a plugin that is off, and stops for a bad one that is on.
  test('one whose entry does not fit is not switched on: exit 2', async () => {
    const m = withPackage()
    const saved = { plugins: { fixture: { package: FIXTURE, enabled: false, keep: 3 } } }
    writeFileSync(m.file, JSON.stringify(saved))
    for (const r of [
      await m.set('plugins.fixture.enabled', 'true'),
      await m.unset('plugins.fixture.enabled'),
    ]) {
      expect(r.code).toBe(2)
      expect(r.err).toContain('plugins.fixture.keep: ')
    }
    expect(m.saved()).toEqual(saved)
    expect((await m.set('plugins.fixture.', '1')).err).toContain('is not one setting; name it')
  })

  test('one that cannot be loaded can only be switched off and on', async () => {
    const m = machine({ plugins: { fixture: { package: FIXTURE } } })
    const r = await m.set('plugins.fixture.keep', '["kept"]')
    expect(r.code).toBe(2)
    expect(r.err).toContain('only plugins.fixture.enabled can be changed')
    expect(r.err).toContain(`plugins.fixture.package: ${FIXTURE}`)
    expect((await m.unset('plugins.fixture.keep')).code).toBe(2)
    expect((await m.set('plugins.fixture.enabled', 'off')).code).toBe(2)
    expect((await m.set('plugins.fixture.enabled', 'false')).code).toBe(0)
    expect(m.saved()).toEqual({ plugins: { fixture: { package: FIXTURE, enabled: false } } })
    expect((await m.set('plugins.fixture.enabled', 'true')).code).toBe(0)
    expect((await m.unset('plugins.fixture.enabled')).code).toBe(0)
  })
})

test('a descriptor that cannot be used can only be switched off and on', async () => {
  const m = machine()
  const folder = join(dirname(m.file), 'descriptors')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'broken.yaml'), 'nope: 1\n')
  const r = await m.set('plugins.broken.idleHours', '3')
  expect(r.code).toBe(2)
  expect(r.err).toContain('only plugins.broken.enabled can be changed')
  expect((await m.set('plugins.broken.enabled', 'false')).code).toBe(0)
  expect(m.saved()).toEqual({ plugins: { broken: { enabled: false } } })
})

test('--help answers for each', async () => {
  for (const words of [['set'], ['unset'], []]) {
    const r = await machine().run(['config', ...words, '--help'])
    expect(r.code).toBe(0)
    expect(r.out).toContain(['workstation-cleaner config', ...words].join(' '))
  }
  const set = await machine().run(['config', 'set', '--help'])
  expect(set.out).toContain('package is changed only in the file')
  expect(set.out).toContain(`config set targets '["~/dev", "~/src"]'`)
})

describe('what both refuse', () => {
  const both = [
    ['config', 'set', 'idleHours', '3'],
    ['config', 'unset', 'idleHours'],
  ]

  test('root: exit 1, though plain config still answers', async () => {
    const m = machine({ idleHours: 4 })
    for (const argv of both) {
      const r = await m.run(argv, { uid: 0 })
      expect(r.code).toBe(1)
      expect(r.err).toContain('refusing to run as root')
    }
    expect((await m.run(['config'], { uid: 0 })).code).toBe(0)
    expect(m.saved()).toEqual({ idleHours: 4 })
  })

  test('a config that is not valid: exit 2, and the file is left alone', async () => {
    const m = machine({ idleHours: 4, nope: 1 })
    for (const argv of both) expect((await m.run(argv)).code).toBe(2)
    expect(m.saved()).toEqual({ idleHours: 4, nope: 1 })
  })

  test('the only config is under the old name: exit 2, and none is made', async () => {
    const m = machine()
    const old = join(m.home, '.config', 'host-cleaner')
    mkdirSync(old, { recursive: true })
    writeFileSync(join(old, 'config.json'), '{}')
    for (const argv of both) {
      const r = await m.run(argv)
      expect(r.code).toBe(2)
      expect(r.err).toContain('saves nothing until then')
    }
    expect(m.saved()).toBeNull()
  })
})
