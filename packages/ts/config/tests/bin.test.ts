/**
 * The `osdlc-config` command, through `main`, with its output captured.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { main } from '../src/bin.ts'

let dir: string
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'osdlc-bin-')))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function write(rel: string, text: string): void {
  const path = join(dir, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

function run(...argv: string[]): { code: number; out: string; err: string } {
  let out = ''
  let err = ''
  const code = main(
    argv,
    (text) => (out += text),
    (text) => (err += text),
  )
  return { code, out, err }
}

test('check passes a valid project and notes a key it does not know', () => {
  write('osdlc/project.yaml', 'slug: dev\npr-update: {}\n')
  write('osdlc/portfolio.yaml', 'members: []\n')
  const { code, out } = run('check', dir)
  expect(code).toBe(0)
  expect(out).toContain('project.yaml: ok (slug dev)')
  expect(out).toContain('no section known here owns `pr-update`')
  expect(out).toContain('portfolio.yaml: ok')
})

test('check finds the project root from a folder inside it', () => {
  write('osdlc/project.yaml', 'slug: dev\n')
  mkdirSync(join(dir, 'src/deep'), { recursive: true })
  expect(run('check', join(dir, 'src/deep')).out).toContain(`${dir}/osdlc/project.yaml: ok`)
})

test('check exits 14 on a file with problems, and names each', () => {
  write('osdlc/project.yaml', 'slug: Bad\n')
  const { code, err } = run('check', dir)
  expect(code).toBe(14)
  expect(err).toContain('slug: a name is lowercase words joined by `-` (invalid_name)')
})

test('convert prints the plan and writes only with --write', () => {
  write('sdlc/sdlc.yaml', 'slug: dev\nnotify:\n  channel: desktop\n')
  const dry = run('convert', dir)
  expect(dry.code).toBe(0)
  expect(dry.out).toContain('slug: dev')
  expect(dry.out).toContain('notify: how this person is told (workstation)')
  expect(dry.out).toContain('nothing written')
  expect(run('check', dir).out).toContain('not there')

  const wet = run('convert', dir, '--write')
  expect(wet.code).toBe(0)
  expect(wet.out).toContain('written.')
  expect(run('convert', dir).code).toBe(1)
})

test('schema prints a JSON Schema', () => {
  const { code, out } = run('schema', 'portfolio')
  expect(code).toBe(0)
  expect(JSON.parse(out).title).toBe('osdlc portfolio file')
})

test('anything else is a usage error', () => {
  expect(run().code).toBe(2)
  expect(run('schema', 'other').code).toBe(2)
  expect(run('check', dir, '--fix').code).toBe(2)
  expect(run('convert', dir, '--force').err).toContain('Usage:')
})

test('check says so when the folder has no project file', () => {
  const { code, out } = run('check', dir)
  expect(code).toBe(0)
  expect(out).toContain('not there, so every default applies')
})

test('a second folder, or a flag on schema, is a usage error and nothing is written', () => {
  write('sdlc/sdlc.yaml', 'slug: dev\n')
  expect(run('convert', dir, join(dir, 'other'), '--write').code).toBe(2)
  expect(existsSync(join(dir, 'osdlc'))).toBe(false)
  expect(run('schema', 'project', '--bogus').code).toBe(2)
  expect(run('check', dir, dir).code).toBe(2)
})

test('check exits 14 on a portfolio with problems', () => {
  write('osdlc/project.yaml', 'slug: dev\n')
  write('osdlc/portfolio.yaml', 'members:\n  - repo: nope\n')
  const { code, err } = run('check', dir)
  expect(code).toBe(14)
  expect(err).toContain('members.0.repo')
})

test('convert names what blocks it on stderr and exits 1', () => {
  write('sdlc/sdlc.yaml', 'entities: ../sibling\n')
  const { code, err } = run('convert', dir, '--write')
  expect(code).toBe(1)
  expect(err).toContain('cannot convert: `entities: ../sibling` is not a folder of the project')
  expect(existsSync(join(dir, 'osdlc'))).toBe(false)
})
