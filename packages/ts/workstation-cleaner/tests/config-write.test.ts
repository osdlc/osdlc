/** Writing the config: what is kept of the file, what is refused, and what a write never does. */

import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { WriteConflictError } from '@osdlc/etag-write'
import { afterEach, describe, expect, test } from 'vitest'

import { openConfig, writeConfig, type ConfigChange } from '../src/config-write.ts'
import { ConfigError } from '../src/config.ts'
import { BUILT_IN_PLUGINS } from '../src/index.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

/** A folder with `config.json` holding `text`, or with no file. */
function folder(text?: string): { dir: string; file: string } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'workstation-cleaner-write-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'config.json')
  if (text !== undefined) writeFileSync(file, text)
  return { dir, file }
}

const change = (file: string, ...changes: ConfigChange[]): boolean =>
  writeConfig(openConfig(file), changes, BUILT_IN_PLUGINS)

const targets = (...value: string[]): ConfigChange => ({ path: ['targets'], value })

describe('what a write keeps', () => {
  test('a new file, and its folder, hold only the key that was set', () => {
    const { dir } = folder()
    const file = join(dir, 'workstation-cleaner', 'config.json')
    expect(change(file, targets('~/dev'))).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('{\n  "targets": [\n    "~/dev"\n  ]\n}\n')
    expect(readdirSync(join(dir, 'workstation-cleaner'))).toEqual(['config.json'])
  })

  test('the other values, the key order, the indent and an entry for a plugin nobody has stay', () => {
    const { file } = folder(
      '{\n    "plugins": {\n        "ghost": { "a": 1 },\n        "cargo": { "idleHours": 48 }\n    },\n    "ignore": []\n}\n',
    )
    change(file, targets('~/dev'), { path: ['plugins', 'docker', 'keepVolumes'], value: ['pg'] })
    const text = readFileSync(file, 'utf8')
    expect(text).toMatch(/^\{\n {4}"plugins": \{\n {8}"ghost"/)
    expect(Object.entries(JSON.parse(text))).toEqual([
      ['plugins', { ghost: { a: 1 }, cargo: { idleHours: 48 }, docker: { keepVolumes: ['pg'] } }],
      ['ignore', []],
      ['targets', ['~/dev']],
    ])
  })

  test('tabs and CRLF line ends stay', () => {
    const { file } = folder('{\r\n\t"idleHours": 3\r\n}\r\n')
    change(file, { path: ['idleHours'], value: 4 })
    expect(readFileSync(file, 'utf8')).toBe('{\r\n\t"idleHours": 4\r\n}\r\n')
  })

  test('the old text is left as .bak, and both keep the file mode', () => {
    const old = '{ "idleHours": 3 }'
    const { file } = folder(old)
    chmodSync(file, 0o600)
    change(file, { path: ['idleHours'], value: 4 })
    expect(readFileSync(`${file}.bak`, 'utf8')).toBe(old)
    expect([file, `${file}.bak`].map((f) => statSync(f).mode & 0o777)).toEqual([0o600, 0o600])
  })

  test('a symlink stays, and the file it leads to is written, its .bak beside it', () => {
    const { dir, file } = folder()
    const real = join(dir, 'dotfiles.json')
    writeFileSync(real, '{}')
    symlinkSync('dotfiles.json', file)
    change(file, targets('~/dev'))
    expect(lstatSync(file).isSymbolicLink()).toBe(true)
    expect(JSON.parse(readFileSync(real, 'utf8'))).toEqual({ targets: ['~/dev'] })
    expect(readdirSync(dir).sort()).toEqual(['config.json', 'dotfiles.json', 'dotfiles.json.bak'])
  })
})

describe('the edges of a write', () => {
  test('through links to links, the file at the end keeps its mode, and its .bak has it too', () => {
    const { dir, file } = folder()
    const real = join(dir, 'real.json')
    writeFileSync(real, '{}')
    chmodSync(real, 0o640)
    symlinkSync('real.json', join(dir, 'middle.json'))
    symlinkSync('middle.json', file)
    change(file, targets('~/dev'))
    expect([file, join(dir, 'middle.json')].every((f) => lstatSync(f).isSymbolicLink())).toBe(true)
    expect([real, `${real}.bak`].map((f) => statSync(f).mode & 0o777)).toEqual([0o640, 0o640])
  })

  test('a .bak that cannot be replaced: the change is saved, and the error names the old text', () => {
    const { dir, file } = folder('{ "idleHours": 3 }')
    mkdirSync(`${file}.bak`)
    expect(() => change(file, { path: ['idleHours'], value: 4 })).toThrow('was saved, but its old')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ idleHours: 4 })
    const [kept] = readdirSync(dir).filter((f) => /^config\.json\.[0-9a-f]+\.bak$/.test(f))
    expect(readFileSync(join(dir, kept!), 'utf8')).toBe('{ "idleHours": 3 }')
  })

  test('a key named __proto__ is a key like any other', () => {
    const { file } = folder('{}')
    change(file, { path: ['plugins', 'ghost', '__proto__'], value: 1 })
    expect(readFileSync(file, 'utf8')).toContain('"__proto__": 1')
  })
})

