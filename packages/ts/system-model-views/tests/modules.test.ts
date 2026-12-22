import { describe, expect, it } from 'vitest'
import type { Instance, Node } from '@osdlc/system-model-contract'
import { createInstanceQuery } from './support/query.ts'
import { codeTree, layoutTreemap, moduleTree } from '../src/models/index.ts'

const mod = (path: string, logic: number, parent = 'pkg:npm/a', language = 'TypeScript'): Node => ({
  id: `module:${path}`,
  kind: 'module',
  label: path.slice(path.lastIndexOf('/') + 1),
  parent,
  props: { path, language, role: 'source', logic, lines: logic },
})
const nested = (logic: number) => ({
  own: {
    files: 2,
    logic,
    boilerplate: 0,
    comment: 0,
    doc: 0,
    blank: 0,
    byLanguage: [],
    byRole: [],
  },
  total: {
    files: 2,
    logic,
    boilerplate: 0,
    comment: 0,
    doc: 0,
    blank: 0,
    byLanguage: [{ language: 'Rust', logic }],
    byRole: [],
  },
})
const inst: Instance = {
  schema: 'system-model-instance/0',
  root: '/r',
  revision: 'r',
  producedAt: '2026-11-02T00:00:00Z',
  producers: [],
  nodes: [
    { id: 'repo:r', kind: 'repo', label: 'r', dir: '', props: {} },
    { id: 'pkg:npm/a', kind: 'package', label: 'a', parent: 'repo:r', dir: 'a', props: {} },
    {
      id: 'pkg:cargo/b',
      kind: 'package',
      label: 'b',
      parent: 'pkg:npm/a',
      dir: 'a/crates/b',
      props: { loc: nested(50) },
    },
    mod('a/src/lib/x.ts', 30),
    mod('a/src/lib/y.ts', 10),
    mod('a/index.ts', 5),
    mod('a/empty.ts', 0),
    mod('a/crates/b/src/main.rs', 50, 'pkg:cargo/b', 'Rust'),
  ],
  edges: [],
}

describe('moduleTree', () => {
  it('groups modules by directory, collapses single-child chains, and blocks nested packages', async () => {
    const t = (await moduleTree(createInstanceQuery(inst), 'pkg:npm/a'))!
    expect(t.logic).toBe(95)
    expect(t.children!.map((c) => [c.name, c.kind, c.logic])).toEqual([
      ['crates', 'dir', 50],
      ['src/lib', 'dir', 40],
      ['index.ts', 'module', 5],
    ])
    expect(t.children![0]!.children![0]).toMatchObject({
      kind: 'package',
      ref: { id: 'pkg:cargo/b' },
    })
    expect(t.children![1]!.path).toBe('a/src/lib')
  })

  it('is absent for a package with nothing under it', async () => {
    expect(await moduleTree(createInstanceQuery(inst), 'repo:r')).toBeUndefined()
  })
})

describe('codeTree', () => {
  it("draws a directory inside a package from that package's modules", async () => {
    const t = (await codeTree(createInstanceQuery(inst), {
      id: 'dir:a/src',
      label: 'src',
      repo: 'repo:r',
      dir: 'a/src',
    }))!
    expect(t.logic).toBe(40)
    expect(t.children!.map((c) => [c.name, c.logic])).toEqual([['lib', 40]])
  })

  it('draws a directory above packages as their blocks', async () => {
    const t = (await codeTree(createInstanceQuery(inst), {
      id: 'dir:a/crates',
      label: 'crates',
      repo: 'repo:r',
      dir: 'a/crates',
    }))!
    expect(t.children!.map((c) => [c.name, c.kind, c.logic])).toEqual([['b', 'package', 50]])
  })
})

describe('layoutTreemap', () => {
  it('tiles the box with areas proportional to logic lines, children inside parents', async () => {
    const t = (await moduleTree(createInstanceQuery(inst), 'pkg:npm/a'))!
    const rects = layoutTreemap(t, 400, 200)
    const top = rects.filter((r) => r.depth === 0)
    expect(top.reduce((s, r) => s + r.w * r.h, 0)).toBeCloseTo(400 * 200)
    for (const r of top) expect((r.w * r.h) / (400 * 200)).toBeCloseTo(r.cell.logic / 95)
    for (const r of rects.filter((x) => x.depth === 1)) {
      const p = top.find((x) => x.cell.children?.includes(r.cell))!
      expect(r.x).toBeGreaterThanOrEqual(p.x)
      expect(r.x + r.w).toBeLessThanOrEqual(p.x + p.w + 1e-6)
    }
  })

  it('folds cells too small to see into one block', () => {
    const leaf = (i: number, logic: number) => ({
      name: `m${i}.ts`,
      path: `m${i}.ts`,
      kind: 'module' as const,
      logic,
      files: 1,
    })
    const big = Array.from({ length: 3 }, (_, i) => leaf(i, 1000))
    const tiny = Array.from({ length: 50 }, (_, i) => leaf(i + 3, 1))
    const root = {
      name: 'r',
      path: '',
      kind: 'dir' as const,
      logic: 3050,
      files: 53,
      children: [...big, ...tiny],
    }
    const rects = layoutTreemap(root, 200, 100)
    expect(rects).toHaveLength(4)
    expect(rects[3]!.cell).toMatchObject({ name: '50 more', logic: 50, files: 50 })
    expect(rects[3]!.folded).toBe(true)
  })

  it('folds a directory too small to divide', async () => {
    const t = (await moduleTree(createInstanceQuery(inst), 'pkg:npm/a'))!
    expect(layoutTreemap(t, 60, 40).some((r) => r.folded)).toBe(true)
  })
})
