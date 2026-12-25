import { describe, expect, test } from 'vitest'

import { createSourceRunner, sourceItemKey, type PaletteSource } from '../src/index.ts'

const source = (id: string, extra: Partial<PaletteSource> = {}): PaletteSource => ({
  id,
  label: id,
  search: async (query) => [{ key: '1', label: `${id} ${query}` }],
  ...extra,
})

describe('createSourceRunner', () => {
  test('one group per source, in source order, with keys that cannot clash', async () => {
    const slow = source('slow', {
      search: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5))
        return [{ key: '1', label: 'late' }]
      },
    })
    const result = await createSourceRunner().run([slow, source('fast')], 'q')
    expect(result).toEqual({
      failed: false,
      groups: [
        { label: 'slow', items: [{ key: 'source:slow:1', label: 'late' }] },
        { label: 'fast', items: [{ key: 'source:fast:1', label: 'fast q' }] },
      ],
    })
    expect(sourceItemKey('fast', '1')).toBe('source:fast:1')
  })

  test('rows keep the fields a caller added', async () => {
    const run = () => {}
    const rich: PaletteSource<{ key: string; label: string; run: () => void }> = {
      id: 'rich',
      search: async () => [{ key: '1', label: 'One', run }],
    }
    const result = await createSourceRunner().run([rich], 'q')
    expect(result!.groups[0]!.items[0]!.run).toBe(run)
  })

  test('the newest search wins, even over a source that ignores the signal', async () => {
    const answers: ((label: string) => void)[] = []
    const signals: AbortSignal[] = []
    const manual = source('manual', {
      search: (_query, { signal }) => {
        signals.push(signal)
        return new Promise((resolve) => {
          answers.push((label) => resolve([{ key: '1', label }]))
        })
      },
    })
    const runner = createSourceRunner()
    const older = runner.run([manual], 'a')
    const newer = runner.run([manual], 'ab')
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false])
    answers[1]!('new')
    answers[0]!('old')
    expect(await older).toBeNull()
    expect((await newer)!.groups[0]!.items[0]!.label).toBe('new')
  })

  test('cancel drops the search in flight', async () => {
    const runner = createSourceRunner()
    const run = runner.run([source('a')], 'q')
    runner.cancel()
    expect(await run).toBeNull()
  })

  test('a source that throws marks the result failed and leaves the others', async () => {
    const broken = source('broken', {
      search: () => {
        throw new Error('down')
      },
    })
    const result = await createSourceRunner().run([broken, source('ok')], 'q')
    expect(result!.failed).toBe(true)
    expect(result!.groups.map((group) => group.label)).toEqual(['ok'])
  })

  test('a source that aborts itself, or answers with something else than rows, has failed', async () => {
    const aborted = source('aborted', {
      search: async () => {
        throw new DOMException('stopped', 'AbortError')
      },
    })
    const wrong = source('wrong', { search: async () => ({ error: 'down' }) as never })
    for (const bad of [aborted, wrong])
      expect(await createSourceRunner().run([bad], 'q')).toEqual({ groups: [], failed: true })
  })

  test('minChars and scopes decide which sources are asked', async () => {
    const sources = [
      source('any'),
      source('blank', { minChars: 0 }),
      source('long', { minChars: 3 }),
      source('people', { scopes: ['people'] }),
    ]
    const asked = async (query: string, scope?: string) =>
      (await createSourceRunner().run(sources, query, scope))!.groups.map((group) => group.label)
    expect(await asked('  ')).toEqual(['blank'])
    expect(await asked('ab', 'notes')).toEqual(['any', 'blank'])
    expect(await asked('abc', 'people')).toEqual(['any', 'blank', 'long', 'people'])
    expect(await asked('ab')).toEqual(['any', 'blank', 'people'])
  })
})
