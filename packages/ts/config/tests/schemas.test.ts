/**
 * The checked-in JSON Schemas are what the source generates, and the patterns
 * they hold agree with the checks the reader runs.
 */
import { readFileSync } from 'node:fs'

import { expect, test } from 'vitest'

import { PROJECT_PATH_PATTERN, isRepository, projectPathProblem } from '../src/names.ts'
import { REPOSITORY } from '../src/names.ts'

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

test('the repository pattern agrees with isRepository, but for a .git ending', () => {
  for (const c of readSuite().sections['repository']!.cases) {
    const repo = c.input['repo'] as string
    expect([repo, REPOSITORY.test(repo) && !repo.endsWith('.git')]).toEqual([
      repo,
      isRepository(repo),
    ])
  }
})
