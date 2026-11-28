/**
 * What the web view tells a reader to type for one row: an `--allow` is one
 * list for the whole plan, so a step given for row A must never run row B.
 */
import { describe, expect, test } from 'vitest'
import { execFileSync } from 'node:child_process'

import { shellQuote, shellWords } from '../src/explain.ts'
import { plan, survey, type Candidate, type Plugin, type RunCtx } from '../src/index.ts'
import { addedBy } from '../src/view.ts'
import { stepsOf, stepsThatWiden } from './advice.ts'

const ctx: RunCtx = { cwd: '/work', targets: [], allow: [] }

const cand = (id: string, extra: Partial<Candidate> = {}): Candidate =>
  ({ id, kind: 'thing', ref: id, owner: 'p', why: 'idle', evidence: {}, ...extra }) as Candidate

/** A plugin `p` proposing `items`, protesting `code` on each id in `protested`. */
const plugin = (items: Candidate[], protested: Record<string, string>): Plugin => ({
  name: 'p',
  detect: () => true,
  discover: () => items,
  object: (cs) =>
    cs
      .filter((c) => protested[c.id] !== undefined)
      .map((c) => ({
        by: 'p',
        candidate: c.id,
        level: 'protest' as const,
        code: protested[c.id]!,
        reason: 'may be in use',
      })),
  legend: {
    lossy: {
      title: 'Last use not known',
      means: 'It may still be in use.',
      todo: [{ text: 'Pick only this one', flag: '--pick <id>' }],
    },
  },
  delete: (c) => `removed ${c.id}`,
})

describe('a step given for one row runs only that row', () => {
  test('three rows that are not held share a protest: no step for one runs the others', async () => {
    const items = [cand('m:a'), cand('m:b'), cand('m:c')]
    const s = await survey([plugin(items, { 'm:a': 'lossy', 'm:b': 'lossy', 'm:c': 'lossy' })], ctx)
    const p = plan(s)
    expect(stepsOf(p).length).toBeGreaterThan(0)
    expect(stepsThatWiden(p)).toEqual([])
    // Each row's step spares the other two.
    const a = stepsOf(p).find((x) => x.row === 'm:a')!
    expect(addedBy(a.flag)).toEqual({
      pick: [],
      allow: ['lossy'],
      spare: ['m:b', 'm:c'],
    })
  })

  test('past five others, the step points to clean -i, and says the --allow covers every row', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((x) => `m:${x}`)
    const s = await survey(
      [
        plugin(
          ids.map((id) => cand(id)),
          Object.fromEntries(ids.map((id) => [id, 'lossy'])),
        ),
      ],
      ctx,
    )
    const p = plan(s)
    expect(stepsThatWiden(p)).toEqual([])
    const steps = new Set(
      p.candidates.flatMap((c) => (c.heldBecause?.todo ?? []).map((t) => t.flag)),
    )
    expect(steps.has('--allow lossy')).toBe(false)
    const { planView } = await import('../src/view.ts')
    const row = planView(p).groups[0]!.candidates[0]!
    expect(row.explain?.todo).toContainEqual(
      expect.objectContaining({ flag: 'workstation-cleaner clean -i' }),
    )
    expect(row.explain?.todo?.map((t) => t.text).join(' ')).toContain('it would run 7 rows')
  })

  test('held rows with the same protest as rows that are not: picking one runs only it', async () => {
    const items = [cand('m:held', { held: true }), cand('m:free')]
    const s = await survey([plugin(items, { 'm:held': 'lossy', 'm:free': 'lossy' })], ctx)
    const p = plan(s)
    expect(stepsThatWiden(p)).toEqual([])
    const held = stepsOf(p).filter((x) => x.row === 'm:held')
    expect(held.map((x) => addedBy(x.flag))).toContainEqual({
      pick: ['m:held'],
      allow: ['lossy'],
      spare: ['m:free'],
    })
  })

  test('the core unmeasured protest and lost rows keep to their row too', async () => {
    const items = [
      cand('m:u1', { unmeasured: true }),
      cand('m:u2', { unmeasured: true }),
      cand('m:lost1', { costDescription: 'lost' }),
      cand('m:lost2', { costDescription: 'lost' }),
    ]
    const p = plan(await survey([plugin(items, {})], ctx))
    expect(stepsOf(p).length).toBeGreaterThan(0)
    expect(stepsThatWiden(p)).toEqual([])
  })

  test('a step that would not run its row at all is left out', async () => {
    // The legend's `--pick <id>` alone does nothing for a row that is not held and still protested.
    const p = plan(await survey([plugin([cand('m:a'), cand('m:b')], { 'm:a': 'lossy' })], ctx))
    expect(stepsOf(p).filter((x) => x.flag === '--pick m:a')).toEqual([])
  })
})

describe('ids in a step are shell-quoted', () => {
  test('a branch name that would run a command stays one word', () => {
    const id = 'branch:/repo:topic$(id>PWNED)'
    const flag = `--pick ${shellQuote(id)} --allow abandon-unmerged`
    expect(flag).toBe(`--pick 'branch:/repo:topic$(id>PWNED)' --allow abandon-unmerged`)
    expect(shellWords(flag)).toEqual(['--pick', id, '--allow', 'abandon-unmerged'])
  })

  test('a quote in an id is closed and reopened, the way a POSIX shell reads it', () => {
    const id = "x:/it's here"
    expect(shellWords(`--pick ${shellQuote(id)}`)).toEqual(['--pick', id])
  })

  test('a plain id is left as it is; a backslash stays bare only on Windows', () => {
    expect(shellQuote('worktree:/home/me/dev/app-wt')).toBe('worktree:/home/me/dev/app-wt')
    const win = 'worktree:C:\\Users\\me\\app-wt'
    expect(shellQuote(win, true)).toBe(win)
    expect(shellWords(`--pick ${shellQuote(win, true)}`, true)).toEqual(['--pick', win])
    // A POSIX shell drops a bare backslash, so there the word is quoted, and read as the shell reads it.
    const posix = 'cargo-target:/w/b\\c/target'
    expect(shellQuote(posix, false)).toBe(`'${posix}'`)
    expect(shellWords(`--spare ${shellQuote(posix, false)}`, false)).toEqual(['--spare', posix])
    expect(shellWords('--spare b\\c', false)).toEqual(['--spare', 'bc'])
  })

  test('a step that spares a folder with a backslash in its name spares it in a POSIX shell too', async () => {
    const odd = 'm:/w/b\\c/target'
    const s = await survey(
      [plugin([cand('m:a'), cand(odd)], { 'm:a': 'lossy', [odd]: 'lossy' })],
      ctx,
    )
    const p = plan(s)
    expect(stepsThatWiden(p)).toEqual([])
    const step = stepsOf(p).find((x) => x.row === 'm:a' && x.flag.includes('--spare'))!
    const out = execFileSync('/bin/sh', ['-c', `printf '%s\\n' ${step.flag}`], { encoding: 'utf8' })
    expect(out.split('\n')).toContain(odd)
  })
})
