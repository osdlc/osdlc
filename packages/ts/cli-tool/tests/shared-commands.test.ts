import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

import { defineApp } from '../src/command/index.ts'
import { captureContext } from '../src/io.ts'
import { runMain } from '../src/run-main.ts'
import {
  ConfigUsageError,
  configCommands,
  parseConfigValue,
  type ConfigStore,
} from '../src/config-command.ts'
import { guideCommand, type GuideTopic } from '../src/guide.ts'
import { checkApp, checkGuide, runApp } from '../src/testing.ts'
import { trustCommand, type TrustEntry, type TrustService } from '../src/trust-command.ts'

const KEYS = ['discovery', 'runners.order', 'runners.disabled']

function memoryStore(): ConfigStore & { files: Record<string, Record<string, unknown>> } {
  const files: Record<string, Record<string, unknown>> = { user: {}, project: { discovery: 'git' } }
  return {
    files,
    layers: ['user', 'project'],
    defaultLayer: 'project',
    keys: KEYS,
    async list() {
      const settings = KEYS.map((key) => {
        const source =
          key in files['project']! ? 'project' : key in files['user']! ? 'user' : 'default'
        const value =
          source === 'default' ? (key === 'discovery' ? 'auto' : []) : files[source]![key]
        return { key, value, source }
      })
      return { settings, warnings: ['old file ignored'] }
    },
    async locations() {
      return [
        { layer: 'user', path: '/home/u/.config/t/config.json', exists: true, envVar: 'T_CONFIG' },
        { layer: 'project', path: '/repo/t.json', exists: false },
      ]
    },
    async set(_ctx, layer, key, value) {
      if (!KEYS.includes(key)) throw new ConfigUsageError(`unknown setting ${key}`)
      if (key === 'discovery' && typeof value !== 'string') {
        throw new ConfigUsageError('discovery takes a string')
      }
      files[layer]![key] = value
      return {
        file: `/${layer}.json`,
        value,
        ...(layer === 'project' ? { warnings: ['ignored here'] } : {}),
      }
    },
    async unset(_ctx, layer, key) {
      const removed = key in files[layer]!
      delete files[layer]![key]
      return { file: `/${layer}.json`, removed }
    },
  }
}

function trustService(): TrustService & { marked: Set<string> } {
  const marked = new Set<string>()
  const entry = (root: string, scope?: string): TrustEntry => ({
    root,
    trusted: marked.has(root) || root.startsWith('/policy'),
    by: marked.has(root) ? 'marker' : root.startsWith('/policy') ? 'path' : null,
    ...(root.startsWith('/policy') ? { rule: '/policy/**' } : {}),
    ...(scope !== undefined ? { scope } : {}),
  })
  return {
    marked,
    scopes: true,
    async trust(ctx, req) {
      const changed = !marked.has(ctx.cwd)
      marked.add(ctx.cwd)
      return { ...entry(ctx.cwd, req.scope), changed }
    },
    async untrust(ctx, req) {
      const changed = marked.delete(ctx.cwd)
      return { ...entry(ctx.cwd, req.scope), changed }
    },
    async show(ctx, req) {
      return entry(ctx.cwd, req.scope)
    },
    async list() {
      return [...marked].map((r) => entry(r))
    },
  }
}

const TOPICS: GuideTopic[] = [
  {
    id: 'usage',
    title: 'Usage',
    summary: 'how to run it',
    body: () => 'Run `t config list --json`.',
  },
  {
    id: 'trust',
    title: 'Trust',
    summary: 'what trust means',
    body: (ctx) => `Run ${ctx.app.name} trust --show.`,
  },
]

function appWith(store = memoryStore(), trust: TrustService = trustService(), topics = TOPICS) {
  return defineApp({
    name: 't',
    version: '0.1.0',
    summary: 'a tool',
    commands: {
      config: configCommands(store),
      trust: trustCommand(trust),
      guide: guideCommand(topics, { title: 't guide', intro: 'How to use t.' }),
    },
  })
}

