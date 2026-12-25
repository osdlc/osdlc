/**
 * The helpers a plugin is written with, from `./plugin`, and the ones a
 * program that runs its own survey uses from the main entry: paths and
 * ignores, idle thresholds, process names, explanations for a person, errors
 * that fail one step or the whole run, spares and globs, and the shipped
 * descriptors.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterAll, expect, test } from 'vitest'

import {
  clean,
  findDescriptors,
  globMatches,
  loadDescriptors,
  plan,
  readDescriptor,
  skipReason,
  spares,
  survey,
  type Plugin,
  type RunCtx,
} from '@osdlc/workstation-cleaner'
import {
  CommandFailed,
  ExplainedError,
  FatalRun,
  commandHasName,
  containedIn,
  coveredBy,
  fromLegend,
  idleHoursOr,
  legendEntry,
  pluginKit,
  present,
  shellQuote,
  withTodo,
  type Legend,
} from '@osdlc/workstation-cleaner/plugin'
import { fakeRunner, tempHome } from '@osdlc/workstation-cleaner/testing'

const home = tempHome()
afterAll(() => home.cleanup())

test('paths, ignores, idle thresholds and process names', () => {
  const dir = join(home.home, 'work', 'out')
  mkdirSync(dir, { recursive: true })
  expect(present(dir)).toBe(true)
  expect(containedIn([join(home.home, 'work')], dir)).toBe(join(home.home, 'work'))
  expect(containedIn([dir], join(home.home, 'work'))).toBeNull()
  expect(coveredBy(dir, [join(home.home, 'work')])).toBe(join(home.home, 'work'))
  expect(idleHoursOr(undefined)).toBe(24)
  expect(idleHoursOr(72)).toBe(72)
  expect(commandHasName('/opt/homebrew/bin/pnpm install', 'pnpm')).toBe(true)
  expect(commandHasName('/usr/bin/vim notes', 'pnpm')).toBe(false)
})

test('explanations for a person come from a legend, with the row filled in', () => {
  const legend: Legend = {
    'in-use': {
      title: 'In use',
      means: 'A program has it open',
      todo: [{ text: 'Run it alone', flag: '--pick <id>' }],
    },
  }
  expect(fromLegend(legend, 'in-use', 'vim has it open')).toMatchObject({
    title: 'In use',
    why: 'vim has it open',
  })
  expect(legendEntry(legend, 'in-use', undefined, { fill: { id: 'a b' } }).todo).toEqual([
    { text: 'Run it alone', flag: "--pick 'a b'" },
  ])
  expect(shellQuote("it's", false)).toBe(`'it'\\''s'`)
  expect(
    withTodo(fromLegend(legend, 'in-use')!, [{ text: 'Close it' }]).todo?.map((t) => t.text),
  ).toEqual(['Run it alone', 'Close it'])
})

test('a failed delete keeps its explanation; a FatalRun in prepare stops the run', async () => {
  const ctx: RunCtx = { cwd: home.home, targets: [], allow: [] }
  const ref = (id: string) => ({ id, kind: 'thing', ref: id, owner: 'x', why: 'old', evidence: {} })
  const failing: Plugin = {
    name: 'x',
    detect: () => true,
    discover: () => [ref('a'), ref('b')],
    delete: (c) => {
      throw new ExplainedError(`cannot delete ${c.ref}`, { title: 'Locked', means: 'It is held' })
    },
  }
  const failed = await clean(plan(await survey([failing], ctx)), [failing], ctx)
  expect(failed.steps[0]).toMatchObject({ result: 'failed', explain: { title: 'Locked' } })

  const fatal: Plugin = {
    ...failing,
    prepare: () => {
      throw new FatalRun('the archive could not be pushed')
    },
    delete: () => 'gone',
  }
  const stopped = await clean(plan(await survey([fatal], ctx)), [fatal], ctx)
  expect(stopped.status).toBe('failed')
  expect(stopped.steps.some((s) => s.result === 'ok')).toBe(false)
})

test('the kit runs a program; with check, a failure throws CommandFailed', async () => {
  const kit = pluginKit('example', {
    ...fakeRunner({ tool: { '--version': { stdout: 'tool 1.0\n' }, prune: { exitCode: 3 } } }),
  })
  const signal = new AbortController().signal
  expect((await kit.run(['tool', '--version'], { signal })).stdout).toBe('tool 1.0\n')
  await expect(kit.run(['tool', 'prune'], { signal, check: true })).rejects.toThrow(CommandFailed)
})

test('a spare names candidates by id, path, name or glob; a glob finds entries', () => {
  const cache = join(home.home, '.cache', 'models')
  mkdirSync(join(cache, 'models--a'), { recursive: true })
  writeFileSync(join(cache, 'notes.txt'), '')
  const c = {
    id: 'hub:a',
    kind: 'model',
    path: join(cache, 'models--a'),
    owner: 'hub',
    why: 'idle',
    evidence: {},
  }
  expect(spares('hub:a', c)).toBe(true)
  expect(spares('hub:*', c)).toBe(true)
  expect(spares('other', c)).toBe(false)
  expect(globMatches(cache, 'models--*/')).toEqual([join(cache, 'models--a')])
})

test('the shipped descriptors load, and none is a system one', () => {
  const names = loadDescriptors({}, []).map((d) => d.name)
  expect(names).toContain('uv')
  expect(findDescriptors({}, []).problems).toEqual([])
  const uv = loadDescriptors({}, []).find((d) => d.name === 'uv')!
  expect(skipReason(readDescriptor(uv.path))).toBeUndefined()
})
