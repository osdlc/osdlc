/**
 * Reading from disk: finding the root, the personal overlay, and the
 * portfolio file.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { defineConfigSection } from '@osdlc/config-layers'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { z } from 'zod'

import {
  PORTFOLIO_FILE,
  PROJECT_FILE_ENV,
  findProjectRoot,
  loadPortfolio,
  loadProject,
  resolveProjectPath,
} from '../src/load.ts'
import { LOCAL_PROJECT_FILE, PROJECT_FILE } from '../src/names.ts'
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
  write(LOCAL_PROJECT_FILE, 'slug: mine\ndata:\n  corpus:\n    path: elsewhere\n')
  expect(problems(() => loadProject(dir, { env: {} }))).toEqual([
    'local_not_allowed slug',
    'local_not_allowed data',
  ])
})

const reviewSection = (layers: ('project' | 'local')[]) =>
  defineConfigSection({
    key: 'review',
    schema: z
      .strictObject({ passes: z.number().int().default(3), watch: z.array(z.string()).default([]) })
      .prefault({}),
    meta: {
      category: 'work',
      consumers: ['src/review.ts#run'],
      enforcement: 'read',
      layers,
      applies_via: 'read',
      runs_in: ['cli'],
    },
  })

test("a tool's section in the personal file is treated as in the project file when nothing mounts it", () => {
  write(PROJECT_FILE, 'review:\n  passes: 2\n')
  write(LOCAL_PROJECT_FILE, 'review:\n  passes: 1\nother: 1\n')
  expect(loadProject(dir, { env: {} }).unknownKeys).toEqual(['review', 'other'])
  expect(problems(() => loadProject(dir, { env: {}, unknownTopLevel: 'reject' }))).toEqual([
    'unknown_key review',
    'unknown_key other',
  ])
})

test('a mounted section that allows the personal file merges, and a list is replaced whole', () => {
  write(PROJECT_FILE, 'review:\n  passes: 2\n  watch: [a, b]\n')
  write(LOCAL_PROJECT_FILE, 'review:\n  watch: [c]\n')
  const loaded = loadProject(dir, { env: {}, sections: [reviewSection(['project', 'local'])] })
  expect(loaded.sections['review']).toEqual({ passes: 2, watch: ['c'] })
})

test('a mounted section that does not allow the personal file is refused there', () => {
  write(LOCAL_PROJECT_FILE, 'review:\n  passes: 1\n')
  expect(
    problems(() => loadProject(dir, { env: {}, sections: [reviewSection(['project'])] })),
  ).toEqual(['local_not_allowed review'])
})

test('a mounted top-level list named schedules is replaced whole, like any list', () => {
  const schedules = defineConfigSection({
    key: 'schedules',
    schema: z.array(z.strictObject({ name: z.string(), at: z.string() })).default([]),
    meta: { ...reviewSection(['project', 'local']).meta, consumers: ['src/clock.ts#run'] },
  })
  write(PROJECT_FILE, 'schedules:\n  - { name: a, at: "1" }\n  - { name: b, at: "2" }\n')
  write(LOCAL_PROJECT_FILE, 'schedules:\n  - { name: b, at: "3" }\n')
  expect(loadProject(dir, { env: {}, sections: [schedules] }).sections['schedules']).toEqual([
    { name: 'b', at: '3' },
  ])
})

test('a fault in the personal file names that file, not the project file', () => {
  const project = write(PROJECT_FILE, 'slug: dev\n')
  const local = write(LOCAL_PROJECT_FILE, 'a: [unclosed\n')
  let caught: unknown
  try {
    loadProject(dir, { env: {} })
  } catch (e) {
    caught = e
  }
  expect(caught).toBeInstanceOf(ConfigProblemsError)
  const error = caught as ConfigProblemsError
  expect(error.files).toEqual([project, local])
  expect(error.problems[0]?.message).toMatch(/^osdlc\/\.local\/project\.yaml: /)

  write(LOCAL_PROJECT_FILE, 'version: 9\n')
  try {
    loadProject(dir, { env: {} })
  } catch (e) {
    caught = e
  }
  expect((caught as ConfigProblemsError).problems[0]?.message).toMatch(
    /^osdlc\/\.local\/project\.yaml: version 9/,
  )
})

test('a project file that cannot be read is unreadable', () => {
  mkdirSync(join(dir, PROJECT_FILE), { recursive: true })
  expect(problems(() => loadProject(dir, { env: {} }))).toEqual(['unreadable (root)'])
})

test('the variable naming a file that is not there is a problem, not another error', () => {
  const missing = join(dir, 'nope.yaml')
  let caught: unknown
  try {
    loadProject(dir, { env: { [PROJECT_FILE_ENV]: missing } })
  } catch (e) {
    caught = e
  }
  const error = caught as ConfigProblemsError
  expect(error).toBeInstanceOf(ConfigProblemsError)
  expect(error.files).toEqual([missing])
  expect(error.problems.map((p) => `${p.kind} ${p.path}`)).toEqual(['unreadable (root)'])
  expect(error.message.split('\n')).toHaveLength(2)
})

test('a key named __proto__ in the personal file cannot set what the project is', () => {
  write(PROJECT_FILE, 'workflows: {}\n')
  write(
    LOCAL_PROJECT_FILE,
    '__proto__:\n  slug: other\n  data:\n    corpus:\n      path: elsewhere\n',
  )
  const loaded = loadProject(dir, { env: {} })
  expect(loaded.project.slug).not.toBe('other')
  expect(loaded.corpusPath).toBe(join(dir, 'osdlc/corpus'))
  expect(loaded.unknownKeys).toEqual(['__proto__'])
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
  write(PORTFOLIO_FILE, 'members: [unclosed\n')
  expect(problems(() => loadPortfolio(dir))).toEqual(['yaml (root)'])
  write(PORTFOLIO_FILE, '- a\n')
  expect(problems(() => loadPortfolio(dir))).toEqual(['not_mapping (root)'])
})