describe('config', () => {
  test('parseConfigValue reads JSON, else the bare string', () => {
    expect(parseConfigValue('["a"]')).toEqual(['a'])
    expect(parseConfigValue('git')).toBe('git')
    expect(() => parseConfigValue('1e400')).toThrow(ConfigUsageError)
    expect(parseConfigValue('-5')).toBe(-5)
    expect(parseConfigValue('true')).toBe(true)
  })

  test('config lists every setting with its source; locations and warnings go to stderr', async () => {
    const r = await runApp(appWith(), ['config'])
    expect(r.exit).toBe(0)
    expect(r.out).toBe(
      'discovery         "git"  (project)\nrunners.order     []     (default)\nrunners.disabled  []     (default)\n',
    )
    expect(r.err).toContain('t: warning: old file ignored\n')
    expect(r.err).toContain('user:    /home/u/.config/t/config.json (exists) (from T_CONFIG)\n')
    expect(r.err).toContain('project: /repo/t.json (missing)\n')
  })

  test('config list --json', async () => {
    const r = await runApp(appWith(), ['config', 'list', '--json'])
    expect(r.json()).toMatchObject({
      schemaVersion: 1,
      kind: 'config-list',
      settings: [{ key: 'discovery', value: 'git', source: 'project' }, {}, {}],
      locations: [{ layer: 'user' }, { layer: 'project', exists: false }],
    })
  })

  test('config get prints the value as JSON, and reads a parent key', async () => {
    const app = appWith()
    expect((await runApp(app, ['config', 'get', 'discovery'])).out).toBe('"git"\n')
    const parent = await runApp(app, ['config', 'get', 'runners', '--json'])
    expect(parent.json()).toMatchObject({
      key: 'runners',
      value: { order: [], disabled: [] },
      source: 'default',
    })
  })

  test('config get of an unknown key exits 1 and suggests a close one', async () => {
    const r = await runApp(appWith(), ['config', 'get', 'discovry'])
    expect(r.exit).toBe(1)
    expect(r.err).toContain('t: no value for discovry; did you mean discovery?\n')
  })

  test('config set writes the default layer and passes warnings on', async () => {
    const store = memoryStore()
    const r = await runApp(appWith(store), ['config', 'set', 'runners.order', '["moon"]'])
    expect(r).toMatchObject({ exit: 0, out: '/project.json: runners.order = ["moon"]\n' })
    expect(r.err).toBe('t: warning: ignored here\n')
    expect(store.files['project']!['runners.order']).toEqual(['moon'])
  })

  test('config set --user writes the user layer', async () => {
    const store = memoryStore()
    const r = await runApp(appWith(store), [
      'config',
      'set',
      'discovery',
      'walk',
      '--user',
      '--json',
    ])
    expect(r.json()).toMatchObject({
      kind: 'config-set',
      layer: 'user',
      file: '/user.json',
      value: 'walk',
    })
    expect(store.files['user']!['discovery']).toBe('walk')
  })

  test('a hyphenated layer flag writes that layer', async () => {
    const store = memoryStore()
    store.files['project-local'] = {}
    const app = appWith({ ...store, layers: ['user', 'project', 'project-local'] })
    const r = await runApp(app, ['config', 'set', 'discovery', 'walk', '--project-local'])
    expect(r).toMatchObject({ exit: 0, out: '/project-local.json: discovery = "walk"\n' })
    expect(store.files['project-local']!['discovery']).toBe('walk')
    expect(store.files['project']!['discovery']).toBe('git')
  })

  test('two layer flags, an unknown key or a bad value are usage errors', async () => {
    const app = appWith()
    const both = await runApp(app, ['config', 'set', 'discovery', 'x', '--user', '--project'])
    expect(both.exit).toBe(2)
    expect(both.err).toContain('--user and --project name different files')
    const unknown = await runApp(app, ['config', 'set', 'runner.order', '[]'])
    expect(unknown.exit).toBe(2)
    expect(unknown.err).toContain('unknown setting runner.order; did you mean runners.order?')
    const bad = await runApp(app, ['config', 'set', 'discovery', '3'])
    expect(bad.exit).toBe(2)
    expect((await runApp(app, ['config', 'set', 'discovery'])).exit).toBe(2)
  })

  test('config set reports any other store error as exit 1', async () => {
    const store = memoryStore()
    store.set = async () => {
      throw new Error('cannot write /project.json')
    }
    const r = await runApp(appWith(store), ['config', 'set', 'discovery', 'x'])
    expect(r).toMatchObject({ exit: 1, out: '', err: 't: cannot write /project.json\n' })
  })

  test('config unset removes a key, and exits 1 when it was not set there', async () => {
    const store = memoryStore()
    const app = appWith(store)
    expect((await runApp(app, ['config', 'unset', 'discovery'])).out).toBe(
      '/project.json: removed discovery\n',
    )
    const again = await runApp(app, ['config', 'unset', 'discovery', '--json'])
    expect(again).toMatchObject({ exit: 1, err: 't: discovery is not set in /project.json\n' })
    expect(again.json()).toMatchObject({ kind: 'error', code: 'error', exit: 1 })
  })

  test('config path names each file', async () => {
    const r = await runApp(appWith(), ['config', 'path'])
    expect(r.out).toBe(
      'user:    /home/u/.config/t/config.json (exists) (from T_CONFIG)\nproject: /repo/t.json (missing)\n',
    )
    expect((await runApp(appWith(), ['config', 'path', 'extra'])).exit).toBe(2)
  })

  test('config get reads a key below a listed setting out of its value', async () => {
    const store = memoryStore()
    const nested = {
      ...store,
      async list() {
        return { settings: [{ key: 'runners', value: { order: ['moon'] }, source: 'user' }] }
      },
    }
    const r = await runApp(appWith(nested), ['config', 'get', 'runners.order', '--json'])
    expect(r.json()).toMatchObject({ key: 'runners.order', value: ['moon'], source: 'user' })
    expect((await runApp(appWith(nested), ['config', 'get', 'runners.nope'])).exit).toBe(1)
  })

  test("a store's resolveKey names the key in every answer", async () => {
    const store = memoryStore()
    const app = appWith({
      ...store,
      resolveKey: (key) => (key === 'order' ? 'runners.order' : key),
      async set(ctx, layer, key, value) {
        return store.set(ctx, layer, key === 'order' ? 'runners.order' : key, value)
      },
      async unset(ctx, layer, key) {
        return store.unset(ctx, layer, key === 'order' ? 'runners.order' : key)
      },
    })
    expect((await runApp(app, ['config', 'get', 'order'])).out).toBe('[]\n')
    expect((await runApp(app, ['config', 'set', 'order', '["just"]'])).out).toBe(
      '/project.json: runners.order = ["just"]\n',
    )
    expect((await runApp(app, ['config', 'unset', 'order'])).out).toBe(
      '/project.json: removed runners.order\n',
    )
  })

  test('config unset removes an unknown key that the file has', async () => {
    const store = memoryStore()
    store.files['project'] = { discovry: 'git' }
    const app = appWith({
      ...store,
      resolveKey: (key) => (KEYS.includes(key) ? key : undefined),
    })
    // From the command line only, with no cliOnlyKeys on the store either.
    const called = await app.call(
      ['config', 'unset'],
      { key: 'discovry' },
      { cwd: '/r', env: {} },
      { surface: 'mcp' },
    )
    expect(called.status).toBe('refused')
    expect(store.files['project']).toEqual({ discovry: 'git' })
    expect(await runApp(app, ['config', 'unset', 'discovry', '--user'])).toMatchObject({ exit: 2 })
    expect(await runApp(app, ['config', 'unset', 'discovry'])).toMatchObject({
      exit: 0,
      out: '/project.json: removed discovry\n',
      err: '',
    })
    expect(store.files['project']).toEqual({})
    // Gone now, so it is a typo again.
    const again = await runApp(app, ['config', 'unset', 'discovry'])
    expect(again.exit).toBe(2)
    expect(again.err).toContain('unknown setting: discovry; did you mean discovery?')
  })

  test('config unset names the key the store says it removed', async () => {
    const app = appWith({
      ...memoryStore(),
      resolveKey: () => undefined,
      unset: async (_ctx, _layer, key) => ({ file: '/f', removed: true, key: `tool.${key}` }),
    })
    const r = await runApp(app, ['config', 'unset', 'old', '--json'])
    expect(r.json()).toMatchObject({ key: 'tool.old', file: '/f' })
  })

  test('a key resolveKey cannot resolve is a usage error for get and unset', async () => {
    const store = memoryStore()
    const app = appWith({
      ...store,
      resolveKey: (key) => (KEYS.includes(key) ? key : undefined),
    })
    const get = await runApp(app, ['config', 'get', 'discovry'])
    expect(get.exit).toBe(2)
    expect(get.err).toContain('unknown setting: discovry; did you mean discovery?')
    const unset = await runApp(app, ['config', 'unset', 'discovry'])
    expect(unset.exit).toBe(2)
    expect(unset.err).toContain('unknown setting: discovry')
    // A known key with no value is still exit 1.
    expect((await runApp(app, ['config', 'unset', 'runners.order'])).exit).toBe(1)
  })

  test("unset reports the store's ConfigUsageError as a usage error", async () => {
    const store = memoryStore()
    const app = appWith({
      ...store,
      async unset() {
        throw new ConfigUsageError('unknown setting nosuch')
      },
    })
    const r = await runApp(app, ['config', 'unset', 'nosuch'])
    expect(r.exit).toBe(2)
    expect(r.err).toContain('unknown setting nosuch')
  })

  test('a store with dryRun gets --dry-run on set and unset, and is told', async () => {
    const store = memoryStore()
    const seen: unknown[] = []
    const app = appWith({
      ...store,
      dryRun: true,
      async set(ctx, layer, key, value, options) {
        seen.push(options)
        if (options?.dryRun === true) return { file: `/${layer}.json`, value }
        return store.set(ctx, layer, key, value)
      },
      async unset(ctx, layer, key, options) {
        seen.push(options)
        if (options?.dryRun === true) return { file: `/${layer}.json`, removed: true }
        return store.unset(ctx, layer, key)
      },
    })
    const set = await runApp(app, ['config', 'set', 'discovery', 'walk', '--dry-run'])
    expect(set).toMatchObject({ exit: 0, out: '/project.json: would set discovery = "walk"\n' })
    expect(store.files['project']!['discovery']).toBe('git')
    const json = await runApp(app, ['config', 'set', 'discovery', 'walk', '--dry-run', '--json'])
    expect(json.json()).toMatchObject({ kind: 'config-set', dryRun: true })
    const unset = await runApp(app, ['config', 'unset', 'discovery', '--dry-run'])
    expect(unset.out).toBe('/project.json: would remove discovery\n')
    expect(store.files['project']!['discovery']).toBe('git')
    await runApp(app, ['config', 'set', 'discovery', 'walk'])
    expect(seen).toEqual([{ dryRun: true }, { dryRun: true }, { dryRun: true }, {}])
    // Without dryRun on the store, the flag is not there.
    expect((await runApp(appWith(), ['config', 'set', 'discovery', 'x', '--dry-run'])).exit).toBe(2)
  })

  test('a default layer outside the layers is refused', () => {
    expect(() => configCommands({ ...memoryStore(), defaultLayer: 'machine' })).toThrow(
      "defaultLayer 'machine'",
    )
  })
})

