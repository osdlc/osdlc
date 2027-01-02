/**
 * The checked-in JSON Schemas are what the source generates, and the patterns
 * they hold agree with the checks the reader runs.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect, test } from 'vitest'

import { PROJECT_PATH_PATTERN, isRepository, projectPathProblem } from '../src/names.ts'

import { readSuite } from './conformance.ts'
import { SCHEMA_FILES } from './schemas.ts'

test.each(SCHEMA_FILES)('$path is up to date (pnpm run schemas:write)', ({ path, text }) => {
  expect(readFileSync(path, 'utf8')).toBe(text)
})

test('the path pattern agrees with projectPathProblem on every suite path', () => {
  const pattern = new RegExp(PROJECT_PATH_PATTERN)
  for (const c of readSuite().sections['project_path']!.cases) {
    const path = c.input['path'] as string
    expect([path, pattern.test(path)]).toEqual([path, projectPathProblem(path) === null])
  }
})

test('the repository pattern in the checked-in schema agrees with isRepository', () => {
  const schema = JSON.parse(
    readFileSync(join(import.meta.dirname, '../schemas/portfolio.json'), 'utf8'),
  ) as {
    properties: { members: { items: { anyOf: { properties: { repo?: { pattern: string } } }[] } } }
  }
  const source = schema.properties.members.items.anyOf.find((m) => m.properties.repo)?.properties
    .repo?.pattern
  expect(source).toBeDefined()
  for (const c of readSuite().sections['repository']!.cases) {
    const repo = c.input['repo'] as string
    expect([repo, new RegExp(source!).test(repo)]).toEqual([repo, isRepository(repo)])
  }
})