describe('removing a key', () => {
  test('set earlier in the same call writes what was checked, and leaves the value given as it was', () => {
    const { file } = folder('{}')
    const value = { a: 1 }
    const ghost = ['plugins', 'ghost']
    change(
      file,
      { path: ghost, value },
      { path: [...ghost, 'b'], value: { c: 1 } },
      { path: [...ghost, 'b', 'c'] },
    )
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ plugins: { ghost: { a: 1 } } })
    expect(value).toEqual({ a: 1 })
  })

  test('takes the objects it leaves empty with it, and no other', () => {
    const { file } = folder('{ "plugins": { "cargo": { "idleHours": 1 }, "node": {} } }')
    change(file, { path: ['plugins', 'cargo', 'idleHours'] })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ plugins: { node: {} } })
    const { file: one } = folder('{ "plugins": { "cargo": { "idleHours": 1 } } }')
    change(one, { path: ['plugins', 'cargo', 'idleHours'] })
    expect(JSON.parse(readFileSync(one, 'utf8'))).toEqual({})
  })

  test('that is not there writes nothing', () => {
    const { file } = folder('{ "plugins": { "node": {} } }')
    expect(change(file, { path: ['idleHours'] })).toBe(false)
    expect(change(file, { path: ['plugins', 'node', 'idleHours'] })).toBe(false)
    expect(existsSync(`${file}.bak`)).toBe(false)
  })
})

