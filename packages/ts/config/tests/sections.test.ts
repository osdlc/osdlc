/**
 * The sections: their meta is well formed, and a tool's own section is
 * checked beside them.
 */
import { checkConfigMeta, defineConfigSection } from '@osdlc/config-layers'
import { expect, test } from 'vitest'
import { z } from 'zod'

import { STANDARD_JOBS, WORKFLOW_ROLES } from '../src/jobs.ts'
import { NAME } from '../src/names.ts'
import { PROBLEM_KINDS } from '../src/problems.ts'
import { checkProject, parseProject, toolFor, workflowPlan } from '../src/project.ts'
import { PROJECT_SECTIONS } from '../src/sections.ts'

import { readSuite } from './conformance.ts'

test('every section has well-formed meta', () => {
  const shape = Object.fromEntries(PROJECT_SECTIONS.map((s) => [s.key, s.schema]))
  expect(checkConfigMeta(shape)).toEqual([])
})

test('the published names are names, and there are twelve jobs', () => {
  expect(STANDARD_JOBS).toHaveLength(12)
  for (const name of [...WORKFLOW_ROLES, ...STANDARD_JOBS.map((j) => j.name)]) {
    expect(NAME.test(name)).toBe(true)
  }
  expect(new Set(STANDARD_JOBS.map((j) => j.name)).size).toBe(12)
})

test('every error kind in the suite is one the package names', () => {
  const kinds = Object.values(readSuite().sections).flatMap((s) =>
    s.cases.flatMap((c) => (c.error === undefined ? [] : [c.error.kind])),
  )
  expect(kinds.filter((k) => !(PROBLEM_KINDS as readonly string[]).includes(k))).toEqual([])
})

const uploadSection = defineConfigSection({
  key: 'upload',
  schema: z
    .object({ endpoint: z.string().default('').describe('The server that receives uploads.') })
    .strict()
    .prefault({})
    .describe('Where the upload tool sends files.'),
  meta: {
    category: 'integration',
    consumers: ['src/upload.ts#upload'],
    layers: ['project', 'local'],
    applies_via: 'read',
    enforcement: 'read',
    runs_in: ['cli'],
  },
})

test("a tool's own section is checked beside the spec's, and is no longer unknown", () => {
  const text = 'upload:\n  endpoint: https://up.example\n'
  const alone = parseProject(text)
  expect(alone.ok && alone.value.unknownKeys).toEqual(['upload'])

  const mounted = parseProject(text, { sections: [uploadSection], unknownTopLevel: 'reject' })
  expect(mounted.ok && mounted.value.sections).toEqual({
    upload: { endpoint: 'https://up.example' },
  })

  const absent = checkProject({}, { sections: [uploadSection] })
  expect(absent.ok && absent.value.sections).toEqual({ upload: { endpoint: '' } })

  const wrong = parseProject('upload:\n  endpont: x\n', { sections: [uploadSection] })
  expect(wrong).toEqual({
    ok: false,
    problems: [
      {
        kind: 'unknown_key',
        path: 'upload.endpont',
        message: 'the spec does not define this key',
      },
    ],
  })
})

test('every problem of a file is reported, not only the first', () => {
  const checked = parseProject('slug: Bad\ndata:\n  corpus:\n    path: /abs\ntools:\n  a: 1\n')
  expect(!checked.ok && checked.problems.map((p) => `${p.kind} ${p.path}`)).toEqual([
    'invalid_name slug',
    'invalid_path data.corpus.path',
    'invalid tools.a',
  ])
})

test('toolFor gives the choice for a job, or null', () => {
  const checked = parseProject('tools:\n  code-search: [dossier, ripgrep]\n')
  if (!checked.ok) throw new Error('expected a valid project')
  expect(toolFor(checked.value.project, 'code-search')?.use).toEqual(['dossier', 'ripgrep'])
  expect(toolFor(checked.value.project, 'tracker')).toBeNull()
})

test('toolFor and workflowPlan look up own names only', () => {
  const parsed = parseProject('tools:\n  agent: claude\n')
  if (!parsed.ok) throw new Error('expected a valid project')
  expect(toolFor(parsed.value.project, 'constructor')).toBeNull()
  expect(workflowPlan(parsed.value.project, 'constructor')).toBeNull()
})
