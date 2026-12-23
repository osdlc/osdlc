import { describe, expect, test } from 'vitest'

import {
  FatalRun,
  ReceiptSchema,
  clean,
  plan,
  survey,
  summarize,
  summaryText,
  type Candidate,
  type Plugin,
  type Receipt,
  type RunCtx,
  type Step,
} from '../src/index.ts'
import { receiptView } from '../src/view.ts'
import { renderReceipt } from '../src/web/render.ts'
import { plainText, shortName, shortPath } from '../src/web/names.ts'

const ctx: RunCtx = { cwd: '/work', targets: [], allow: [] }

const cand = (id: string, owner = 'x', bytes?: number): Candidate => ({
  id,
  kind: id.split(':')[0]!,
  ref: id,
  owner,
  why: 'idle',
  evidence: { v: 1 },
  ...(bytes === undefined ? {} : { bytes }),
})

/** A plugin that proposes `items` and answers each delete with `answer(id)`, or throws what it gives. */
const plugin = (
  items: Candidate[],
  answer: (id: string) => unknown = (id) => `removed ${id}`,
  extra: Partial<Plugin> = {},
): Plugin => ({
  name: 'x',
  detect: () => true,
  discover: () => items,
  delete: (c) => {
    const a = answer(c.id)
    if (a instanceof Error) throw a
    return a as string
  },
  ...extra,
})

const cleaned = async (plugins: Plugin[]): Promise<Receipt> =>
  clean(plan(await survey(plugins, ctx)), plugins, ctx)

const step = (over: Partial<Step> & Pick<Step, 'id' | 'result'>): Step => ({
  owner: 'x',
  preparedBy: [],
  delete: null,
  error: null,
  notified: [],
  ...over,
})

const receiptOf = (steps: Step[], over: Partial<Receipt> = {}): Receipt => ({
  version: 1,
  plan: '(swept)',
  status: steps.every((s) => s.result === 'ok') ? 'complete' : 'failed',
  startedAt: '2026-12-03T23:19:14.687Z',
  finishedAt: '2026-12-03T23:22:26.848Z',
  warnings: [],
  dropped: [],
  steps,
  ...over,
})

describe('the outcome and its headline', () => {
  test('all deleted: done, with the bytes freed', async () => {
    const r = await cleaned([
      plugin([cand('a:1'), cand('a:2')], (id) => ({
        text: `removed ${id}`,
        outcome: 'removed',
        freed: 1024 * 1024,
      })),
    ])
    expect(r.outcome).toBe('done')
    expect(summarize(r).headline).toBe('Done: 2 deleted, 2 MB freed')
  })

  test('some deleted: partly done, naming what was not', async () => {
    const r = await cleaned([
      plugin([cand('a:1'), cand('a:2'), cand('a:3')], (id) =>
        id === 'a:1'
          ? { text: 'removed', outcome: 'removed', freed: 3 * 1024 ** 3 }
          : id === 'a:2'
            ? new Error('refused: in use')
            : new Error('rm failed'),
      ),
    ])
    expect(r.status).toBe('failed')
    expect(r.outcome).toBe('partly-done')
    expect(summarize(r).headline).toBe('Partly done: 1 deleted, 3 GB freed · 1 refused · 1 failed')
  })

  test('none deleted: nothing deleted', async () => {
    const r = await cleaned([plugin([cand('a:1')], () => new Error('refused: in use'))])
    expect(r.outcome).toBe('nothing-deleted')
    expect(summarize(r).headline).toBe('Nothing deleted: 1 refused')
  })

  test('a run that stopped says so, though one row was deleted', async () => {
    let n = 0
    const r = await cleaned([
      plugin([cand('a:1'), cand('a:2'), cand('a:3')], () =>
        ++n === 2 ? new FatalRun('disk gone') : 'removed',
      ),
    ])
    expect(r.steps.map((s) => s.result)).toEqual(['ok', 'failed', 'skipped'])
    expect(r.outcome).toBe('stopped')
    expect(summarize(r).headline).toBe('Stopped: 1 deleted · 1 failed · 1 skipped')
  })

  test('a dry run says what would be deleted', async () => {
    const plugins = [plugin([cand('a:1', 'x', 2048)])]
    const s = await survey(plugins, ctx)
    const p = plan(s)
    const r = await clean(p, plugins, ctx, { dryRun: true })
    expect(r.outcome).toBeUndefined()
    expect(summarize(r, { plan: p }).headline).toBe('Dry run: 1 would be deleted, 2 KB')
  })

  test("the kit's own sentence is left out, for a path with a space too", async () => {
    const path = '/Users/me/Library/Application Support/Code/User/workspaceStorage/ab'
    const words = async (id: string, said: string) =>
      summarize(await cleaned([plugin([cand(id)], () => said)])).sections[0]!.cards[0]!.rows[0]!
        .text
    expect(await words(`a:${path}`, `removed ${path}; freed 2048 bytes`)).toBeNull()
    expect(await words(`a:${path}`, `removed ${path}`)).toBeNull()
    expect(await words(`a:${path}`, `removed ${path}; freed 2048 bytes, and its log`)).toContain(
      'and its log',
    )
  })

  test('an older receipt, with no outcome, is read from its steps', () => {
    const old = ReceiptSchema.parse({
      version: 1,
      plan: '(swept)',
      status: 'failed',
      startedAt: 'x',
      finishedAt: 'y',
      warnings: [],
      dropped: [],
      steps: [
        {
          id: 'a:1',
          owner: 'x',
          preparedBy: [],
          result: 'ok',
          delete: 'removed /a; freed 2048 bytes',
          error: null,
          notified: [],
        },
        {
          id: 'a:2',
          owner: 'x',
          preparedBy: [],
          result: 'skipped',
          delete: null,
          error: 'the run stopped: interrupted',
          notified: [],
        },
      ],
    })
    expect(old.outcome).toBeUndefined()
    const s = summarize(old)
    expect(s.outcome).toBe('stopped')
    expect(s.headline).toBe('Stopped: 1 deleted, 2 KB freed · 1 skipped')
    // One with no stop is partly done.
    expect(
      summarize({ ...old, steps: [old.steps[0]!, { ...old.steps[1]!, error: 'requires a:0' }] })
        .outcome,
    ).toBe('partly-done')
  })
})

