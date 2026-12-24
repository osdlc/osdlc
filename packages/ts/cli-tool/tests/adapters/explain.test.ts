import { expect, test } from 'vitest'

import { defineApp } from '../../src/command/index.ts'
import {
  configCommands,
  type ConfigLayerValue,
  type ConfigSetting,
} from '../../src/config-command.ts'
import { runApp } from '../../src/testing.ts'
import { fixture } from './fixture.ts'

/** An app whose `config explain runners` has these layers and whose `list` gives these settings. */
function layered(layers: ConfigLayerValue[], settings: ConfigSetting[]) {
  return defineApp({
    name: 't',
    version: '0',
    summary: 's',
    commands: {
      config: configCommands({
        layers: ['project'],
        defaultLayer: 'project',
        list: async () => ({ settings, warnings: ['from list'] }),
        locations: async () => [],
        set: async () => ({ file: '', value: null }),
        unset: async () => ({ file: '', removed: false }),
        explain: async () => ({ layers }),
      }),
    },
  })
}

test('explain: the highest layer that sets the key wins', async () => {
  const { app } = fixture()
  const run = await runApp(app, ['config', 'explain', 'discovery', '--json'])
  expect(run.exit).toBe(0)
  expect(run.json()).toEqual({
    schemaVersion: 1,
    kind: 'config-explain',
    key: 'discovery',
    value: 'git',
    source: 'project',
    reason: 'project is the highest layer that sets it',
    layers: [
      { layer: 'default', set: true, value: 'auto', allowed: true, won: false },
      { layer: 'user', set: false, allowed: true, won: false, file: '/u.json' },
      { layer: 'project', set: true, value: 'git', allowed: true, won: true, file: '/p.json' },
      { layer: 'env', set: false, allowed: true, won: false, envVar: 'T_DISCOVERY' },
      { layer: 'flag', set: false, allowed: true, won: false },
    ],
  })
})

test('explain: an environment variable beats the files', async () => {
  const { app } = fixture()
  const run = await runApp(app, ['config', 'explain', 'discovery', '--json'], {
    env: { T_DISCOVERY: 'off' },
  })
  expect(run.json()).toMatchObject({ value: 'off', source: 'env' })
})

test('explain: a layer that may not set the key is ignored, and the reason says so', async () => {
  const { app } = fixture()
  const run = await runApp(app, ['config', 'explain', 'trust.paths', '--json'])
  const doc = run.json<{ source: string; value: unknown; reason: string; layers: unknown[] }>()
  expect(doc.source).toBe('user')
  expect(doc.value).toEqual(['/home/**'])
  expect(doc.reason).toBe(
    'user is the highest layer allowed to set it; project is ignored (a project file may not set it)',
  )
  expect(doc.layers[2]).toMatchObject({ layer: 'project', set: true, allowed: false, won: false })
})

test('explain: the text form marks the winner and the ignored layer', async () => {
  const { app } = fixture()
  const run = await runApp(app, ['config', 'explain', 'trust.paths'])
  expect(run.out).toBe(
    'trust.paths = ["/home/**"]  (user is the highest layer allowed to set it; project is ignored (a project file may not set it))\n' +
      '  default  []            overridden\n' +
      '  user     ["/home/**"]  wins\n' +
      '  project  ["/**"]       ignored: a project file may not set it\n' +
      '  env      -\n' +
      '  flag     -\n',
  )
})

test('explain: no layer setting the key prints the answer and exits 1', async () => {
  const { app } = fixture()
  const run = await runApp(app, ['config', 'explain', 'extra', '--json'])
  expect(run.exit).toBe(1)
  const doc = run.json()
  expect(doc).toMatchObject({ key: 'extra', source: null, reason: 'no layer sets it' })
  expect('value' in doc).toBe(false)
})

test('explain: an unknown key is a usage error with a did-you-mean', async () => {
  const { app } = fixture()
  const run = await runApp(app, ['config', 'explain', 'discovry'])
  expect(run.exit).toBe(2)
  expect(run.err).toContain('unknown setting discovry; did you mean discovery?')
})

test('explain is there only when the store can explain', async () => {
  const { app } = fixture()
  expect(app.paths().map((p) => p.join(' '))).toContain('config explain')
})