describe('trust', () => {
  test('trust records the root; again says already trusted', async () => {
    const app = appWith()
    expect((await runApp(app, ['trust'], { cwd: '/repo' })).out).toBe('trusted /repo\n')
    const again = await runApp(app, ['trust', '--json'], { cwd: '/repo' })
    expect(again.json()).toEqual({
      schemaVersion: 1,
      kind: 'trust',
      action: 'trust',
      changed: false,
      roots: [{ root: '/repo', trusted: true, by: 'marker' }],
    })
  })

  test('--show answers trusted or not, exit 0 either way', async () => {
    const app = appWith()
    expect((await runApp(app, ['trust', '--show'], { cwd: '/repo' })).out).toBe(
      'not trusted /repo\n',
    )
    const policy = await runApp(app, ['trust', '--show'], { cwd: '/policy/x' })
    expect(policy).toMatchObject({ exit: 0, out: "trusted /policy/x (by path '/policy/**')\n" })
  })

  test('--untrust removes the marker; with none it prints the answer and exits 1', async () => {
    const svc = trustService()
    svc.marked.add('/repo')
    const app = appWith(memoryStore(), svc)
    expect((await runApp(app, ['trust', '--untrust'], { cwd: '/repo' })).out).toBe(
      'untrusted /repo\n',
    )
    const none = await runApp(app, ['trust', '--untrust', '--json'], { cwd: '/repo' })
    expect(none.exit).toBe(1)
    expect(none.json()).toMatchObject({ action: 'untrust', changed: false })
    expect(none.err).toBe('t: not trusted: /repo\n')
  })

  test('--untrust says when a policy still trusts the root', async () => {
    const svc = trustService()
    svc.marked.add('/policy/x')
    const r = await runApp(appWith(memoryStore(), svc), ['trust', '--untrust'], {
      cwd: '/policy/x',
    })
    expect(r.err).toBe(
      "t: /policy/x is still trusted by path ('/policy/**'); removing the marker changes nothing\n",
    )
  })

  test('--list prints every root, and --scope is passed on', async () => {
    const svc = trustService()
    svc.marked.add('/a')
    svc.marked.add('/b')
    const app = appWith(memoryStore(), svc)
    expect((await runApp(app, ['trust', '--list'])).out).toBe('/a\n/b\n')
    const scoped = await runApp(app, ['trust', '--show', '--scope', 'moon', '--json'], {
      cwd: '/a',
    })
    expect(scoped.json()).toMatchObject({ roots: [{ root: '/a', scope: 'moon' }] })
  })

  test('a scoped answer names the scope in every mode', async () => {
    const granted = new Set<string>()
    const entry = (scope?: string): TrustEntry => {
      const trusted = granted.has('*') || (scope !== undefined && granted.has(scope))
      return {
        root: '/repo',
        trusted,
        by: trusted ? 'marker' : null,
        ...(scope !== undefined ? { scope } : {}),
      }
    }
    const app = appWith(memoryStore(), {
      scopes: true,
      async trust(_ctx, { scope }) {
        const changed = !granted.has(scope ?? '*')
        granted.add(scope ?? '*')
        return { ...entry(scope), changed }
      },
      async untrust(_ctx, { scope }) {
        const changed = granted.delete(scope ?? '*')
        return { ...entry(scope), changed }
      },
      show: async (_ctx, { scope }) => entry(scope),
      list: async () => [],
    })
    const run = async (...args: string[]) => {
      const { exit, out, err } = await runApp(app, ['trust', ...args])
      return { exit, out, err }
    }
    const moon = ['--scope', 'moon']

    expect(await run('--show', ...moon)).toMatchObject({ out: 'not trusted /repo (moon)\n' })
    expect(await run('--untrust', ...moon)).toEqual({
      exit: 1,
      out: '',
      err: 't: not trusted: /repo (moon)\n',
    })
    expect(await run(...moon)).toMatchObject({ exit: 0, out: 'trusted /repo (moon)\n' })
    expect(await run(...moon)).toMatchObject({ out: 'already trusted /repo (moon)\n' })
    expect(await run('--show', ...moon)).toMatchObject({
      out: 'trusted /repo (moon) (by marker)\n',
    })

    // The whole repository trusted as well: the scope stays trusted without its own grant.
    expect(await run()).toMatchObject({ out: 'trusted /repo\n' })
    expect(await run('--untrust', ...moon)).toEqual({
      exit: 0,
      out: 'untrusted /repo (moon)\n',
      err: 't: /repo (moon) is still trusted; the whole repository is trusted, which --untrust --scope does not change\n',
    })
    expect(await run('--untrust', ...moon)).toEqual({
      exit: 1,
      out: '',
      err: 't: /repo (moon) has no grant to remove; the whole repository is trusted, which --untrust --scope does not change\n',
    })
  })

  test('two modes together are a usage error', async () => {
    const r = await runApp(appWith(), ['trust', '--show', '--list'])
    expect(r.exit).toBe(2)
    expect(r.err).toContain('--show and --list ask different things')
  })

  test('--untrust with no marker on a root a policy trusts says so', async () => {
    const r = await runApp(appWith(), ['trust', '--untrust'], { cwd: '/policy/x' })
    expect(r.exit).toBe(1)
    expect(r.err).toBe(
      "t: /policy/x has no marker to remove; it is trusted by path ('/policy/**'), which --untrust does not change\n",
    )
  })

  test('a bad --scope is a usage error, and * is refused', async () => {
    const app = appWith()
    for (const scope of ['*', '', ' moon', 'a\u0007b']) {
      const r = await runApp(app, ['trust', '--scope', scope], { cwd: '/repo' })
      expect(r.exit).toBe(2)
    }
    const star = await runApp(app, ['trust', '--scope', '*'], { cwd: '/repo' })
    expect(star.err).toContain("--scope '*' is the whole repository")
    const called = await app.call(
      ['trust'],
      { show: true, scope: '' },
      { cwd: '/r', env: {} },
      {
        surface: 'mcp',
      },
    )
    expect(called).toMatchObject({ status: 'error', exit: 2 })
  })

  test('--untrust-all removes every grant, when the service can', async () => {
    const svc = trustService()
    svc.untrustAll = async (ctx) => ({
      root: ctx.cwd,
      removed: svc.marked.delete(ctx.cwd)
        ? [
            { root: ctx.cwd, trusted: false, by: null },
            { root: ctx.cwd, trusted: false, by: null, scope: 'moon' },
          ]
        : [],
    })
    svc.marked.add('/repo')
    const app = appWith(memoryStore(), svc)
    const r = await runApp(app, ['trust', '--untrust-all'], { cwd: '/repo' })
    expect(r).toMatchObject({ exit: 0, out: 'untrusted /repo\nuntrusted /repo (moon)\n' })
    svc.marked.add('/repo')
    const json = await runApp(app, ['trust', '--untrust-all', '--json'], { cwd: '/repo' })
    expect(JSON.parse(json.out)).toMatchObject({ action: 'untrust-all', changed: true })
    const again = await runApp(app, ['trust', '--untrust-all'], { cwd: '/repo' })
    expect(again).toMatchObject({ exit: 1, err: 't: no grants to remove: /repo\n' })
    const both = await runApp(app, ['trust', '--untrust-all', '--scope', 'moon'], { cwd: '/repo' })
    expect(both.exit).toBe(2)
    const viaMcp = await app.call(
      ['trust'],
      { untrustAll: true },
      { cwd: '/repo', env: {} },
      {
        surface: 'mcp',
      },
    )
    expect(viaMcp.status).not.toBe('refused')
    expect((await runApp(appWith(), ['trust', '--untrust-all'])).exit).toBe(2)
  })

  test('without scopes there is no --scope flag', async () => {
    const svc = { ...trustService(), scopes: false }
    expect((await runApp(appWith(memoryStore(), svc), ['trust', '--scope', 'x'])).exit).toBe(2)
  })
})