describe('delete answers', () => {
  test('an object answer is recorded: its text, outcome and bytes freed', async () => {
    const r = await cleaned([
      plugin([cand('a:1'), cand('a:2'), cand('a:3'), cand('a:4')], (id) =>
        id === 'a:1'
          ? { text: 'removed it', outcome: 'removed', freed: 10 }
          : id === 'a:2'
            ? { text: 'already gone', outcome: 'already-gone' }
            : id === 'a:3'
              ? {
                  text: 'ran prune; 5 bytes before, 5 bytes after',
                  outcome: 'freed-nothing',
                  freed: 0,
                }
              : { text: 'odd', outcome: 'exploded', freed: -1 },
      ),
    ])
    expect(r.steps.map((s) => [s.delete, s.outcome, s.freed])).toEqual([
      ['removed it', 'removed', 10],
      ['already gone', 'already-gone', undefined],
      ['ran prune; 5 bytes before, 5 bytes after', 'freed-nothing', 0],
      // What it does not know is left out; the delete still counts.
      ['odd', undefined, undefined],
    ])
    const cards = summarize(r).sections.find((s) => s.key === 'deleted')!.cards
    expect(cards.map((c) => [c.title, c.rows.map((x) => x.id)])).toEqual([
      ['Deleted', ['a:1', 'a:4']],
      ['Already gone', ['a:2']],
      ['Done, freed nothing', ['a:3']],
    ])
  })

  test('a notify hook that keeps no record is a note, not an error', async () => {
    const orca: Plugin = {
      name: 'orca',
      detect: () => true,
      deleted: () => ({ outcome: 'not-tracked', text: 'Orca had no record of it' }),
    }
    const r = await cleaned([plugin([cand('a:1')]), orca])
    expect(r.steps[0]!.notified).toEqual([
      { plugin: 'orca', error: null, outcome: 'not-tracked', text: 'Orca had no record of it' },
    ])
    const notes = summarize(r).sections.find((s) => s.key === 'notes')!
    expect(notes.cards.map((c) => c.title)).toEqual(['orca had nothing to do'])
  })
})