describe('what is not written', () => {
  test.each([
    ['not JSON', '{ "targets": ["~/dev"], }', 'cannot read config'],
    ['not an object', '[]', 'not a JSON object'],
    ['an unknown key', '{ "target": [] }', 'target'],
    ['a misspelt plugin key', '{ "plugins": { "cargo": { "idelHours": 1 } } }', 'idelHours'],
  ])('a file that is %s is left alone', (_what, text, said) => {
    const { dir, file } = folder(text)
    expect(() => change(file, targets('~/dev'))).toThrow(ConfigError)
    expect(() => change(file, targets('~/dev'))).toThrow(said)
    expect(readFileSync(file, 'utf8')).toBe(text)
    expect(readdirSync(dir)).toEqual(['config.json'])
  })

  test.each([
    ['past 2^53', '12345678901234567890'],
    ['too large to hold', '1e400'],
    ['too small to hold', '1e-400'],
    ['of too many digits', '0.1234567890123456789012'],
  ])('a file with a number %s, which a write would change, is left alone', (_what, number) => {
    const text = `{ "plugins": { "ghost": { "sizes": [1.5, ${number}] } } }`
    const { file } = folder(text)
    expect(() => change(file, targets('~/dev'))).toThrow(ConfigError)
    expect(() => change(file, targets('~/dev'))).toThrow('plugins.ghost.sizes.1')
    expect(readFileSync(file, 'utf8')).toBe(text)
  })

  test('a number that is only spelt another way does not stop a write', () => {
    const numbers =
      '1e21, 9007199254740992, 123456789012345680000, 1E2, 1.0, -0, 0.10, 1e-7, 5e-324'
    const { file } = folder(`{ "plugins": { "ghost": { "sizes": [${numbers}] } } }`)
    const before = JSON.parse(`[${numbers}]`)
    expect(change(file, targets('~/dev'))).toBe(true)
    const { plugins } = JSON.parse(readFileSync(file, 'utf8'))
    // -0 is written as 0, the same number.
    expect(plugins.ghost.sizes).toEqual(before.map((n: number) => n + 0))
  })

  test('a number the write replaces or removes does not stop it', () => {
    const text = '{ "plugins": { "ghost": { "size": 1e400, "a": 1 } } }'
    const { file } = folder(text)
    change(file, { path: ['plugins', 'ghost', 'size'], value: 1 })
    expect(JSON.parse(readFileSync(file, 'utf8')).plugins.ghost).toEqual({ size: 1, a: 1 })
    writeFileSync(file, text)
    change(file, { path: ['plugins', 'ghost', 'size'] })
    expect(JSON.parse(readFileSync(file, 'utf8')).plugins.ghost).toEqual({ a: 1 })
  })

  test('a file that is not UTF-8 is refused as that, not as edited', () => {
    const { file } = folder()
    const bytes = Buffer.from('{ "targets": ["/data/caf\xe9"] }', 'latin1')
    writeFileSync(file, bytes)
    expect(() => change(file, { path: ['idleHours'], value: 4 })).toThrow('it is not UTF-8 text')
    expect(readFileSync(file)).toEqual(bytes)
  })

  test('a folder, or links that lead in a circle, in place of the file: a ConfigError naming it', () => {
    const { file } = folder()
    mkdirSync(file)
    expect(() => openConfig(file)).toThrow(ConfigError)
    expect(() => openConfig(file)).toThrow(`cannot read config ${file}`)
    const { dir, file: loop } = folder()
    symlinkSync('other.json', loop)
    symlinkSync('config.json', join(dir, 'other.json'))
    expect(() => openConfig(loop)).toThrow(ConfigError)
    expect(readdirSync(dir).sort()).toEqual(['config.json', 'other.json'])
  })

  test('one bad value among good ones saves none', () => {
    const { file } = folder('{}')
    expect(() => change(file, targets('~/dev'), { path: ['idleHours'], value: -1 })).toThrow(
      ConfigError,
    )
    expect(readFileSync(file, 'utf8')).toBe('{}')
  })

  test('a value the file already has writes nothing', () => {
    const { file } = folder('{ "targets": ["~/dev"] }')
    expect(change(file, targets('~/dev'))).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe('{ "targets": ["~/dev"] }')
  })

  test.each([
    ['edited', '{ "idleHours": 9 }'],
    ['removed', null],
  ])('a file %s since it was read is refused, and the last .bak stays', (_what, now) => {
    const { dir, file } = folder('{}')
    writeFileSync(`${file}.bak`, 'older')
    const open = openConfig(file)
    if (now === null) rmSync(file)
    else writeFileSync(file, now)
    expect(() => writeConfig(open, [targets('~/dev')], [])).toThrow(WriteConflictError)
    expect(existsSync(file) ? readFileSync(file, 'utf8') : null).toBe(now)
    expect(readFileSync(`${file}.bak`, 'utf8')).toBe('older')
    expect(readdirSync(dir).filter((f) => /\.[0-9a-f]+\.bak$/.test(f))).toEqual([])
  })

  test('a file made since there was none is refused', () => {
    const { file } = folder()
    const open = openConfig(file)
    writeFileSync(file, '{ "idleHours": 9 }')
    expect(() => writeConfig(open, [targets('~/dev')], [])).toThrow(WriteConflictError)
    expect(readFileSync(file, 'utf8')).toBe('{ "idleHours": 9 }')
  })

  test('a link that leads nowhere is refused, and stays', () => {
    const { dir, file } = folder()
    symlinkSync('gone.json', file)
    expect(() => change(file, targets('~/dev'))).toThrow('a link to a file that does not exist')
    expect(() => change(file, targets('~/dev'))).toThrow(ConfigError)
    expect(readdirSync(dir)).toEqual(['config.json'])
  })
})