describe('guide', () => {
  test('the whole guide, one topic, and the topic list', async () => {
    const app = appWith()
    const all = await runApp(app, ['guide'])
    expect(all.out).toBe(
      '# t guide\n\nHow to use t.\n\n## Usage\n\nRun `t config list --json`.\n\n## Trust\n\nRun t trust --show.\n',
    )
    expect((await runApp(app, ['guide', 'trust'])).out).toBe('## Trust\n\nRun t trust --show.\n')
    expect((await runApp(app, ['guide', 'topics'])).out).toBe(
      'usage  how to run it\ntrust  what trust means\n',
    )
  })

  test('JSON forms', async () => {
    const app = appWith()
    const list = await runApp(app, ['guide', 'topics', '--json'])
    expect(list.json()).toEqual({
      schemaVersion: 1,
      kind: 'guide',
      topic: null,
      topics: [
        { id: 'usage', title: 'Usage', summary: 'how to run it' },
        { id: 'trust', title: 'Trust', summary: 'what trust means' },
      ],
    })
    const one = await runApp(app, ['guide', 'usage', '--json'])
    expect(one.json()).toMatchObject({
      topic: 'usage',
      topics: [{ body: 'Run `t config list --json`.' }],
    })
  })

  test('an unknown topic or two topics are exit 2', async () => {
    const r = await runApp(appWith(), ['guide', 'nope'])
    expect(r.exit).toBe(2)
    expect(r.err).toContain("unknown topic 'nope'; topics are: topics, usage, trust")
    expect((await runApp(appWith(), ['guide', 'usage', 'trust'])).exit).toBe(2)
  })

  test('bad topic ids are refused', () => {
    const body = () => ''
    expect(() =>
      guideCommand([{ id: 'Bad', title: 'x', summary: 'x', body }], { title: 't' }),
    ).toThrow('bad topic id')
    expect(() =>
      guideCommand([{ id: 'topics', title: 'x', summary: 'x', body }], { title: 't' }),
    ).toThrow('reserved')
    expect(() =>
      guideCommand(
        [
          { id: 'a', title: 'x', summary: 'x', body },
          { id: 'a', title: 'x', summary: 'x', body },
        ],
        { title: 't' },
      ),
    ).toThrow('duplicate')
  })

  test('checkGuide passes a sound guide', async () => {
    expect(await checkGuide(appWith())).toEqual([])
  })

  test('checkGuide reports a flag no command takes', async () => {
    const topics: GuideTopic[] = [
      { id: 'x', title: 'X', summary: 'x', body: () => 'Pass --frobnicate or -Z.' },
    ]
    expect(await checkGuide(appWith(memoryStore(), trustService(), topics))).toEqual([
      'topic x names --frobnicate, which no command takes',
      'topic x names -Z, which no command takes',
    ])
    expect(
      await checkGuide(appWith(memoryStore(), trustService(), topics), {
        allow: ['--frobnicate', '-Z'],
      }),
    ).toEqual([])
  })

  test('checkGuide reports a topic that fails and a guide with no topics', async () => {
    const topics: GuideTopic[] = [
      ...TOPICS,
      {
        id: 'broken',
        title: 'Broken',
        summary: 'x',
        body: () => {
          throw new Error('no data')
        },
      },
    ]
    expect(await checkGuide(appWith(memoryStore(), trustService(), topics))).toEqual([
      'guide broken exits 1 with 0 bytes',
    ])
    expect(await checkGuide(appWith(memoryStore(), trustService(), []))).toEqual([
      'the guide has no topics',
    ])
  })

  test('checkGuide stops at a guide path that does not list topics', async () => {
    const problems = await checkGuide(appWith(), { path: ['nope'] })
    expect(problems).toEqual([expect.stringMatching(/^nope topics exits 2: t: unknown command/)])
  })

  test('checkApp reports help and schema that do not render', () => {
    const app = appWith()
    expect(checkApp(app)).toEqual([])
    const broken = {
      ...app,
      paths: () => [[], ['config']],
      helpText: (path: readonly string[] = []) => {
        if (path[0] === 'config') throw new Error('bad help')
        return ''
      },
      schema: () => {
        throw new Error('bad schema')
      },
    } as typeof app
    expect(checkApp(broken)).toEqual([
      't config: help does not render: bad help',
      't schema does not render: bad schema',
    ])
  })
})

