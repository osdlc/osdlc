// What `story-shots --update` deletes once every shot is taken. The command
// itself runs in Docker: tests/story-shots.sh.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'

const script = fileURLToPath(new URL('../src/runner/prune.sh', import.meta.url))
let work: string
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'prune-'))
})
afterEach(() => rmSync(work, { recursive: true, force: true }))

/** Prunes `baselines` after a run that shot `shots`, and returns the ones left. */
function prune(baselines: string[], shots: string[], include = '', exclude = ''): string[] {
  for (const name of baselines) writeFileSync(join(work, `${name}.png`), '')
  const list = join(work, 'shots.txt')
  writeFileSync(list, shots.map((name) => `${name}.png\n`).join(''))
  const run = spawnSync(
    'bash',
    [
      '-c',
      'set -euo pipefail; source "$0"; prune_baselines "$@"; echo done',
      script,
      work,
      list,
      include,
      exclude,
    ],
    { encoding: 'utf8' },
  )
  // The container script goes on after the prune under `set -e`.
  expect(run).toMatchObject({ status: 0, stdout: 'done\n', stderr: '' })
  return readdirSync(work)
    .filter((name) => name.endsWith('.png'))
    .map((name) => name.slice(0, -'.png'.length))
    .sort()
}

it('deletes every baseline it did not shoot when there is no filter', () => {
  expect(
    prune(
      ['a--b--dark', 'a--b--light', 'a--gone--light', 'a--b--light--narrow'],
      ['a--b--dark', 'a--b--light'],
    ),
  ).toEqual(['a--b--dark', 'a--b--light'])
})

it('keeps the baselines of a story the include prefix does not cover', () => {
  // `a--wide-` leaves out `a--wide`, though it starts the name `a--wide--light.png`.
  const kept = ['a--wide--dark', 'a--wide--light', 'a--wide--light--narrow']
  expect(prune([...kept, 'a--wide-gone--light'], [], 'a--wide-')).toEqual(kept)
})

it('deletes a covered story’s old baseline that only its file name would exclude', () => {
  expect(prune(['a--wide--light', 'a--wide-x--light'], [], '', 'a--wide-')).toEqual([
    'a--wide-x--light',
  ])
})

it('reads the id of a story named like a theme or narrow', () => {
  expect(
    prune(['a--dark--light', 'a--narrow--light', 'a--x--light'], [], 'a--dark,a--narrow'),
  ).toEqual(['a--x--light'])
})

it('has nothing to do in an empty folder', () => {
  expect(prune([], [])).toEqual([])
})
