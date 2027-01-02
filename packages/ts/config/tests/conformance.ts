/**
 * Runs the config conformance suite's cases against this package.
 *
 * `packages/conformance/config/suite.json` is the family's suite, and this
 * package is its reference implementation. `conformance-write.ts` calls
 * {@link run} to write each case's `expect` or `error`, and
 * `conformance.test.ts` calls it to check them, so the two cannot drift.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { slugFromFolder } from '../src/load.ts'
import { isMapping, isRepository, projectPathProblem } from '../src/names.ts'
import { parsePortfolio, resolvePortfolio } from '../src/portfolio.ts'
import type { Checked } from '../src/problems.ts'
import {
  checkProjectWithPersonal,
  parseConfigText,
  parseProject,
  workflowPlan,
} from '../src/project.ts'

/** The suite file, by its path in the repository. */
export const SUITE_PATH = join(import.meta.dirname, '../../../conformance/config/suite.json')

export interface Case {
  name: string
  input: Record<string, unknown>
  expect?: Record<string, unknown>
  error?: { kind: string; message?: string }
  platforms?: string[]
  skip?: Record<string, string>
}

export interface Suite {
  family: string
  reference: string
  referenceVersion: string
  sections: Record<string, { description: string; cases: Case[] }>
}

/** What a case gives: its `expect`, or its `error`. */
export type Outcome = { expect: Record<string, unknown> } | { error: { kind: string } }

/** A checked value as an outcome: the value, or the kind of the first problem. */
function outcome<T>(checked: Checked<T>, expect: (value: T) => Record<string, unknown>): Outcome {
  if (checked.ok) return { expect: expect(checked.value) }
  const first = checked.problems[0]
  if (first === undefined) throw new Error('a failed check must name a problem')
  return { error: { kind: first.kind } }
}

const SECTIONS: Record<string, (input: Record<string, unknown>) => Outcome> = {
  project: (input) =>
    outcome(
      parseProject(input['text'] as string, {
        unknownTopLevel: input['reject'] === true ? 'reject' : 'report',
      }),
      (value) => ({ project: value.project, unknownKeys: value.unknownKeys }),
    ),
  workflow_plan: (input) =>
    outcome(parseProject(input['text'] as string), (value) => ({
      plan: workflowPlan(value.project, input['workflow'] as string),
    })),
  portfolio: (input) =>
    outcome(parsePortfolio(input['text'] as string), (value) => ({ portfolio: value })),
  portfolio_resolve: (input) => {
    const others = input['others'] as Record<string, string>
    const start = parsePortfolio(input['text'] as string)
    if (!start.ok) return outcome(start, () => ({}))
    const find = (repo: string) => {
      const text = others[repo]
      if (text === undefined) return null
      const parsed = parsePortfolio(text)
      return parsed.ok ? parsed.value : null
    }
    return outcome(
      resolvePortfolio(start.value, find, input['start'] as string | undefined),
      (repos) => ({ repos }),
    )
  },
  problems: (input) => {
    const text = input['text'] as string
    const checked: Checked<unknown> =
      input['file'] === 'portfolio'
        ? parsePortfolio(text)
        : parseProject(text, { unknownTopLevel: input['reject'] === true ? 'reject' : 'report' })
    const problems = checked.ok ? [] : checked.problems
    return { expect: { problems: problems.map((p) => ({ kind: p.kind, path: p.path })) } }
  },
  personal: (input) => {
    const docs = [input['project'], input['personal']].map((text) => {
      const doc = parseConfigText(text as string)
      if (!doc.ok) throw new Error('a personal case takes two files that are YAML')
      const value = doc.value ?? {}
      if (!isMapping(value)) throw new Error('a personal case takes two files that are mappings')
      return value
    })
    const checked = checkProjectWithPersonal(docs[0] ?? {}, docs[1] ?? {}, {
      unknownTopLevel: input['reject'] === true ? 'reject' : 'report',
    })
    if (checked.ok) {
      return { expect: { project: checked.value.project, unknownKeys: checked.value.unknownKeys } }
    }
    return { expect: { problems: checked.problems.map((p) => ({ kind: p.kind, path: p.path })) } }
  },
  project_path: (input) => ({
    expect: { ok: projectPathProblem(input['path'] as string) === null },
  }),
  repository: (input) => ({ expect: { ok: isRepository(input['repo'] as string) } }),
  slug_from_folder: (input) => ({ expect: { slug: slugFromFolder(input['folder'] as string) } }),
}

/** The sections this runner knows. */
export const SECTION_NAMES = Object.keys(SECTIONS)

const CASE_KEYS = ['name', 'input', 'expect', 'error', 'platforms', 'skip']

/** The keys of `obj` that `known` does not list. */
function unknownKeys(obj: object, known: readonly string[]): string[] {
  return Object.keys(obj).filter((k) => !known.includes(k))
}

/**
 * Reads the suite, and fails on a key in the file, a section or a case that
 * this runner does not know, so nothing in it is ignored.
 */
export function readSuite(): Suite {
  const suite = JSON.parse(readFileSync(SUITE_PATH, 'utf8')) as Suite
  const problems = unknownKeys(suite, ['family', 'reference', 'referenceVersion', 'sections'])
  for (const [name, section] of Object.entries(suite.sections)) {
    if (!(name in SECTIONS)) problems.push(`section ${name}`)
    problems.push(...unknownKeys(section, ['description', 'cases']).map((k) => `${name}: ${k}`))
    for (const c of section.cases) {
      problems.push(...unknownKeys(c, CASE_KEYS).map((k) => `${name}: ${c.name}: ${k}`))
      if (c.error !== undefined) {
        problems.push(
          ...unknownKeys(c.error, ['kind', 'message']).map((k) => `${name}: ${c.name}: error.${k}`),
        )
      }
    }
  }
  if (problems.length > 0) throw new Error(`the suite has unknown keys: ${problems.join(', ')}`)
  return suite
}

/** Run one case of `section`. */
export function run(section: string, input: Record<string, unknown>): Outcome {
  const runner = SECTIONS[section]
  if (runner === undefined) throw new Error(`unknown section ${section}`)
  // Through JSON, so an outcome holds only what the suite file can.
  return JSON.parse(JSON.stringify(runner(input))) as Outcome
}