describe('global flags reach the shared commands', () => {
  const GLOBALS = {
    dir: { kind: 'string', short: 'C', valueName: 'path', help: 'the directory' },
  } as const
  const rootOf = (ctx: { cwd: string; globals: Readonly<Record<string, unknown>> }): string =>
    typeof ctx.globals['dir'] === 'string' ? ctx.globals['dir'] : ctx.cwd

  test('trust and config see -C through ctx.globals', async () => {
    const roots: string[] = []
    const service: TrustService = {
      async trust(ctx) {
        roots.push(rootOf(ctx))
        return { root: rootOf(ctx), trusted: true, by: 'marker', changed: true }
      },
      async untrust(ctx) {
        return { root: rootOf(ctx), trusted: false, by: null, changed: true }
      },
      async show(ctx) {
        return { root: rootOf(ctx), trusted: false, by: null }
      },
      async list() {
        return []
      },
    }
    const store = memoryStore()
    const list = store.list.bind(store)
    store.list = async (ctx) => {
      roots.push(`config:${rootOf(ctx)}`)
      return list(ctx)
    }
    const app = defineApp({
      name: 't',
      version: '0',
      summary: 's',
      globals: GLOBALS,
      commands: {
        trust: trustCommand(service, { globals: GLOBALS }),
        config: configCommands(store, { globals: GLOBALS }),
      },
    })
    const ctx = { cwd: '/repo-a', env: {} }
    const r = await runApp(app, ['-C', '/repo-b', 'trust'], ctx)
    expect(r.out).toBe('trusted /repo-b\n')
    await runApp(app, ['config', 'list', '--dir', '/repo-c'], ctx)
    const called = await app.call(['trust'], { show: true }, ctx, {
      surface: 'mcp',
      globals: { dir: '/repo-d' },
    })
    expect(called).toMatchObject({ document: { roots: [{ root: '/repo-d' }] } })
    expect(roots).toEqual(['/repo-b', 'config:/repo-c'])
  })
})

describe('text output drops terminal controls', () => {
  const ESC = '\u001b'
  test('in config keys and warnings, trust roots and guide bodies', async () => {
    const store = memoryStore()
    store.list = async () => ({
      settings: [{ key: `evil${ESC}]0;title${ESC}\\`, value: `x${ESC}[2J`, source: 'project' }],
      warnings: [`bad ${ESC}[31mred`],
    })
    const trust = trustService()
    trust.show = async () => ({ root: `/r${ESC}[1A`, trusted: false, by: null })
    const topics: GuideTopic[] = [
      { id: 'live', title: 'Live', summary: 's', body: () => `data ${ESC}[2Jhere\n\tindented` },
    ]
    const app = appWith(store, trust, topics)
    const list = await runApp(app, ['config', 'list'])
    const show = await runApp(app, ['trust', '--show'])
    const guide = await runApp(app, ['guide', 'live'])
    for (const text of [list.out, list.err, show.out, guide.out]) expect(text).not.toContain(ESC)
    expect(list.out).toContain('evil')
    expect(list.err).toContain('t: warning: bad red')
    expect(show.out).toBe('not trusted /r\n')
    expect(guide.out).toContain('data here\n\tindented')
  })
})

