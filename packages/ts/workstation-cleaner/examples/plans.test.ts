/**
 * A plan saved and run later, as the README's Phases section tells it: a
 * plan read back from its file, a re-check against the plugins there are
 * now (`known`), a delete that says what it came to, and the receipt as the
 * command line words it.
 */
import { join } from 'node:path'

import { afterEach, expect, test } from 'vitest'

import {
  StalePlan,
  clean,
  decide,
  decidePlan,
  outcomeOf,
  parsePlan,
  plan,
  readPlan,
  recheck,
  summarize,
  summaryText,
  survey,
  writePlan,
  writeReceipt,
  type Plugin,
  type RunCtx,
} from '@osdlc/workstation-cleaner'
import { tempHome } from '@osdlc/workstation-cleaner/testing'

const made: Array<ReturnType<typeof tempHome>> = []
afterEach(() => {
  for (const home of made.splice(0)) home.cleanup()
})

/** A plugin `name` that owns one ref candidate, `<name>:old`, and deletes it with `answer`. */
const owner = (name: string, answer: Plugin['delete'] = () => 'gone'): Plugin => ({
  name,
  detect: () => true,
  discover: () => [
    { id: `${name}:old`, kind: 'thing', ref: 'old', owner: name, why: 'unused', evidence: {} },
  ],
  delete: answer,
})

test('a saved plan reads back, and a clean of it writes a receipt', async () => {
  const home = tempHome()
  made.push(home)
  const ctx: RunCtx = { cwd: home.home, targets: [], allow: [] }
  const file = join(home.home, 'plan.json')
  writePlan(file, plan(await survey([owner('a')], ctx)))
  const saved = readPlan(file)
  expect(saved.candidates.map((c) => c.id)).toEqual(['a:old'])
  expect(() => parsePlan('{"version":1}', 'old.json')).toThrow(/sweep again/)
  // What a plain clean of it runs, worked out from the plan alone.
  expect(decidePlan(saved).run.map((c) => c.id)).toEqual(['a:old'])
  expect(
    decide(saved.candidates, saved.objections, { select: null, pick: [], spare: ['old'] }, [])
      .dropped,
  ).toMatchObject([{ id: 'a:old', reason: 'spared' }])

  const receipt = await clean(saved, [owner('a')], ctx)
  writeReceipt(join(home.home, 'receipt.json'), receipt)
  expect(outcomeOf(receipt)).toBe('done')
  expect(summaryText(summarize(receipt, { plan: saved }))).toMatch(/^Done: 1 deleted/)
})

test('a plugin left out of the run has its candidates dropped as gone, when known', async () => {
  const ctx: RunCtx = { cwd: process.cwd(), targets: [], allow: [] }
  const git = owner('git')
  const cargo = owner('cargo')
  const saved = plan(await survey([git, cargo], ctx))

  const receipt = await clean(saved, [git], ctx, { known: ['git', 'cargo'] }) // cargo's candidates are `gone`

  expect(receipt.steps.map((s) => s.id)).toEqual(['git:old'])
  expect(receipt.dropped).toMatchObject([{ id: 'cargo:old', reason: 'gone' }])
  // Without `known`, a candidate whose owner is no plugin of the run stops it.
  await expect(recheck(saved, [git], ctx)).rejects.toThrow(StalePlan)
})

test('a delete may say what it came to and how much it freed', async () => {
  const home = tempHome()
  made.push(home)
  const path = join(home.home, 'cache')
  const run: RunCtx = { cwd: home.home, targets: [home.home], allow: [] }
  const plugin: Plugin = {
    ...owner('cache'),
    discover: () => [
      { id: `cache:${path}`, kind: 'cache', path, owner: 'cache', why: 'old', evidence: {} },
    ],
    delete: (c) => ({ text: `removed ${c.path}`, outcome: 'removed', freed: 1_234_567 }),
  }
  const receipt = await clean(plan(await survey([plugin], run)), [plugin], run)
  expect(receipt.steps).toMatchObject([
    { delete: `removed ${path}`, outcome: 'removed', freed: 1_234_567 },
  ])
})
