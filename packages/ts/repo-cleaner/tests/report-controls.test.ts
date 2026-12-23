/** What a report prints of names, paths and git's words carries no terminal control. */

import { afterEach, expect, test } from 'vitest'
import { realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { makeBareAndWorker } from '@osdlc/typed-git/testing'

import { sh } from './helpers.ts'
import { renderCommands, renderRepo, renderSummary, renderText } from '../src/render.ts'
import { sweep } from '../src/sweep.ts'
import { main } from '../src/cli.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

test('a worktree path, a target and an error hold no terminal control in a report', () => {
  const pair = makeBareAndWorker()
  cleanups.push(pair.cleanup)
  const root = pair.worker.dir
  sh(root, ['commit', '-q', '--allow-empty', '-m', 'initial'])
  sh(root, ['push', '-q', '-u', 'origin', 'main'])
  // An OSC sequence that sets the window title, then a clear-screen.
  const worktree = join(pair.parent, 'wt\x1b]0;title\x07\x1b[2J-end')
  sh(root, ['worktree', 'add', '-q', '-b', 'topic', worktree, 'main'])
  writeFileSync(join(worktree, 'new.txt'), 'new\n')

  const s = sweep([root, 'gone\x1b[2J'], { cwd: root })
  const row = s.repos[0]!.rows.find((r) => r.name === realpathSync(worktree))!
  expect(row).toMatchObject({ kind: 'worktree', verdict: 'review' })
  const failed = { ...s.repos[0]!, path: '/r\x1b[2J', repo: null, error: 'fatal: a\x1b[2J\nb' }

  for (const text of [renderText(s), renderSummary(s), renderRepo(failed)]) {
    expect([...text].filter((c) => c === '\x07' || c === '\x1b')).toEqual([])
  }
  expect(renderText(s)).toContain('wt-end')
  expect(renderText(s)).toMatch(/^ {2}gone {3}not a directory$/m)
  expect(renderRepo(failed)).toBe('/r\n  error: fatal: a\nb')
  // A script gets the path as it is.
  const deletable = { ...row, verdict: 'delete' as const, risks: [] }
  expect(renderCommands({ ...s, repos: [{ ...s.repos[0]!, rows: [deletable] }] })[0]).toContain(
    '\x1b[2J-end',
  )
})

test('an error line on stderr holds none either', async () => {
  const pair = makeBareAndWorker()
  cleanups.push(pair.cleanup)
  let err = ''
  const code = await main(['clean', '--plan', 'no\x1b[2Jplan.json', '-y'], {
    cwd: pair.worker.dir,
    env: { CI: '1' },
    io: { stdout: () => {}, stderr: (text) => void (err += text) },
  })
  expect(code).toBe(1)
  expect(err).toContain('noplan.json')
  expect(err).not.toContain('\x1b')
})

test('the risk question of `clean -i` holds none either', async () => {
  const pair = makeBareAndWorker()
  cleanups.push(pair.cleanup)
  const root = pair.worker.dir
  sh(root, ['commit', '-q', '--allow-empty', '-m', 'initial'])
  sh(root, ['push', '-q', '-u', 'origin', 'main'])
  const worktree = join(pair.parent, 'wt\x1b[2J-end')
  sh(root, ['worktree', 'add', '-q', '-b', 'topic', worktree, 'main'])
  writeFileSync(join(worktree, 'new.txt'), 'new\n')
  const asked: string[] = []
  await main(
    ['clean', '-i'],
    { cwd: root, env: { HOME: pair.parent }, io: { stdout: () => {}, stderr: () => {} } },
    {
      checklist: (_q, items) => items.flatMap((item, i) => (item.label.includes('wt') ? [i] : [])),
      confirm: (question) => {
        asked.push(question)
        return false
      },
    },
  )
  expect(asked[0]).toContain('wt-end carries discard-changes')
  expect(asked.join('')).not.toContain('\x1b')
})