describe('a value that ends in an unfinished escape sequence hides nothing after it', () => {
  // ESC ] opens a string that runs to the end of the line when nothing ends it.
  const END = '\x1b]'
  const store: ConfigStore = {
    layers: ['project'],
    defaultLayer: 'project',
    dryRun: true,
    async list() {
      return { settings: [{ key: `a${END}`, value: ['\x9d', 'b'], source: `project${END}` }] }
    },
    async locations() {
      return [{ layer: 'project', path: `/r/t.json${END}`, exists: false, envVar: `T_FILE${END}` }]
    },
    async set(_ctx, _layer, _key, value) {
      return { file: `/r/t.json${END}`, value }
    },
    async unset(_ctx, _layer, key) {
      return { file: `/r/t.json${END}`, removed: !key.startsWith('none') }
    },
    async explain(_ctx, key) {
      if (key.startsWith('none')) return { layers: [{ layer: 'project', set: false }] }
      return {
        layers: [
          { layer: `default${END}`, set: true, value: 1 },
          { layer: 'project', set: true, value: 2, allowed: false, note: `user only${END}` },
        ],
      }
    },
  }
  const run = (...argv: string[]) => {
    const app = defineApp({
      name: 't',
      version: '0.1.0',
      summary: 'a tool',
      commands: { config: configCommands(store) },
    })
    return runApp(app, ['config', ...argv])
  }
  const text = async (...argv: string[]) => {
    const r = await run(...argv)
    expect(r.exit).toBe(0)
    return r
  }
  const LOCATION = 'project: /r/t.json (missing) (from T_FILE)\n'

  test('config unset', async () => {
    expect((await text('unset', `a${END}`)).out).toBe('/r/t.json: removed a\n')
    expect((await text('unset', 'a', '--dry-run')).out).toBe('/r/t.json: would remove a\n')
    const missing = await run('unset', `none${END}`)
    expect(missing.exit).toBe(1)
    expect(missing.err).toContain('none is not set in /r/t.json\n')
  })

  test('config set', async () => {
    expect((await text('set', `a${END}`, '1')).out).toBe('/r/t.json: a = 1\n')
  })

  test('config explain', async () => {
    const { out } = await text('explain', `a${END}`)
    expect(out.split('\n')[0]).toBe(
      'a = 1  (default is the highest layer allowed to set it; project is ignored (user only))',
    )
    expect(out).toContain('\n  default  1  wins\n')
    expect(out).toContain('\n  project  2  ignored: user only\n')
    const unset = await run('explain', `none${END}`)
    expect(unset.exit).toBe(1)
    expect(unset.out).toContain('none = undefined  (no layer sets it)\n')
  })

  test('config get prints JSON that parses to the value', async () => {
    const { out } = await text('get', `a${END}`)
    expect(out).toBe('["\\u009d","b"]\n')
    expect(JSON.parse(out)).toEqual(['\x9d', 'b'])
  })

  test('an unknown key keeps its suggestion', async () => {
    const app = defineApp({
      name: 't',
      version: '0.1.0',
      summary: 'a tool',
      commands: {
        config: configCommands({
          ...store,
          keys: ['workspace.color'],
          resolveKey: (key) => (key === 'workspace.color' ? key : undefined),
        }),
      },
    })
    const r = await runApp(app, ['config', 'get', `workspace.color${END}`])
    expect(r.exit).toBe(2)
    expect(r.err).toContain('unknown setting: workspace.color; did you mean workspace.color?')
  })

  test('config explain of a merged object', async () => {
    const app = defineApp({
      name: 't',
      version: '0.1.0',
      summary: 'a tool',
      commands: {
        config: configCommands({
          ...store,
          async list() {
            return { settings: [{ key: 'a', value: { x: 1, y: 2 }, source: 'project' }] }
          },
          async explain() {
            return {
              layers: [
                { layer: `user${END}`, set: true, value: { x: 1 } },
                { layer: `project${END}`, set: true, value: { y: 2 } },
              ],
            }
          },
        }),
      },
    })
    const { out } = await runApp(app, ['config', 'explain', 'a'])
    expect(out.split('\n')[0]).toBe('a = {"x":1,"y":2}  (merged from user and project)')
    const json = (await runApp(app, ['config', 'explain', 'a', '--json'])).json()
    expect(json).toMatchObject({ reason: `merged from user${END} and project${END}` })
  })

  test('config list and config path', async () => {
    const listed = await text('list')
    expect(listed.out).toBe('a  ["\\u009d","b"]  (project)\n')
    expect(listed.err).toBe(LOCATION)
    expect((await text('path')).out).toBe(LOCATION)
  })
})

describe('a plain Error that quotes a repository file', () => {
  const ESC = '\u001b'
  const C1_CSI = '\u009b'
  // V8's JSON.parse message quotes the bad text, escape sequences and all.
  function fileStore() {
    const dir = mkdtempSync(join(tmpdir(), 'cli-tool-config-'))
    const file = join(dir, 'config.json')
    writeFileSync(file, `{"a": tru${ESC}]0;pwned${ESC}\\${ESC}[2J${C1_CSI}31m}`)
    const store = memoryStore()
    store.list = async () => {
      JSON.parse(readFileSync(file, 'utf8'))
      return { settings: [] }
    }
    return store
  }

  test('prints a safe line on stderr, exit 1', async () => {
    const r = await runApp(appWith(fileStore()), ['config', 'list'])
    expect(r.exit).toBe(1)
    expect(r.out).toBe('')
    expect(r.err).toMatch(/^t: Unexpected token/)
    expect(r.err).not.toContain(ESC)
    expect(r.err).not.toContain(C1_CSI)
  })

  test('under --json and --output jsonl, also prints a safe error document', async () => {
    for (const mode of [['--json'], ['--output', 'json']]) {
      const r = await runApp(appWith(fileStore()), ['config', 'list', ...mode])
      expect(r.exit).toBe(1)
      const doc = r.json<{ kind: string; code: string; message: string }>()
      expect(doc).toMatchObject({ kind: 'error', code: 'error', exit: 1 })
      expect(doc.message).not.toContain(ESC)
      expect(doc.message).not.toContain(C1_CSI)
      expect(r.out).not.toContain(C1_CSI)
      expect(r.err).not.toContain(ESC)
    }
  })

  test('runMain strips controls from an error that escapes main', async () => {
    const ctx = captureContext()
    const saved = process.exitCode
    await runMain(
      () => {
        throw new Error(`bad ${ESC}]0;pwned${ESC}\\ ${C1_CSI}2J file`)
      },
      { name: 't', context: ctx, argv: [] },
    )
    expect(process.exitCode).toBe(1)
    process.exitCode = saved
    expect(ctx.io.err).toBe('t: bad   file\n')
  })
})

describe('config edge cases', () => {
  test('a number too large for JSON is a usage error', async () => {
    const r = await runApp(appWith(), ['config', 'set', 'discovery', '1e400'])
    expect(r.exit).toBe(2)
    expect(r.err).toContain('1e400 is too large for a number')
  })

  test('get of a key more than one level above the listed ones nests them', async () => {
    const store = memoryStore()
    store.list = async () => ({
      settings: [
        { key: 'a.b', value: { x: 1, y: 1 }, source: 'user' },
        { key: 'a.b.y', value: 2, source: 'project' },
        { key: 'a.c.d', value: [3], source: 'user' },
      ],
    })
    const r = await runApp(appWith(store), ['config', 'get', 'a', '--json'])
    expect(r.json()).toMatchObject({ value: { b: { x: 1, y: 2 }, c: { d: [3] } } })
    expect(r.json()).toMatchObject({ source: 'user,project' })
  })

  test('get of a key above a listed one keeps a __proto__ part as a key', async () => {
    const store = memoryStore()
    store.list = async () => ({
      settings: [{ key: 'a.__proto__', value: 1, source: 'user' }],
    })
    const r = await runApp(appWith(store), ['config', 'get', 'a', '--json'])
    expect(r.json()).toMatchObject({ key: 'a', value: { ['__proto__']: 1 } })
    expect(Object.hasOwn(r.json<{ value: object }>().value, '__proto__')).toBe(true)
  })
})

