import { describe, expect, it } from 'vitest'
import type { Instance, LocStats } from '@osdlc/system-model-contract'
import { createInstanceQuery } from './support/query.ts'
import { levelView, sumLoc } from '../src/models/index.ts'

const stats = (logic: number, language = 'TypeScript'): LocStats => ({
  files: 1,
  logic,
  boilerplate: 1,
  comment: 0,
  doc: 0,
  blank: 0,
  byLanguage: [{ language, logic }],
  byRole: [{ role: 'source', files: 1, lines: logic + 1 }],
})
const repo = 'repo:gh/r'
const inst: Instance = {
  schema: 'system-model-instance/0',
  root: '/r',
  revision: 'r',
  producedAt: '2026-11-02T00:00:00Z',
  producers: [],
  nodes: [
    {
      id: repo,
      kind: 'repo',
      label: 'r',
      dir: '',
      props: { loc: { own: stats(1), total: stats(100) } },
    },
    {
      id: 'pkg:npm/a',
      kind: 'package',
      label: 'a',
      parent: repo,
      dir: 'packages/a',
      props: { repo, loc: { own: stats(10), total: stats(30) } },
    },
    {
      id: 'pkg:npm/b',
      kind: 'package',
      label: 'b',
      parent: 'pkg:npm/a',
      dir: 'packages/a/b',
      props: { repo, loc: { own: stats(20, 'Rust'), total: stats(20, 'Rust') } },
    },
  ],
  edges: [],
}
const q = createInstanceQuery(inst)
const at = (dir: string) => levelView(q, { id: dir, label: dir, repo, dir })

describe('level lines of code', () => {
  it('uses the counts of the repo or package that owns the directory', async () => {
    expect((await at(''))?.loc).toMatchObject({ logic: 100, basis: 'tree' })
    expect((await at('packages/a'))?.loc).toMatchObject({ logic: 30, basis: 'tree' })
  })

  it('sums the packages inside a directory no node owns', async () => {
    const loc = (await at('packages'))?.loc
    expect(loc).toMatchObject({ logic: 30, files: 2, basis: 'packages' })
    expect(loc?.byLanguage).toEqual([
      { language: 'Rust', logic: 20 },
      { language: 'TypeScript', logic: 10 },
    ])
    expect(loc?.byRole).toEqual([{ role: 'source', files: 2, lines: 32 }])
  })

  it('sums every repo for the workspace root', async () => {
    const all = await levelView(q, { id: 'w', label: 'w', dir: '' })
    expect(all.loc?.logic).toBe(100)
  })

  it('sumLoc of nothing is zero', () => expect(sumLoc([]).logic).toBe(0))
})
