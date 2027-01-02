/**
 * The README's examples, through the package name, in a temporary project.
 * Each load passes `env: {}`, so `OSDLC_PROJECT_FILE` on the machine that runs
 * the tests changes nothing.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { defineConfigSection } from '@osdlc/config-layers'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { z } from 'zod'

import {
  type Portfolio,
  ConfigProblemsError,
  findProjectRoot,
  loadPortfolio,
  loadProject,
  parseProject,
  planConversion,
  resolvePortfolio,
  toolFor,
  workflowPlan,
} from '@osdlc/config'

const PROJECT = `version: 1
slug: dev
data:
  corpus:
    path: osdlc/corpus
    elsewhere:
      work_item: github
workflows:
  setup:
    - bun install --frozen-lockfile
    - run: build-cli
  build-cli:
    - bash scripts/build.sh
tools:
  code-search: [dossier, ripgrep]
  code-graph:
    use: dossier
    skill: dossier
`

let root: string
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'osdlc-config-readme-')))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function write(rel: string, text: string): void {
  const path = join(root, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

test('quick start', () => {
  write('osdlc/project.yaml', PROJECT)
  mkdirSync(join(root, 'src/deep'), { recursive: true })

  const found = findProjectRoot(join(root, 'src/deep'))
  expect(found).toBe(root)

  const { project, corpusPath } = loadProject(root, { env: {} })
  expect(project.slug).toBe('dev')
  expect(corpusPath).toBe(join(root, 'osdlc/corpus'))
  expect(project.data.corpus.elsewhere).toEqual({ work_item: 'github' })

  expect(toolFor(project, 'code-search')?.use).toEqual(['dossier', 'ripgrep'])
  expect(toolFor(project, 'code-graph')?.skill).toBe('dossier')
  expect(toolFor(project, 'tracker')).toBeNull()

  expect(workflowPlan(project, 'setup')).toEqual([
    { command: 'bun install --frozen-lockfile' },
    { command: 'bash scripts/build.sh' },
  ])
})

test("one person's settings", () => {
  write('osdlc/project.yaml', PROJECT)
  write('osdlc/.local/project.yaml', 'tools:\n  code-search: ripgrep\n')
  const { project } = loadProject(root, { env: {} })
  expect(toolFor(project, 'code-search')?.use).toEqual(['ripgrep'])
  expect(toolFor(project, 'code-graph')?.use).toEqual(['dossier'])

  write('osdlc/.local/project.yaml', 'slug: mine\n')
  expect(() => loadProject(root, { env: {} })).toThrow(ConfigProblemsError)
})

test('problems', () => {
  const checked = parseProject('slug: My_Repo\ndata:\n  corpus:\n    path: ../records\n')
  expect(checked.ok).toBe(false)
  if (!checked.ok) {
    expect(checked.problems.map((p) => `${p.kind} at ${p.path}`)).toEqual([
      'invalid_name at slug',
      'invalid_path at data.corpus.path',
    ])
  }
})

test('sections', () => {
  const reviewSection = defineConfigSection({
    key: 'review',
    schema: z.strictObject({ passes: z.number().int().min(1).default(3) }).default({ passes: 3 }),
    meta: {
      category: 'work',
      consumers: ['src/review.ts#run'],
      enforcement: 'read',
      layers: ['project', 'local'],
      applies_via: 'read',
      runs_in: ['cli'],
    },
  })
  write('osdlc/project.yaml', 'other_tool:\n  a: 1\nx-note: kept out\n')
  const loaded = loadProject(root, { env: {}, sections: [reviewSection] })
  expect(loaded.sections['review']).toEqual({ passes: 3 })
  expect(loaded.unknownKeys).toEqual(['other_tool'])

  write('osdlc/project.yaml', 'review:\n  passes: 2\n')
  expect(loadProject(root, { env: {}, sections: [reviewSection] }).sections['review']).toEqual({
    passes: 2,
  })
  expect(() => loadProject(root, { env: {}, unknownTopLevel: 'reject' })).toThrow(
    ConfigProblemsError,
  )
})

test('portfolio', () => {
  expect(loadPortfolio(root)).toBeNull()
  write(
    'osdlc/portfolio.yaml',
    'slug: all\nmembers:\n  - repo: github.com/osdlc/osdlc\n  - portfolio: github.com/osdlc/foundation\n',
  )
  const portfolio = loadPortfolio(root)
  expect(portfolio).not.toBeNull()
  const foundation: Portfolio = {
    version: 1,
    slug: 'foundation',
    members: [{ repo: 'github.com/sksizer/dev', exclude: [] }],
  }
  const portfolioOf = (repo: string): Portfolio | null =>
    repo === 'github.com/osdlc/foundation' ? foundation : null
  const resolved = resolvePortfolio(portfolio!, (repo) => portfolioOf(repo))
  expect(resolved.ok).toBe(true)
  if (resolved.ok) {
    expect(resolved.value.map((r) => r.repo)).toEqual([
      'github.com/osdlc/osdlc',
      'github.com/sksizer/dev',
    ])
  }
})

test('converting an older sdlc.yaml', () => {
  write('sdlc/sdlc.yaml', 'slug: dev\ntracker:\n  kind: github\nmerge:\n  strategy: squash\n')
  mkdirSync(join(root, 'sdlc/entities'), { recursive: true })
  const plan = planConversion(root)
  expect(plan.blockers).toEqual([])
  expect(plan.write.path).toBe(join(root, 'osdlc/project.yaml'))
  expect(plan.move).toEqual({ from: join(root, 'sdlc/entities'), to: join(root, 'osdlc/corpus') })
  expect(plan.notCarried.map((n) => n.key)).toContain('merge')
  expect(parseProject(plan.write.text).ok).toBe(true)
})
