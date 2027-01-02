/**
 * Changing the config file: what the command checks before a write, and that
 * the text and the file are treated as `@osdlc/config-layers` promises. Its own
 * tests cover the editing and the write.
 */

import {
  chmodSync,
  existsSync,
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

import { openConfig, writeConfig, type ConfigChange } from '../src/config-file.ts'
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

  test('everything but the keys named, spacing and an entry for a plugin nobody has included', () => {
    const old =
      '{\n    "plugins": {\n        "ghost": { "size":  12345678901234567890 },\n        "cargo": { "idleHours": 48 }\n    },\n    "ignore": []\n}\n'
    const { file } = folder(old)
    chmodSync(file, 0o600)
    change(file, targets('~/dev'), { path: ['plugins', 'cargo', 'idleHours'], value: 24 })
    expect(readFileSync(file, 'utf8')).toBe(
      old.replace('48', '24').replace('[]\n', '[],\n    "targets": [\n        "~/dev"\n    ]\n'),
    )
    expect(readFileSync(`${file}.bak`, 'utf8')).toBe(old)
    expect([file, `${file}.bak`].map((f) => statSync(f).mode & 0o777)).toEqual([0o600, 0o600])
  })

  test('changes are made in order, and a key removed takes the parent it leaves empty', () => {
    const { file } = folder('{ "plugins": { "cargo": { "idleHours": 1 } } }')
    change(file, targets('~/a'), { path: ['plugins', 'cargo', 'idleHours'] }, targets('~/b'))
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ targets: ['~/b'] })
  })
})

describe('what is not written', () => {
  test.each([
    ['not JSON', '{ "targets": ["~/dev"], }', 'cannot read config'],
    ['not an object', '[]', 'not a JSON object'],
    ['of a key written twice', '{ "ignore": [], "ignore": [] }', 'cannot change config'],
    ['of an unknown key', '{ "target": [] }', 'target'],
    ['of a misspelt plugin key', '{ "plugins": { "cargo": { "idelHours": 1 } } }', 'idelHours'],
  ])('a file that is %s is left alone', (_what, text, said) => {
    const { dir, file } = folder(text)
    expect(() => change(file, targets('~/dev'))).toThrow(ConfigError)
    expect(() => change(file, targets('~/dev'))).toThrow(said)
    expect(readFileSync(file, 'utf8')).toBe(text)
    expect(readdirSync(dir)).toEqual(['config.json'])
  })

  test('a file that is not UTF-8 is refused as that, not as edited', () => {
    const { file } = folder()
    const bytes = Buffer.from('{ "targets": ["/data/caf\xe9"] }', 'latin1')
    writeFileSync(file, bytes)
    expect(() => openConfig(file)).toThrow(ConfigError)
    expect(() => openConfig(file)).toThrow('it is not UTF-8 text')
  })

  test('a file that cannot be changed is refused when it is opened', () => {
    const { dir, file } = folder('{ "ignore": [], "ignore": [] }')
    expect(() => openConfig(file)).toThrow(ConfigError)
    expect(() => openConfig(file)).toThrow('Map keys must be unique')
    const link = join(dir, 'link.json')
    symlinkSync('gone.json', link)
    expect(() => openConfig(link)).toThrow(ConfigError)
    expect(() => openConfig(link)).toThrow('a link to a file that does not exist')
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
  })

  test('one bad value among good ones saves none', () => {
    const { file } = folder('{}')
    expect(() => change(file, targets('~/dev'), { path: ['idleHours'], value: -1 })).toThrow(
      ConfigError,
    )
    expect(readFileSync(file, 'utf8')).toBe('{}')
  })

  test('nothing, when the file has the value already or lacks the key to remove', () => {
    const { file } = folder('{ "targets": ["~/dev"] }')
    expect(change(file, targets('~/dev'), { path: ['idleHours'] })).toBe(false)
    expect(existsSync(`${file}.bak`)).toBe(false)
  })

  test.each([
    ['edited since it was read', '{}', '{ "idleHours": 9 }'],
    ['removed since it was read', '{}', null],
    ['made since there was none', undefined, '{ "idleHours": 9 }'],
  ])('a file %s is refused', (_what, text, now) => {
    const { file } = folder(text)
    const open = openConfig(file)
    if (now === null) rmSync(file)
    else writeFileSync(file, now)
    expect(() => writeConfig(open, [targets('~/dev')], [])).toThrow(WriteConflictError)
    expect(existsSync(file) ? readFileSync(file, 'utf8') : null).toBe(now)
  })
})
