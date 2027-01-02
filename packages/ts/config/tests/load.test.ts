/**
 * Reading from disk: finding the root, the personal overlay, and the
 * portfolio file.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import {
  LOCAL_PROJECT_FILE,
  PORTFOLIO_FILE,
  PROJECT_FILE,
  PROJECT_FILE_ENV,
  findProjectRoot,
  loadPortfolio,
  loadProject,
  resolveProjectPath,
} from '../src/load.ts'
import { ConfigProblemsError } from '../src/problems.ts'

let dir: string
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'osdlc-config-')))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function write(rel: string, text: string): string {
  const path = join(dir, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  return path
}

/** The kinds and paths of the problems `run` throws. */
function problems(run: () => unknown): string[] {
  try {
    run()
  } catch (e) {
    if (e instanceof ConfigProblemsError) return e.problems.map((p) => `${p.kind} ${p.path}`)
    throw e
  }
  throw new Error('expected ConfigProblemsError')
}

test('findProjectRoot gives the nearest folder with a project file, or null', () => {
  write(`repo/${PROJECT_FILE}`, '')
  write(`repo/packages/inner/${PROJECT_FILE}`, '')
  mkdirSync(join(dir, 'repo/packages/inner/src/deep'), { recursive: true })
  mkdirSync(join(dir, 'repo/docs'), { recursive: true })
  expect(findProjectRoot(join(dir, 'repo/docs'))).toBe(join(dir, 'repo'))
  expect(findProjectRoot(join(dir, 'repo/packages/inner/src/deep'))).toBe(
    join(dir, 'repo/packages/inner'),
  )
  expect(findProjectRoot(join(dir, 'repo'))).toBe(join(dir, 'repo'))
  expect(findProjectRoot(dir)).toBeNull()
})

test('a folder named osdlc/project.yaml is not a project file', () => {
  mkdirSync(join(dir, 'repo', PROJECT_FILE), { recursive: true })
  expect(findProjectRoot(join(dir, 'repo'))).toBeNull()
})

test('a folder with no file is a project with every default, named after the folder', () => {
  mkdirSync(join(dir, 'My Repo'))
  const loaded = loadProject(join(dir, 'My Repo'), { env: {} })
  expect(loaded.project.slug).toBe('my-repo')
  expect(loaded.project.data.corpus.path).toBe('osdlc/corpus')
  expect(loaded.corpusPath).toBe(join(dir, 'My Repo', 'osdlc', 'corpus'))
  expect(loaded.files).toEqual({
    project: join(dir, 'My Repo', 'osdlc', 'project.yaml'),
    local: join(dir, 'My Repo', 'osdlc', '.local', 'project.yaml'),
  })
})

test('the slug the file sets wins over the folder name', () => {
  write(PROJECT_FILE, 'slug: dev\n')
  expect(loadProject(dir, { env: {} }).project.slug).toBe('dev')
})

test('the personal file is merged over the project file, key by key', () => {
  write(
    PROJECT_FILE,
    'tools:\n  code-search: ripgrep\n  code-host: github\nprofiles:\n  default: [claude/standard]\n',
  )
  write(LOCAL_PROJECT_FILE, 'tools:\n  code-search: [dossier, ripgrep]\nx-note: mine\n')
  const { project } = loadProject(dir, { env: {} })
  expect(project.tools['code-search']?.use).toEqual(['dossier', 'ripgrep'])
  expect(project.tools['code-host']?.use).toEqual(['github'])
  expect(project.profiles).toEqual({ default: ['claude/standard'] })
})

test('the personal file cannot set what the project is', () => {
  write(PROJECT_FILE, 'slug: dev\n')
  write(LOCAL_PROJECT_FILE, 'slug: mine\ndata:\n  corpus:\n    path: elsewhere\npr-update: {}\n')
  expect(problems(() => loadProject(dir, { env: {} }))).toEqual([
    'local_not_allowed slug',
    'local_not_allowed data',
    'local_not_allowed pr-update',
  ])
})

test('each file is named in a problem with the file as a whole', () => {
  write(PROJECT_FILE, 'slug: [dev\n')
  write(LOCAL_PROJECT_FILE, '- a\n')
  expect(problems(() => loadProject(dir, { env: {} }))).toEqual([
    'yaml (root)',
    'not_mapping (root)',
  ])
})

test('a personal file with a newer version is refused', () => {
  write(LOCAL_PROJECT_FILE, 'version: 2\n')
  expect(problems(() => loadProject(dir, { env: {} }))).toEqual(['unsupported_version version'])
})

test('a fault in the merged file is reported with its kind', () => {
  write(PROJECT_FILE, 'workflows:\n  setup:\n    - run: build\n')
  expect(problems(() => loadProject(dir, { env: {} }))).toEqual([
    'unknown_workflow workflows.setup.0.run',
  ])
})

test('the variable names another project file', () => {
  write(PROJECT_FILE, 'slug: dev\n')
  const other = write('elsewhere/project.yaml', 'slug: other\n')
  expect(loadProject(dir, { env: { [PROJECT_FILE_ENV]: other } }).project.slug).toBe('other')
})

test('unknown top-level keys are reported, or refused on request', () => {
  write(PROJECT_FILE, 'pr-update:\n  strategy: merge\n')
  expect(loadProject(dir, { env: {} }).unknownKeys).toEqual(['pr-update'])
  expect(problems(() => loadProject(dir, { env: {}, unknownTopLevel: 'reject' }))).toEqual([
    'unknown_key pr-update',
  ])
})

test('resolveProjectPath joins a project path onto the root', () => {
  expect(resolveProjectPath(dir, 'osdlc/corpus')).toBe(join(dir, 'osdlc', 'corpus'))
})

test('loadPortfolio reads the file, gives null for none, and throws on a fault', () => {
  expect(loadPortfolio(dir)).toBeNull()
  write(PORTFOLIO_FILE, 'members:\n  - repo: github.com/osdlc/osdlc\n')
  expect(loadPortfolio(dir)).toEqual({
    version: 1,
    slug: null,
    members: [{ repo: 'github.com/osdlc/osdlc', exclude: [] }],
  })
  write(PORTFOLIO_FILE, 'members:\n  - repo: osdlc\n')
  expect(problems(() => loadPortfolio(dir))).toEqual(['invalid_repo members.0.repo'])
})
