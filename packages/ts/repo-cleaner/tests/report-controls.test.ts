/** What a report prints of names, paths and git's words carries no terminal control. */

import { afterEach, expect, test, vi } from 'vitest'
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { makeBareAndWorker } from '@osdlc/typed-git/testing'

import { sh } from './helpers.ts'
import { renderCommands, renderRepo, renderSummary, renderText } from '../src/render.ts'
import { sweep } from '../src/sweep.ts'
import { main } from '../src/cli.ts'

// The real `rmSync`, until a test makes one call to it fail.
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, rmSync: vi.fn(fs.rmSync) }
})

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
  // It ends in an unfinished sequence, which must not take the question with it.
  const worktree = join(pair.parent, 'wt\x1b[2J-end\x1b]')
  sh(root, ['worktree', 'add', '-q', '-b', 'topic', worktree, 'main'])
  writeFileSync(join(worktree, 'new.txt'), 'new\n')
  const asked: string[] = []
  const labels: string[] = []
  await main(
    ['clean', '-i'],
    { cwd: root, env: { HOME: pair.parent }, io: { stdout: () => {}, stderr: () => {} } },
    {
      checklist: (_q, items) => {
        labels.push(...items.map((item) => item.label))
        return items.flatMap((item, i) => (item.label.includes('wt') ? [i] : []))
      },
      confirm: (question) => {
        asked.push(question)
        return false
      },
    },
  )
  expect(asked[0]).toContain('wt-end carries discard-changes: allow it?')
  expect(labels.join('\n')).toMatch(/wt-end {2}review: \S/)
  expect(asked.join('')).not.toContain('\x1b')
})

test('a path that ends in an unfinished escape sequence hides nothing after it', async () => {
  const pair = makeBareAndWorker()
  cleanups.push(pair.cleanup)
  const root = pair.worker.dir
  sh(root, ['commit', '-q', '--allow-empty', '-m', 'initial'])
  sh(root, ['push', '-q', '-u', 'origin', 'main'])
  const s = sweep([root], { cwd: root })
  const repo = { ...s.repos[0]!.repo!, root: '/r\x1b]', slug: 'o/r\x1b]' }
  const report = renderText({
    ...s,
    repos: [{ ...s.repos[0]!, repo }],
    duplicates: [{ slug: 'o/r\x1b]', roots: ['/r'], renamedFrom: ['o/old\x1b]', 'o/older'] }],
  })
  expect(report).toMatch(/^\/r {2}\(o\/r, default main, origin.*\)$/m)
  expect(report).toContain('\n  o/r (renamed from o/old, o/older)\n')

  // A cache entry, listed, then one that cannot be removed.
  const cache = join(pair.parent, 'cache')
  const remotes = join(cache, 'repo-cleaner', 'remotes')
  mkdirSync(join(remotes, 'a\x1b]'), { recursive: true })
  const run = async (...argv: string[]) => {
    let out = ''
    let err = ''
    await main(['cache', ...argv], {
      cwd: pair.parent,
      env: { ...process.env, REPO_CLEANER_CACHE_DIR: cache },
      io: { stdout: (text) => void (out += text), stderr: (text) => void (err += text) },
    })
    return { out, err }
  }
  expect((await run()).out).toMatch(/\(no origin\) {2}\S+\/a {2}\(.+\)\n/)
  vi.mocked(rmSync).mockImplementationOnce(() => {
    throw new Error('EACCES: permission denied')
  })
  expect((await run('remove', '--all')).err).toMatch(
    /cannot remove \(no origin\) {2}\S+\/a: EACCES: permission denied\n$/,
  )

  // Removed for real, with an origin that ends the same way.
  const mirror = join(remotes, 'a\x1b]')
  sh(mirror, ['init', '-q', '--bare'])
  sh(mirror, ['config', 'remote.origin.url', 'https://host.example/r\x1b]'])
  expect((await run('remove', '--all')).out).toMatch(
    /^removed https:\/\/host\.example\/r\S* {2}\S+\/a\n$/,
  )
})

test('the error of a repository shows after a path that ends in an unfinished escape sequence', async () => {
  const parent = makeBareAndWorker()
  cleanups.push(parent.cleanup)
  const root = join(parent.parent, 'empty\x1b]')
  mkdirSync(root)
  sh(root, ['init', '-q', '-b', 'main'])
  let err = ''
  await main(['clean', '--yes', root], {
    cwd: parent.parent,
    env: { ...process.env, XDG_CACHE_HOME: parent.parent },
    io: { stdout: () => {}, stderr: (text) => void (err += text) },
  })
  expect(err).toMatch(/^repo-cleaner clean: \S+\/empty: \S/m)
})
