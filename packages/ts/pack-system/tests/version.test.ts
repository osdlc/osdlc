// The package, the pack source and the generated pack.json carry one version, and
// `stamp-version` keeps them in step. A consumer's `requires` range is checked against the one in
// pack.json.
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

const DIR = join(import.meta.dirname, '..')
const FILES = ['package.json', 'src/pack.yaml', 'src/generated/pack.json']

const texts = (dir: string) => FILES.map((path) => readFileSync(join(dir, path), 'utf8'))
const versions = (dir: string) => {
  const [pkg, source, generated] = texts(dir) as [string, string, string]
  return [JSON.parse(pkg), parse(source), JSON.parse(generated)].map(
    (v: { version: string }) => v.version,
  )
}

test('package.json, pack.yaml and generated/pack.json have the same version', () => {
  expect(new Set(versions(DIR)).size).toBe(1)
})

describe('stamp-version', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pack-system-stamp-'))
    mkdirSync(join(dir, 'src/generated'), { recursive: true })
    for (const path of FILES) cpSync(join(DIR, path), join(dir, path))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const stamp = (...args: string[]) =>
    spawnSync(process.execPath, [join(DIR, 'scripts/stamp-version.mjs'), ...args], {
      cwd: dir,
      encoding: 'utf8',
    })
  const bump = () => {
    const path = join(dir, 'package.json')
    const pkg = JSON.parse(readFileSync(path, 'utf8')) as object
    writeFileSync(path, JSON.stringify({ ...pkg, version: '9.8.7' }))
  }

  test('writes the package.json version into both files, and nothing else', () => {
    const before = texts(dir)
    bump()
    const manifest = texts(dir)[0]
    expect(stamp().status).toBe(0)
    expect(texts(dir)[0]).toBe(manifest)
    expect(versions(dir)).toEqual(['9.8.7', '9.8.7', '9.8.7'])
    const old = (JSON.parse(before[0]!) as { version: string }).version
    expect(texts(dir).slice(1)).toEqual([
      before[1]!.replace(`version: ${old}`, 'version: 9.8.7'),
      before[2]!.replace(`"version": "${old}"`, '"version": "9.8.7"'),
    ])
  })

  test('--check passes when the files agree', () => {
    expect(stamp('--check')).toMatchObject({ status: 0, stderr: '' })
  })

  test('--check names each stale file, exits 1 and writes nothing', () => {
    bump()
    const before = texts(dir)
    const run = stamp('--check')
    expect(run.status).toBe(1)
    expect(run.stderr).toContain('src/pack.yaml')
    expect(run.stderr).toContain('src/generated/pack.json')
    expect(texts(dir)).toEqual(before)
  })

  test.each([
    ['write', []],
    ['--check', ['--check']],
  ])('fails when pack.yaml has no version line (%s)', (_mode, args) => {
    const path = join(dir, 'src/pack.yaml')
    writeFileSync(path, readFileSync(path, 'utf8').replace(/^version: .*\n/m, ''))
    const run = stamp(...args)
    expect(run.status).toBe(1)
    expect(run.stderr).toContain('no `version:` line')
  })
})
