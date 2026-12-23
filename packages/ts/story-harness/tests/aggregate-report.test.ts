// The report `story-shots --a11y` and `--walk` end with, run as the container
// runs it.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'

const script = join(import.meta.dirname, '..', 'src', 'runner', 'aggregate-report.ts')
let work: string
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'aggregate-'))
})
afterEach(() => rmSync(work, { recursive: true, force: true }))

const aggregate = (mode: string, results: string) =>
  spawnSync(process.execPath, [script, mode, results], { encoding: 'utf8' })

it('lists every story with violations and counts each rule', () => {
  mkdirSync(join(work, 'a11y'))
  const record = (theme: string) => ({ id: 'a--b', theme, violations: [{ id: 'button-name' }] })
  for (const theme of ['light', 'dark'])
    writeFileSync(join(work, 'a11y', `a--b--${theme}.json`), JSON.stringify(record(theme)))
  const { status, stdout } = aggregate('a11y', work)
  expect(status).toBe(0)
  expect(stdout).toBe('story-a11y: 2 story/theme pairs with violations\n  button-name: 2\n')
  expect(JSON.parse(readFileSync(join(work, 'a11y-report.json'), 'utf8'))).toEqual([
    record('dark'),
    record('light'),
  ])
})

it.each(['a11y', 'walk'])(
  'writes an empty %s report when the run left no results folder',
  (mode) => {
    const results = join(work, 'test-results')
    expect(aggregate(mode, results).status).toBe(0)
    expect(JSON.parse(readFileSync(join(results, `${mode}-report.json`), 'utf8'))).toEqual([])
  },
)
