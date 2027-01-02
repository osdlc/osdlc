// Runs the built package under Node. The unit tests run the TypeScript source
// (vitest.config.ts aliases the package name to it), so nothing else runs
// dist/. Without this check, a broken build output would pass every other
// check and fail on the consumer's machine.
//
// It imports the package by name, so Node resolves it through `exports` as a
// consumer would. `pnpm run smoke` runs it here, where the name resolves to
// this package's own dist/. `package-checks ts` copies it into a clean project
// that installed the tarball, so it must not import other repo files. It is
// not a test-runner suite and is not in `files`.
//
// It works in a temporary folder and passes `env: {}`, so the machine's own
// OSDLC_PROJECT_FILE changes nothing.

import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  ConfigProblemsError,
  SPEC_VERSION,
  STANDARD_JOBS,
  findProjectRoot,
  loadProject,
  parsePortfolio,
  projectJsonSchema,
  toolFor,
  workflowPlan,
} from '@osdlc/config'

const require = createRequire(import.meta.url)
const root = realpathSync(mkdtempSync(join(tmpdir(), 'osdlc-config-smoke-')))
try {
  mkdirSync(join(root, 'osdlc/.local'), { recursive: true })
  mkdirSync(join(root, 'src'), { recursive: true })
  writeFileSync(
    join(root, 'osdlc/project.yaml'),
    'slug: smoke\nworkflows:\n  setup:\n    - echo one\n    - run: more\n  more:\n    - echo two\ntools:\n  code-search: [dossier, ripgrep]\n',
  )
  writeFileSync(join(root, 'osdlc/.local/project.yaml'), 'tools:\n  code-search: ripgrep\n')

  assert.equal(findProjectRoot(join(root, 'src')), root)
  const { project, corpusPath } = loadProject(root, { env: {} })
  assert.equal(project.slug, 'smoke')
  assert.equal(project.version, SPEC_VERSION)
  assert.equal(corpusPath, join(root, 'osdlc/corpus'))
  assert.deepEqual(toolFor(project, 'code-search')?.use, ['ripgrep'])
  assert.deepEqual(workflowPlan(project, 'setup'), [
    { command: 'echo one' },
    { command: 'echo two' },
  ])
  assert.equal(STANDARD_JOBS.length, 12)

  writeFileSync(join(root, 'osdlc/project.yaml'), 'slug: Not_A_Name\n')
  assert.throws(() => loadProject(root, { env: {} }), ConfigProblemsError)

  const portfolio = parsePortfolio('members:\n  - repo: github.com/osdlc/osdlc\n')
  assert.equal(portfolio.ok, true)

  // The shipped schema files are the ones the reader generates.
  assert.deepEqual(require('@osdlc/config/schemas/project.json'), projectJsonSchema())
} finally {
  rmSync(root, { recursive: true, force: true })
}

console.log('smoke ok')