describe('runApp', () => {
  test('a run without overrides sees a scratch home and directory, not the real ones', async () => {
    const seen: { cwd: string; home: string | undefined }[] = []
    const store = memoryStore()
    store.list = async (ctx) => {
      seen.push({ cwd: ctx.cwd, home: ctx.env['HOME'] })
      return { settings: [] }
    }
    await runApp(appWith(store), ['config', 'list'])
    expect(seen[0]!.cwd).not.toBe(process.cwd())
    expect(seen[0]!.home).toBeDefined()
    expect(seen[0]!.home).not.toBe(process.env['HOME'])
    expect(seen[0]!.home!.startsWith(tmpdir()) || seen[0]!.home!.includes('cli-tool-run-')).toBe(
      true,
    )
  })

  test('checks the document under --output json as under --json', async () => {
    const { defineCommand } = await import('../src/command/index.ts')
    const { z } = await import('zod')
    const app = defineApp({
      name: 't',
      version: '0',
      summary: 's',
      commands: {
        lie: defineCommand({
          summary: 'lie',
          output: z.object({ n: z.number() }),
          run: () => ({ n: 'one' as unknown as number }),
        }),
      },
    })
    for (const mode of [['--json'], ['--output', 'json'], ['--output=json']]) {
      await expect(runApp(app, ['lie', ...mode])).rejects.toThrow('does not match its schema')
    }
  })

  test('picks the schema by path when two commands share a kind', async () => {
    const { defineCommand } = await import('../src/command/index.ts')
    const { z } = await import('zod')
    const app = defineApp({
      name: 't',
      version: '0',
      summary: 's',
      commands: {
        a: defineCommand({
          summary: 'a',
          kind: 'same',
          output: z.object({ n: z.number() }),
          run: () => ({ n: 1 }),
        }),
        b: defineCommand({
          summary: 'b',
          kind: 'same',
          output: z.object({ s: z.string() }),
          run: () => ({ s: 'x' }),
        }),
      },
    })
    await expect(runApp(app, ['b', '--json'])).resolves.toMatchObject({ exit: 0 })
    await expect(runApp(app, ['a', '--json'])).resolves.toMatchObject({ exit: 0 })
  })
})

describe('trust --scope with a service parseScope', () => {
  test('the service reads the scope, and its refusal is a usage error', async () => {
    const { parseTrustScope } = await import('@osdlc/trust-repo')
    const svc = { ...trustService(), parseScope: parseTrustScope }
    const app = appWith(memoryStore(), svc)
    const ok = await runApp(app, ['trust', '--show', '--scope', ' moon ', '--json'], { cwd: '/a' })
    expect(ok.json()).toMatchObject({ roots: [{ scope: 'moon' }] })
    for (const scope of ['*', '']) {
      const r = await runApp(app, ['trust', '--scope', scope], { cwd: '/a' })
      expect(r.exit).toBe(2)
    }
  })
})

describe('trust --scope help', () => {
  test('scopeHelp replaces the generic help of --scope', async () => {
    const app = defineApp({
      name: 'tooly',
      version: '1.0.0',
      summary: 'a test tool',
      commands: {
        trust: trustCommand(trustService(), { scopeHelp: 'a tool id, as "tooly tools" lists it' }),
      },
    })
    const r = await runApp(app, ['help', 'trust'])
    expect(r.out).toContain('a tool id, as "tooly tools" lists it')
    expect(r.out).not.toContain('such as one tool')
  })
})