describe('cards', () => {
  const refused = (id: string, why: string): Step =>
    step({
      id,
      result: 'failed',
      error: `refused: ${why}`,
      explain: {
        title: 'A program now runs in it',
        means: 'It was not removed.',
        why,
        todo: [{ text: 'Stop it' }],
      },
    })

  test('rows of one cause share a card, the explanation said once', () => {
    const s = summarize(
      receiptOf([
        refused('worktree:/w/a', 'node (pid 1) runs in it'),
        refused('worktree:/w/b', 'node (pid 1) runs in it'),
        refused('worktree:/w/c', 'vim (pid 2) runs in it'),
        refused('worktree:/w/d', 'zsh (pid 3) runs in it'),
      ]),
    )
    const cards = s.sections.find((x) => x.key === 'refused')!.cards
    expect(cards.map((c) => [c.title, c.why ?? null, c.rows.map((r) => [r.name, r.text])])).toEqual(
      [
        [
          'A program now runs in it',
          'node (pid 1) runs in it',
          [
            ['/w/a', null],
            ['/w/b', null],
          ],
        ],
        // Each its own why: one card, each row saying it.
        [
          'A program now runs in it',
          null,
          [
            ['/w/c', 'vim (pid 2) runs in it'],
            ['/w/d', 'zsh (pid 3) runs in it'],
          ],
        ],
      ],
    )
  })

  test("an older receipt's refused prunes become one card per repository, naming every prunable worktree", () => {
    const base =
      '/private/tmp/claude-502/-Users-me-dev-x/0b1c2d3e-0000-4000-8000-000000000000/scratchpad/wt'
    const old = (name: string, others: string[]): Step =>
      step({
        id: `worktree:${base}/${name}`,
        owner: 'git',
        preparedBy: ['git', 'vscode', 'cursor', 'orca'],
        result: 'failed',
        error: `refused: pruning would also drop ${others.map((o) => `${base}/${o}`).join(', ')}`,
        explain: {
          title: 'The removal was refused',
          means:
            'Right before removing it, repo-cleaner checked it again and refused, or git failed.',
          todo: [{ text: 'Read the message and fix its cause' }],
        },
      })
    const s = summarize(receiptOf([old('a', ['b', 'gone']), old('b', ['a', 'gone'])]))
    const [card, ...rest] = s.sections.find((x) => x.key === 'refused')!.cards
    expect(rest).toEqual([])
    expect(card!.title).toBe('Other broken worktrees would go too')
    expect(card!.why).toBe(
      'This repository has 3 registered worktrees whose folders are missing or broken (git calls them prunable): a, b and gone. Removing one prunes them all, so it stopped. Not in this clean: gone.',
    )
    expect(card!.rows.map((r) => [r.name, r.text])).toEqual([
      ['…/scratchpad/wt/a', null],
      ['…/scratchpad/wt/b', null],
    ])
    // What every row repeated is behind its fold.
    expect(card!.rows[0]!.details).toContainEqual({
      label: 'Prepared by',
      value: 'git, vscode, cursor, orca',
    })
  })

  test("an older receipt's wording reads as what happened", () => {
    const s = summarize(
      receiptOf([
        step({
          id: 'branch:/r/osdlc:topic',
          owner: 'git',
          result: 'ok',
          delete: 'ref does not resolve',
        }),
        step({
          id: 'uv:/home/me/.cache/uv',
          owner: 'uv',
          result: 'ok',
          delete: 'ran uv cache prune; 1205100544 bytes before, 1205100544 bytes after',
          notified: [
            {
              plugin: 'orca',
              error:
                'orca worktree rm failed: {\n  "ok": false,\n  "error": {\n    "code": "selector_not_found"\n  }\n}',
            },
          ],
        }),
      ]),
      { tilde: (id) => id.replace('/home/me', '~') },
    )
    const [deleted, freedNothing] = s.sections.find((x) => x.key === 'deleted')!.cards
    expect(deleted!.rows.map((r) => [r.name, r.text])).toEqual([
      ['osdlc · branch topic', 'deleted the branch'],
    ])
    expect(freedNothing!.rows.map((r) => [r.name, r.text])).toEqual([
      ['~/.cache/uv', 'ran uv cache prune; 1.1 GB before, 1.1 GB after'],
    ])
    expect(s.sections.find((x) => x.key === 'notes')!.cards.map((c) => c.title)).toEqual([
      'orca had nothing to do',
    ])
  })

  test('the CLI, the receipt view and its HTML show the same headline', () => {
    const r = receiptOf([
      step({ id: 'a:1', result: 'ok', delete: 'removed', outcome: 'removed', freed: 5 * 1024 }),
      step({ id: 'a:2', result: 'skipped', error: 'requires a:0, which did not complete' }),
    ])
    const view = receiptView(r)
    expect(view.summary.headline).toBe('Partly done: 1 deleted, 5 KB freed · 1 skipped')
    expect(summaryText(view.summary).split('\n')[0]).toBe(view.summary.headline)
    const html = renderReceipt(view)
    expect(html).toContain('Partly done')
    expect(html).toContain('1 deleted, 5 KB freed · 1 skipped')
  })
})

