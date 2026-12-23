import { describe, expect, it } from 'vitest'
import type { ModuleCell } from '@osdlc/system-model-views'
import {
  standaloneTreemapStyle,
  treemapLegend,
  treemapSvg,
  treemapVars,
} from '../src/render/treemap-svg.ts'

const root: ModuleCell = {
  name: 'app',
  path: 'app',
  kind: 'dir',
  logic: 80,
  files: 3,
  children: [
    {
      name: '<x>.ts',
      path: 'app/x.ts',
      kind: 'module',
      logic: 30,
      files: 1,
      language: 'TypeScript',
    },
    {
      name: 'b',
      path: 'app/b',
      kind: 'package',
      logic: 50,
      files: 2,
      language: 'Rust',
      ref: { id: 'pkg:cargo/b', kind: 'package', label: 'b' },
    },
  ],
}

describe('treemapSvg', () => {
  it('escapes names and links nested packages', () => {
    const svg = treemapSvg(root, { width: 400, height: 200, href: () => '/p/b/' })
    expect(svg).not.toContain('<x>')
    expect(svg).toContain('<a href="/p/b/"><g data-id="pkg:cargo/b"')
  })

  it('keeps http, https and relative links and drops any other scheme', () => {
    const link = (href: string) => treemapSvg(root, { width: 400, height: 200, href: () => href })
    for (const ok of ['https://example.test/b', 'http://example.test/b', '/b/', 'b/index.html'])
      expect(link(ok)).toContain(`<a href="${ok}">`)
    for (const bad of [
      'javascript:alert(1)',
      ' JavaScript:alert(1)',
      'java\tscript:alert(1)',
      'data:text/html,x',
    ])
      expect(link(bad)).not.toContain('<a ')
  })

  it('adds a style element and a link target when asked', () => {
    const svg = treemapSvg(root, {
      width: 400,
      height: 200,
      href: () => '/b',
      target: '_top',
      style: standaloneTreemapStyle(),
    })
    expect(svg).toContain('<style>')
    expect(svg).toContain('target="_top"')
  })
})

describe('treemapLegend and treemapVars', () => {
  it('lists the languages and whether a nested package is present', () => {
    expect(treemapLegend(root)).toEqual({
      languages: ['TypeScript', 'Rust'].map((language) => ({
        language,
        color: expect.stringMatching(/^var\(--tm-c\d\)$/),
      })),
      packages: true,
    })
  })

  it('gives both themes the same variables with different colours', () => {
    const light = treemapVars('light')
    const dark = treemapVars('dark')
    expect(Object.keys(light)).toEqual(Object.keys(dark))
    expect(light['--tm-bg']).not.toBe(dark['--tm-bg'])
  })
})
