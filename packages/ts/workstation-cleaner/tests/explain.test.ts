/**
 * Explanations: what the core adds to objections, held rows, dropped rows and
 * receipt steps, and that every built-in plugin explains its own codes.
 */
import { describe, expect, test } from 'vitest'

import { CORE_LEGEND, ExplainedError, legendEntry } from '../src/explain.ts'
import {
  BUILT_IN_PLUGINS,
  DEFAULT_SELECTION,
  clean,
  decide,
  plan,
  survey,
  type Candidate,
  type Plugin,
  type RunCtx,
} from '../src/index.ts'

const ctx: RunCtx = { cwd: '/work', targets: [], allow: [] }

const cand = (id: string, owner: string, extra: Partial<Candidate> = {}): Candidate =>
  ({ id, kind: 'thing', ref: id, owner, why: 'idle', evidence: {}, ...extra }) as Candidate

/** A plugin that proposes `items`, with `legend`, and objects as `object` says. */
const plugin = (name: string, items: Candidate[], extra: Partial<Plugin> = {}): Plugin => ({
  name,
  detect: () => true,
  discover: () => items,
  delete: (c) => `removed ${c.id}`,
  ...extra,
})

describe('the core explains', () => {
  test("an objection its plugin did not explain gets its plugin's legend entry, and a protest says how to allow it", async () => {
    const p = plugin('p', [cand('t:a', 'p')], {
      legend: { busy: { title: 'Busy', means: 'Something uses it.', todo: [{ text: 'Wait' }] } },
      object: (cs) => [
        { by: 'p', candidate: cs[0]!.id, level: 'protest', code: 'busy', reason: 'pid 7' },
      ],
    })
    const s = await survey([p], ctx)
    expect(s.objections[0]!.explain).toEqual({
      title: 'Busy',
      means: 'Something uses it.',
      why: 'pid 7',
      todo: [
        { text: 'Wait' },
        {
          text: 'Allow it when the plan is made, if you accept it. An --allow covers every row with that code in the plan, not only this one',
          flag: '--allow busy',
        },
      ],
    })
  })

  test('a lost row is held because of the loss, with the flags that would run it', async () => {
    const s = await survey([plugin('p', [cand('t:a', 'p', { costDescription: 'lost' })])], ctx)
    const c = s.candidates[0]!
    expect(c.heldBecause?.title).toBe(CORE_LEGEND['held:lost']!.title)
    expect(c.heldBecause?.todo?.map((t) => t.flag)).toEqual([
      '--pick t:a --allow discard-user-data',
    ])
  })

  test('a path with a $ fills a flag as it is', () => {
    const legend = {
      locked: { title: 'Locked', means: 'm', todo: [{ text: 't', flag: 'unlock <path> <id>' }] },
    }
    const x = legendEntry(legend, 'locked', 'w', { fill: { path: "/a$&b$$c$'", id: 'plain' } })
    expect(x.todo?.[0]?.flag).toBe(`unlock '/a$&b$$c$'\\''' plain`)
  })

  test('each dropped row says why, and a protest not allowed names its flag', () => {
    const cs = [cand('t:a', 'p'), cand('t:b', 'p'), cand('t:c', 'p')]
    const d = decide(
      cs,
      [
        { by: 'p', candidate: 't:a', level: 'protest', code: 'risky', reason: 'r' },
        { by: 'p', candidate: 't:b', level: 'refuse', code: 'busy', reason: 'pid 1' },
      ],
      { ...DEFAULT_SELECTION, select: ['t:a', 't:b', 't:c', 't:gone'], spare: ['t:c'] },
      [],
    )
    const by = Object.fromEntries(d.dropped.map((x) => [x.id, x.explain]))
    expect(by['t:a']?.todo?.at(-1)?.flag).toBe('--allow risky')
    expect(by['t:b']?.title).toBe(CORE_LEGEND['drop:blocked']!.title)
    expect(by['t:c']?.title).toBe(CORE_LEGEND['drop:spared']!.title)
    expect(by['t:gone']?.title).toBe(CORE_LEGEND['drop:gone']!.title)
  })

  test("a failed step keeps the plugin's explanation; a plain throw gets the core's", async () => {
    const told = { title: 'Locked', means: 'A lock holds it.', todo: [{ text: 'Unlock it' }] }
    const p = plugin('p', [cand('t:a', 'p'), cand('t:b', 'p')], {
      delete: (c) => {
        if (c.id === 't:a') throw new ExplainedError('t:a is locked', told)
        throw new Error('disk full')
      },
    })
    const s = await survey([p], ctx)
    const r = await clean(plan(s), [p], ctx)
    expect(r.steps.map((x) => [x.result, x.error, x.explain?.title])).toEqual([
      ['failed', 't:a is locked', 'Locked'],
      ['failed', 'disk full', CORE_LEGEND['step:failed']!.title],
    ])
    expect(r.steps[0]!.explain?.why).toBe('t:a is locked')
  })
})

describe('every built-in plugin', () => {
  test('has a legend, and every entry has a title, what it means and plain text', () => {
    for (const def of BUILT_IN_PLUGINS) {
      const legend = def.legend ?? {}
      expect(Object.keys(legend).length, def.name).toBeGreaterThan(0)
      for (const [code, x] of Object.entries(legend)) {
        expect(x.title.length, `${def.name}/${code}`).toBeGreaterThan(0)
        expect(x.means.length, `${def.name}/${code}`).toBeGreaterThan(0)
        expect(`${x.title} ${x.means}`, `${def.name}/${code}`).not.toMatch(/[<>]/)
      }
    }
  })
})
