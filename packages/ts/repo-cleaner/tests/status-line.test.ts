import { describe, expect, test } from 'vitest'

import type { Step } from '../src/receipt.ts'
import {
  describeStep,
  describeSweep,
  progressBar,
  progressLines,
  statusLine,
} from '../src/status-line.ts'

describe('describeSweep', () => {
  test('names the step, the item count and the repository under ~', () => {
    expect(
      describeSweep(
        {
          repo: '/home/me/work/api',
          index: 2,
          of: 5,
          step: 'remote',
          done: 36,
          total: 427,
        },
        '/home/me',
      ),
    ).toBe('[2/5] checking remote branches ██░░░░░░░░░░░░░░░░░░ 37/427 · ~/work/api')
  })

  test('a run of one repository has no position, and a step without items no count', () => {
    expect(describeSweep({ repo: '/srv/api', index: 1, of: 1, step: 'prs' }, '/home/me')).toBe(
      'listing pull requests (gh) · /srv/api',
    )
  })

  test('the pull request step names the CLI it asks', () => {
    const p = { repo: '/srv/api', index: 1, of: 1, step: 'prs', tool: 'glab' } as const
    expect(describeSweep(p, '/home/me')).toBe('listing pull requests (glab) · /srv/api')
  })
})

describe('progressBar', () => {
  test('fills in proportion, and an empty total is full', () => {
    expect(progressBar(0, 4, 8)).toBe('░░░░░░░░')
    expect(progressBar(1, 4, 8)).toBe('██░░░░░░')
    expect(progressBar(4, 4, 8)).toBe('████████')
    expect(progressBar(9, 4, 8)).toBe('████████')
    expect(progressBar(0, 0, 8)).toBe('████████')
  })
})

describe('describeStep', () => {
  const step = (row: Step['row']): Step => ({
    repo: '/r',
    row,
    action: row === null ? 'prune-worktrees' : 'delete-remote',
    command: '',
    expectedSha: null,
    result: 'pending',
    error: null,
    verification: null,
  })

  test('names the row', () => {
    expect(describeStep(2, 7, step('remote:origin/x'))).toBe(
      'deleting ██████░░░░░░░░░░░░░░ 3/7: delete-remote remote:origin/x',
    )
  })
})

describe('statusLine', () => {
  test('overwrites in place, cuts to the terminal width, and clears once', () => {
    const out: string[] = []
    const line = statusLine(
      (t) => out.push(t),
      () => 12,
    )
    line.clear()
    expect(out).toEqual([])
    line.update('short')
    line.update('a much longer line than fits')
    line.clear()
    line.clear()
    expect(out).toEqual(['\r\x1b[2Kshort', '\r\x1b[2Ka much lon…', '\r\x1b[2K'])
  })

  test('strips controls a path could carry, and counts wide characters by column', () => {
    const out: string[] = []
    const line = statusLine(
      (t) => out.push(t),
      () => 12,
    )
    line.update('a\x1b[2Jb\nc')
    line.update('日本語のパス名です')
    expect(out[0]).toBe('\r\x1b[2Kabc')
    expect(out[1]).toBe('\r\x1b[2K日本語のパ…')
  })
})

describe('progressLines', () => {
  test('one plain line per repository and step, without bars or per-row counts', () => {
    const out: string[] = []
    const lines = progressLines((t) => out.push(t))
    const at = { repo: '/srv/api', index: 2, of: 5 } as const
    lines.update(describeSweep({ ...at, step: 'fetch' }, '/home/me'))
    lines.update(describeSweep({ ...at, step: 'remote', done: 0, total: 3 }, '/home/me'))
    lines.update(describeSweep({ ...at, step: 'remote', done: 1, total: 3 }, '/home/me'))
    lines.update(describeSweep({ ...at, step: 'remote', done: 2, total: 3 }, '/home/me'))
    lines.update(describeSweep({ ...at, index: 3, repo: '/srv/web', step: 'discover' }, '/home/me'))
    lines.clear()
    expect(out).toEqual([
      '[2/5] fetching · /srv/api\n',
      '[2/5] checking remote branches · /srv/api\n',
      '[3/5] reading the repository · /srv/web\n',
    ])
  })

  test("a run's steps are a line each, and controls are stripped", () => {
    const out: string[] = []
    const lines = progressLines((t) => out.push(t))
    const step: Step = {
      repo: '/r',
      row: 'remote:origin/x\x1b[2J',
      action: 'delete-remote',
      command: '',
      expectedSha: null,
      result: 'pending',
      error: null,
      verification: null,
    }
    lines.update(describeStep(0, 2, step))
    lines.update(describeStep(1, 2, step))
    expect(out).toEqual([
      'deleting 1/2: delete-remote remote:origin/x\n',
      'deleting 2/2: delete-remote remote:origin/x\n',
    ])
  })
})
