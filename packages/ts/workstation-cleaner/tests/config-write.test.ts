/** Writing the config: what is kept of the file, what is refused, and what a write never does. */

import {
  chmodSync,
  existsSync,
  lstatSync,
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

describe('removing a key', () => {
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
    const { file } = folder('{}')
    writeFileSync(`${file}.bak`, 'older')
    const open = openConfig(file)
    if (now === null) rmSync(file)
    else writeFileSync(file, now)
    expect(() => writeConfig(open, [targets('~/dev')], [])).toThrow(WriteConflictError)
    expect(existsSync(file) ? readFileSync(file, 'utf8') : null).toBe(now)
    expect(readFileSync(`${file}.bak`, 'utf8')).toBe('older')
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
    expect(readdirSync(dir)).toEqual(['config.json'])
  })
})
