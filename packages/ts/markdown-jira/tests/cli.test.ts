import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnRunner } from '@osdlc/command-seam'
import { afterAll, describe, expect, test } from 'vitest'

import { main, type Io } from '../src/cli.ts'
import { BUNDLE } from './helpers.ts'

const root = mkdtempSync(join(tmpdir(), 'markdown-jira-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** Runs the CLI in-process with real files and the given stdin. */
function run(args: string[], stdin = ''): { code: number; out: string; err: string } {
  let out = ''
  let err = ''
  const io: Io = {
    readFile: (path) => (path === 0 ? stdin : readFileSync(path, 'utf8')),
    writeFile: (path, text) => writeFileSync(path, text),
    stdout: (t) => (out += t),
    stderr: (t) => (err += t),
  }
  return { code: main(args, io), out, err }
}

describe('cli', () => {
  test('reads stdin and writes stdout', () => {
    const r = run([], '# Hi\n')
    expect(r.code).toBe(0)
    expect(r.err).toBe('')
    expect(JSON.parse(r.out)).toMatchObject({ version: 1, type: 'doc' })
  })
  test('reads a file and writes -o', () => {
    const inFile = join(root, 'in.md')
    const outFile = join(root, 'out.json')
    writeFileSync(inFile, '**x**\n<!-- f -->\n')
    const r = run([inFile, '-o', outFile])
    expect(r.code).toBe(0)
    expect(r.out).toBe('')
    const written = readFileSync(outFile, 'utf8')
    expect(JSON.parse(written).content).toHaveLength(1)
    expect(written).not.toContain('<!--')
  })
  test('prints pretty JSON', () => {
    const r = run([], '# Hi\n')
    expect(r.code).toBe(0)
    expect(r.out).toBe(`${JSON.stringify(JSON.parse(r.out), null, 2)}\n`)
    expect(JSON.parse(r.out)).toMatchObject({
      version: 1,
      type: 'doc',
      content: [{ type: 'heading' }],
    })
  })
  test('a missing file fails', () => {
    const r = run([join(root, 'nope.md')])
    expect(r.code).toBe(1)
    expect(r.err).toContain('cannot read')
  })
  test('more than one input file fails', () => {
    const r = run(['a.md', 'b.md'])
    expect(r.code).toBe(2)
    expect(r.err).toContain('at most one input file')
  })
  test('a failed -o write reports and exits 1', () => {
    const inFile = join(root, 'in2.md')
    writeFileSync(inFile, 'x\n')
    const bad = join(root, 'no-such-dir', 'out.json')
    const r = run([inFile, '-o', bad])
    expect(r.code).toBe(1)
    expect(r.err).toContain(`cannot write ${bad}:`)
    expect(r.err).not.toContain('    at ')
  })
  test('an <adf> tag with bad JSON converts as text', () => {
    const r = run([], '<adf>\n{oops}\n</adf>\n')
    expect(r.code).toBe(0)
    expect(r.err).toBe('')
    expect(r.out).toContain('{oops}')
  })
  test('an unknown flag fails with usage', () => {
    const r = run(['--bogus'])
    expect(r.code).toBe(2)
    expect(r.err).toContain('Usage')
  })
})

// The bundle ships to run under plain node, so this runs it with node.
// It runs after `pnpm run bundle`; without a bundle it is skipped.
describe.skipIf(!existsSync(BUNDLE))('the skill bundle', () => {
  const node = spawnRunner('node')
  test('runs under node, reading stdin', () => {
    const r = node.run([BUNDLE], { cwd: root, input: '## Hi\n<!-- f -->\n' })
    expect(r.exitCode).toBe(0)
    expect(JSON.parse(r.stdout).content).toMatchObject([{ type: 'heading' }])
  })
  test('writes ADF to -o', () => {
    const outFile = join(root, 'b.adf.json')
    const r = node.run([BUNDLE, '-o', outFile], {
      cwd: root,
      input: '- [x] a\n',
    })
    expect(r.exitCode).toBe(0)
    expect(JSON.parse(readFileSync(outFile, 'utf8')).content[0].type).toBe('taskList')
  })
  test('a failed -o write exits 1 with a one-line message', () => {
    const bad = join(root, 'no-such-dir', 'out.json')
    const r = node.run([BUNDLE, '-o', bad], { cwd: root, input: 'x\n' })
    expect(r.exitCode).toBe(1)
    expect(r.stderr.trim().split('\n')).toHaveLength(1)
  })
})