test('explain: when only a layer that may not set the key sets it, the reason says so', async () => {
  const { configCommands } = await import('../../src/config-command.ts')
  const { defineApp } = await import('../../src/command/index.ts')
  const app = defineApp({
    name: 't',
    version: '0',
    summary: 's',
    commands: {
      config: configCommands({
        layers: ['project'],
        defaultLayer: 'project',
        list: async () => ({ settings: [] }),
        locations: async () => [],
        set: async () => ({ file: '', value: null }),
        unset: async () => ({ file: '', removed: false }),
        explain: async () => ({
          layers: [
            { layer: 'default', set: false },
            { layer: 'project', set: true, value: 1, allowed: false, note: 'user only' },
          ],
        }),
      }),
    },
  })
  const run = await runApp(app, ['config', 'explain', 'k', '--json'])
  expect(run.exit).toBe(1)
  expect(run.json()).toMatchObject({
    source: null,
    reason: 'no layer allowed to set it sets it; project is ignored (user only)',
  })
})

test('explain: when only the default sets the key, the reason says the default applies', async () => {
  const { app } = fixture()
  expect((await runApp(app, ['config', 'unset', 'discovery', '--project'])).exit).toBe(0)
  const run = await runApp(app, ['config', 'explain', 'discovery', '--json'])
  expect(run.json()).toMatchObject({
    source: 'default',
    reason: 'no file, environment variable or flag sets it, so the default applies',
  })
})

test('explain: an object is the merged value, and names each layer it came from', async () => {
  const app = layered(
    [
      { layer: 'default', set: true, value: { order: [], disabled: [], timeout: 30 } },
      { layer: 'user', set: true, value: { disabled: ['moon'], timeout: 10 } },
      { layer: 'project', set: true, value: { order: ['just'], timeout: 500 } },
      { layer: 'env', set: true, value: { order: ['make'] }, allowed: false, note: 'files only' },
    ],
    [
      { key: 'runners.order', value: ['just'], source: 'project' },
      { key: 'runners.disabled', value: ['moon'], source: 'user' },
      // The store ignores the project's: it is above the user's.
      { key: 'runners.timeout', value: 10, source: 'user' },
    ],
  )
  const text = await runApp(app, ['config', 'explain', 'runners'])
  expect(text).toMatchObject({ exit: 0, err: '' })
  expect(text.out).toBe(
    'runners = {"order":["just"],"disabled":["moon"],"timeout":10}  (merged from user and project; env is ignored (files only))\n' +
      '  default  {"order":[],"disabled":[],"timeout":30}  overridden\n' +
      '  user     {"disabled":["moon"],"timeout":10}       merged\n' +
      '  project  {"order":["just"],"timeout":500}         merged\n' +
      '  env      {"order":["make"]}                       ignored: files only\n',
  )
  const get = await runApp(app, ['config', 'get', 'runners', '--json'])
  const json = await runApp(app, ['config', 'explain', 'runners', '--json'])
  const doc = json.json<{ value: unknown; source: string; layers: { won: boolean }[] }>()
  expect(doc.value).toEqual(get.json<{ value: unknown }>().value)
  expect(doc.source).toBe('user,project')
  expect(doc.layers.map((l) => l.won)).toEqual([false, true, true, false])
})

test('explain: a store that replaces an object whole has one winner', async () => {
  const app = layered(
    [
      { layer: 'default', set: true, value: { a: 1, b: 1 } },
      { layer: 'user', set: true, value: { b: 1 } },
    ],
    [{ key: 'runners', value: { b: 1 }, source: 'user' }],
  )
  const run = await runApp(app, ['config', 'explain', 'runners', '--json'])
  expect(run.json()).toMatchObject({
    value: { b: 1 },
    source: 'user',
    reason: 'user is the highest layer that sets it',
  })
})

test('explain: an object says when part of it is a default, or none of it is the highest layer', async () => {
  const filled = layered(
    [
      { layer: 'default', set: false },
      // The store reads '5' as 5.
      { layer: 'user', set: true, value: { limit: '5', deep: { on: true } } },
      { layer: 'project', set: true, value: { deep: {} } },
    ],
    [{ key: 'runners', value: { limit: 5, deep: { on: true }, mode: 'auto' }, source: 'user' }],
  )
  const run = await runApp(filled, ['config', 'explain', 'runners', '--json'])
  expect(run.json()).toMatchObject({
    value: { limit: 5, deep: { on: true }, mode: 'auto' },
    source: 'user',
    reason: 'every value in it comes from user; what no layer sets is at its default',
  })
})

test('explain: an object the listing does not have stays as the layer says it', async () => {
  const app = layered([{ layer: 'user', set: true, value: { a: 1 } }], [])
  const run = await runApp(app, ['config', 'explain', 'runners', '--json'])
  expect(run.json()).toMatchObject({ value: { a: 1 }, source: 'user' })
})