describe('counts and names', () => {
  const ok = (id: string, outcome: Step['outcome'], freed?: number): Step =>
    step({ id, result: 'ok', delete: 'x', outcome, ...(freed === undefined ? {} : { freed }) })

  test('rows already gone, or that freed nothing, are not counted as deleted', () => {
    const gone = receiptOf(['a:1', 'a:2', 'a:3'].map((id) => ok(id, 'already-gone')))
    expect(summarize(gone).headline).toBe('Done: 3 already gone')
    const mixed = receiptOf([
      ok('a:1', 'removed', 4096),
      ok('a:2', 'already-gone'),
      ok('a:3', 'already-gone'),
      ok('a:4', 'freed-nothing', 0),
    ])
    expect(summarize(mixed).headline).toBe(
      'Done: 1 deleted, 4 KB freed · 2 already gone · 1 freed nothing',
    )
    expect(summarize(mixed).counts).toMatchObject({ deleted: 1, alreadyGone: 2, freedNothing: 1 })
  })

  test('a run whose re-check left rows out is partly done', () => {
    const r = receiptOf([ok('a:1', 'removed', 1024)], {
      dropped: [{ id: 'a:2', reason: 'changed', detail: 'its evidence moved since the plan' }],
    })
    expect(summarize(r).headline).toBe('Partly done: 1 deleted, 1 KB freed · 1 left out')
  })

  test('two rows whose short names are alike stay apart: one card per cause, each named by enough of its path', () => {
    const a = '/private/tmp/run-a/0b1c2d3e-0000-4000-8000-00000000000a/app/node_modules'
    const b = '/private/tmp/run-b/0b1c2d3e-0000-4000-8000-00000000000b/app/node_modules'
    const busy = (path: string): Step =>
      step({
        id: `artifact:${path}`,
        result: 'failed',
        error: `refused: ${path} is in use`,
        explain: { title: 'In use', means: 'It was not removed.', why: `${path} is in use` },
      })
    const s = summarize(receiptOf([busy(a), busy(b)]))
    const cards = s.sections.find((x) => x.key === 'refused')!.cards
    expect(cards).toHaveLength(1)
    // Each its own why: alike once shortened, but not the same place.
    expect(cards[0]!.why).toBeUndefined()
    expect(cards[0]!.rows.map((r) => r.name)).toEqual([
      '…/0b1c2d3e-0000-4000-8000-00000000000a/app/node_modules',
      '…/0b1c2d3e-0000-4000-8000-00000000000b/app/node_modules',
    ])
    // Two deleted rows alike once shortened are told apart too.
    const done = summarize(
      receiptOf([ok(`artifact:${a}`, 'removed', 1), ok(`artifact:${b}`, 'removed', 1)]),
    )
    const names = done.sections[0]!.cards[0]!.rows.map((r) => r.name)
    expect(new Set(names).size).toBe(2)
  })
})

describe('short names', () => {
  test('a worktree in a repository, a branch, a home folder and a scratchpad path', () => {
    const tilde = (id: string): string => id.replace(':/Users/me', ':~')
    expect(shortName('artifact:/Users/me/dev/app/.worktrees/app/T-1/node_modules', tilde)).toBe(
      'app · .worktrees/app/T-1/node_modules',
    )
    expect(shortName('branch:/Users/me/dev/osdlc:sksizer/x', tilde)).toBe(
      'osdlc · branch sksizer/x',
    )
    expect(shortName('uv:/Users/me/.cache/uv', tilde)).toBe('~/.cache/uv')
    expect(
      shortPath(
        '/private/tmp/claude-502/-Users-me-dev-repos-osdlc/d073aeb5-451a-42ec-91e9-e1e0a244cb38/scratchpad/wt/hc-fix-B',
      ),
    ).toBe('…/scratchpad/wt/hc-fix-B')
    expect(shortName('orca-record:abc', tilde, { ref: 'abc', at: '/Users/me/wt' })).toBe('wt · abc')
    // An id in a message reads as its short name; a byte count in a person's units.
    expect(
      plainText(
        'requires worktree:/Users/me/dev/app/.worktrees/app/x, which did not complete; freed 2048 bytes',
        (n) => `${n / 1024} KB`,
      ),
    ).toBe('requires app · .worktrees/app/x, which did not complete; freed 2 KB')
    // A web address is no candidate id.
    expect(plainText('push to https://git.example/me/app.git failed', String)).toBe(
      'push to https://git.example/me/app.git failed',
    )
  })
})