describe('trust with a repository', () => {
  /** A service whose grants are keyed on `req.repo` when set, else the working directory. */
  async function repoService() {
    const { parseTrustRepo } = await import('@osdlc/trust-repo')
    const marked = new Set<string>()
    const requests: { method: string; repo?: string; scope?: string }[] = []
    const keyOf = (ctx: { cwd: string }, repo?: string): string => repo ?? ctx.cwd
    const entry = (key: string, repo?: string, scope?: string): TrustEntry => ({
      root: key,
      trusted: marked.has(`${key}\0${scope ?? '*'}`),
      by: marked.has(`${key}\0${scope ?? '*'}`) ? 'marker' : null,
      ...(repo !== undefined ? { kind: 'repo' as const } : {}),
      ...(scope !== undefined ? { scope } : {}),
    })
    const service: TrustService = {
      scopes: true,
      parseRepo: parseTrustRepo,
      async trust(ctx, req) {
        requests.push({ method: 'trust', ...req })
        const id = `${keyOf(ctx, req.repo)}\0${req.scope ?? '*'}`
        const changed = !marked.has(id)
        marked.add(id)
        return { ...entry(keyOf(ctx, req.repo), req.repo, req.scope), changed }
      },
      async untrust(ctx, req) {
        requests.push({ method: 'untrust', ...req })
        const changed = marked.delete(`${keyOf(ctx, req.repo)}\0${req.scope ?? '*'}`)
        return { ...entry(keyOf(ctx, req.repo), req.repo, req.scope), changed }
      },
      async show(ctx, req) {
        requests.push({ method: 'show', ...req })
        return entry(keyOf(ctx, req.repo), req.repo, req.scope)
      },
      async list(_ctx, req) {
        requests.push({ method: 'list', ...req })
        return []
      },
      async untrustAll(ctx, req) {
        requests.push({ method: 'untrustAll', ...req })
        const key = keyOf(ctx, req.repo)
        const removed = [...marked].filter((id) => id.startsWith(`${key}\0`))
        for (const id of removed) marked.delete(id)
        return {
          root: key,
          removed: removed.map((id) => {
            const scope = id.split('\0')[1]
            return entry(key, req.repo, scope === '*' ? undefined : scope)
          }),
        }
      },
    }
    return { service, marked, requests }
  }

  test('each mode acts on the repository named, read by the service', async () => {
    const { service, marked, requests } = await repoService()
    const app = appWith(memoryStore(), service)
    const granted = await runApp(app, ['trust', 'GitHub.com/Acme/API', '--json'], { cwd: '/repo' })
    expect(granted.json()).toMatchObject({
      action: 'trust',
      changed: true,
      roots: [{ root: 'github.com/acme/api', kind: 'repo', trusted: true }],
    })
    expect(marked.has('/repo\0*')).toBe(false)
    expect(
      (await runApp(app, ['trust', '--show', 'github.com/acme/api'], { cwd: '/repo' })).out,
    ).toBe('trusted github.com/acme/api (by marker)\n')
    await runApp(app, ['trust', 'github.com/acme/api', '--scope', 'just'], { cwd: '/repo' })
    expect(marked.has('github.com/acme/api\0just')).toBe(true)
    const untrusted = await runApp(app, ['trust', '--untrust', 'github.com/acme/api'])
    expect(untrusted).toMatchObject({ exit: 0, out: 'untrusted github.com/acme/api\n' })
    const all = await runApp(app, ['trust', '--untrust-all', 'github.com/acme/api', '--json'])
    expect(all.json()).toMatchObject({
      action: 'untrust-all',
      changed: true,
      roots: [{ root: 'github.com/acme/api', kind: 'repo' }],
    })
    expect(marked.size).toBe(0)
    expect(requests.map((r) => `${r.method} ${r.repo ?? '-'} ${r.scope ?? '-'}`)).toEqual([
      'trust github.com/acme/api -',
      'show github.com/acme/api -',
      'trust github.com/acme/api just',
      'untrust github.com/acme/api -',
      'untrustAll github.com/acme/api -',
    ])
  })

  test('with no repository the working directory is still the default', async () => {
    const { service, marked, requests } = await repoService()
    const app = appWith(memoryStore(), service)
    expect((await runApp(app, ['trust'], { cwd: '/repo' })).out).toBe('trusted /repo\n')
    expect(marked.has('/repo\0*')).toBe(true)
    expect(requests).toEqual([{ method: 'trust' }])
  })

  test('a repository the service refuses is a usage error, and nothing is granted', async () => {
    const { service, marked } = await repoService()
    const app = appWith(memoryStore(), service)
    for (const bad of ['github.com/acme', '/srv/acme/api', 'c:/acme/api', 'github.com/../api']) {
      const r = await runApp(app, ['trust', bad], { cwd: '/repo' })
      expect(r.exit, bad).toBe(2)
      expect(r.err, bad).toContain('repository: trust repository must be host/owner/name')
    }
    expect(marked.size).toBe(0)
  })

  test('a word after -- is a usage error, and nothing is granted', async () => {
    const { service, marked, requests } = await repoService()
    const app = appWith(memoryStore(), service)
    for (const args of [
      ['trust', '--', 'github.com/acme/api'],
      ['trust', 'github.com/acme/api', '--', 'x'],
    ]) {
      const r = await runApp(app, args, { cwd: '/repo' })
      expect(r.exit, args.join(' ')).toBe(2)
      expect(r.err).toContain('trust takes no words after --')
    }
    const svc = trustService()
    const plain = await runApp(appWith(memoryStore(), svc), ['trust', '--', 'x'], { cwd: '/repo' })
    expect(plain.exit).toBe(2)
    expect(marked.size + svc.marked.size).toBe(0)
    expect(requests).toEqual([])
  })

  test('--list takes no repository', async () => {
    const { service } = await repoService()
    const r = await runApp(appWith(memoryStore(), service), ['trust', '--list', 'github.com/a/b'])
    expect(r.exit).toBe(2)
    expect(r.err).toContain('--list lists every grant; leave out the repository')
  })

  test('a service without parseRepo takes no repository, so the working directory is never granted in its place', async () => {
    const svc = trustService()
    const r = await runApp(appWith(memoryStore(), svc), ['trust', 'github.com/acme/api'], {
      cwd: '/repo',
    })
    expect(r.exit).toBe(2)
    expect(svc.marked.size).toBe(0)
    const help = await runApp(appWith(memoryStore(), svc), ['help', 'trust'])
    expect(help.out).not.toContain('repository>')
    expect(help.out).not.toContain('host/owner/name')
  })

  test('help names the argument, and an adapter passes it as `repository`', async () => {
    const { service, requests } = await repoService()
    const app = appWith(memoryStore(), service)
    const help = await runApp(app, ['help', 'trust'])
    expect(help.out).toContain('[repository]')
    expect(help.out).toContain('host/owner/name, such as github.com/acme/api')
    const called = await app.call(
      ['trust'],
      { show: true, repository: 'github.com/acme/api' },
      { cwd: '/repo', env: {} },
      { surface: 'mcp' },
    )
    expect(called).toMatchObject({ document: { roots: [{ root: 'github.com/acme/api' }] } })
    // Granting stays cli-only through an adapter, for a repository too.
    const grant = await app.call(
      ['trust'],
      { repository: 'github.com/acme/api' },
      { cwd: '/repo', env: {} },
      { surface: 'mcp' },
    )
    expect(grant.status).toBe('refused')
    expect(requests.map((r) => r.method)).toEqual(['show'])
  })
})

describe('config over a store with a camelCase layer and unset settings', () => {
  const store: ConfigStore = {
    ...memoryStore(),
    layers: ['user', 'projectLocal'],
    defaultLayer: 'user',
    async list() {
      return {
        settings: [
          { key: 'runners.order', value: undefined, source: 'default' },
          { key: 'web.port', value: 80, source: 'user' },
          { key: 'web.host', value: undefined, source: 'default' },
        ],
      }
    },
  }
  const app = defineApp({
    name: 't',
    version: '0.1.0',
    summary: 'a tool',
    commands: { config: configCommands(store) },
  })

  test('two layer flags are named as they are typed', async () => {
    const r = await runApp(app, ['config', 'set', '--user', '--project-local', 'k', 'v'])
    expect(r.exit).toBe(2)
    expect(r.err).toContain('--user and --project-local name different files')
  })

  test('get of a key above settings with no value exits 1, as get of each does', async () => {
    for (const key of ['runners', 'runners.order']) {
      const r = await runApp(app, ['config', 'get', key])
      expect([r.exit, r.out]).toEqual([1, ''])
      expect(r.err).toContain(`no value for ${key}`)
    }
  })

  test('get of a key above some set settings gives those, from their layers', async () => {
    const r = await runApp(app, ['config', 'get', 'web', '--json'])
    expect(r.json()).toMatchObject({ key: 'web', value: { port: 80 }, source: 'user' })
  })
})
