// Render a treemap as a standalone SVG string, for a page with no Vue.
import type { ModuleCell } from '@osdlc/system-model-views'
import {
  standaloneTreemapStyle,
  treemapLegend,
  treemapSvg,
  treemapVars,
} from '@osdlc/system-model-views-vue/render/treemap-svg'
import type { TreemapSvgOptions } from '@osdlc/system-model-views-vue/render/treemap-svg'
import { expect, test } from 'vitest'

const root: ModuleCell = {
  name: 'a',
  path: 'a',
  kind: 'dir',
  logic: 10,
  files: 1,
  children: [
    { name: 'x.ts', path: 'a/x.ts', kind: 'module', logic: 10, files: 1, language: 'TypeScript' },
  ],
}

test('treemapSvg makes an SVG that carries its own colours', () => {
  const options: TreemapSvgOptions = { width: 320, height: 200, style: standaloneTreemapStyle() }
  const svg = treemapSvg(root, options)
  expect(svg.startsWith('<svg')).toBe(true)
  expect(svg).toContain('x.ts')
  expect(treemapLegend(root).languages.map((l) => l.language)).toEqual(['TypeScript'])
  expect(treemapVars('dark')['--tm-bg']).toBeTruthy()
})
