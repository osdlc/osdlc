/**
 * Converting an older `sdlc.yaml`: what is kept, what is reported, and what a
 * repository's conversion writes.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { applyConversion, convertLegacy, planConversion } from '../src/convert.ts'
import { loadProject } from '../src/load.ts'
import { parseProject } from '../src/project.ts'

const OLD = {
  version: 3,
  slug: 'dev',
  entities: 'sdlc/entities',
  lease_authority: 'origin',
  workflows: {
    check: ['scripts/gate.sh task:check'],
    setup: [{ run: 'build-cli' }, 'bun install'],
    'build-cli': { steps: ['bash scripts/build.sh'], profile: 'deep', host: 'tmux' },
    hooked: [{ script: 'make', when: 'deps-missing' }],
    Bad_Name: ['make'],
  },
  profiles: {
    verify: ['claude/sonnet'],
    deep: { order: ['claude/opus'], host: 'tmux' },
    one: 'codex',
  },
  tracker: { kind: 'github' },
  code_host: { override: null },
  orchestrator: {
    limits: { total: 1 },
    merge: { allowed_targets: ['main'] },
    target_branch: 'main',
  },
  pr_update: { strategy: 'merge' },
  notify: { channel: 'desktop' },
  mystery: true,
}

test('the kept settings become a valid project file', () => {
  const converted = convertLegacy(OLD)
  expect(converted.problems).toEqual([])
  expect(converted.recordsFrom).toBe('sdlc/entities')
  expect(converted.project).toEqual({
    version: 1,
    slug: 'dev',
    data: { corpus: { path: 'osdlc/corpus' } },
    workflows: {
      check: ['scripts/gate.sh task:check'],
      setup: [{ run: 'build-cli' }, 'bun install'],
      'build-cli': ['bash scripts/build.sh'],
      hooked: [],
    },
    profiles: { verify: ['claude/sonnet'], deep: ['claude/opus'], one: ['codex'] },
    tools: { tracker: 'github' },
  })
  const read = parseProject(converted.text, { unknownTopLevel: 'reject' })
  expect(read.ok && read.value.project.workflows['setup']).toEqual({
    steps: [{ run: 'build-cli' }, { command: 'bun install' }],
  })
  expect(converted.text.endsWith('\n')).toBe(true)
  expect(converted.text.endsWith('\n\n')).toBe(false)
})

test('every other setting is reported with its owner, in the old file order', () => {
  expect(convertLegacy(OLD).notCarried.map((n) => `${n.key} -> ${n.home}`)).toEqual([
    'lease_authority -> tool',
    'workflows.build-cli.profile -> workflow',
    'workflows.build-cli.host -> workstation',
    'workflows.hooked.0 -> workflow',
    'workflows.Bad_Name -> workflow',
    'profiles.deep.host -> workstation',
    'orchestrator.limits -> tool',
    'orchestrator.merge -> tool',
    'orchestrator.target_branch -> dropped',
    'pr_update -> tool',
    'notify -> workstation',
    'mystery -> unknown',
  ])
  const owners = Object.fromEntries(convertLegacy(OLD).notCarried.map((n) => [n.key, n.owner]))
  expect(owners['orchestrator.limits']).toBe('the unattended loop')
  expect(owners['orchestrator.merge']).toBe('custom-house, as the pr:merge gate')
  expect(owners['pr_update']).toBe('pr-update')
})

test('an empty old file gives a project with the default corpus', () => {
  const converted = convertLegacy({})
  expect(converted.text).toBe('version: 1\ndata:\n  corpus:\n    path: osdlc/corpus\n')
  expect(converted.notCarried).toEqual([])
})

test('a result that breaks the spec is reported, not written', () => {
  const converted = convertLegacy({ workflows: { setup: [{ run: 'missing' }] } })
  expect(converted.problems.map((p) => p.kind)).toEqual(['unknown_workflow'])
})

let dir: string
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'osdlc-convert-')))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function write(rel: string, text: string): void {
  const path = join(dir, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

test('a repository is converted: the file written, the records moved, the ignores added', () => {
  write(
    'sdlc/sdlc.yaml',
    'slug: dev\nworkflows:\n  check: [make check]\npr_update:\n  strategy: merge\n',
  )
  write('sdlc/entities/decisions/D-1.md', '# D-1\n')
  write('.gitignore', 'node_modules/')

  const plan = planConversion(dir)
  expect(plan.blockers).toEqual([])
  expect(plan.move).toEqual({ from: join(dir, 'sdlc/entities'), to: join(dir, 'osdlc/corpus') })
  expect(plan.ignore).toEqual(['osdlc/.local/', 'osdlc/.cache/'])
  expect(existsSync(join(dir, 'osdlc'))).toBe(false)

  applyConversion(plan)
  expect(readFileSync(join(dir, 'osdlc/corpus/decisions/D-1.md'), 'utf8')).toBe('# D-1\n')
  expect(existsSync(join(dir, 'sdlc/entities'))).toBe(false)
  expect(existsSync(join(dir, 'sdlc/sdlc.yaml'))).toBe(true)
  expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toBe(
    'node_modules/\nosdlc/.local/\nosdlc/.cache/\n',
  )
  const loaded = loadProject(dir, { env: {}, unknownTopLevel: 'reject' })
  expect(loaded.project.slug).toBe('dev')
  expect(loaded.project.workflows['check']).toEqual({ steps: [{ command: 'make check' }] })

  const again = planConversion(dir)
  expect(again.blockers).toEqual([`${join(dir, 'osdlc/project.yaml')} exists already`])
  expect(again.ignore).toEqual([])
  expect(() => applyConversion(again)).toThrow('cannot be applied')
})

test('a repository with no old file cannot be converted', () => {
  const plan = planConversion(dir)
  expect(plan.blockers).toEqual([`${join(dir, 'sdlc/sdlc.yaml')} does not exist`])
})

test('records already in place are not moved', () => {
  write('sdlc/sdlc.yaml', 'entities: osdlc/corpus\n')
  write('osdlc/corpus/note.md', 'x\n')
  const plan = planConversion(dir)
  expect(plan.blockers).toEqual([])
  expect(plan.move).toBeNull()
})

test('what is dropped from tracker, code_host and a workflow that is not steps is listed', () => {
  const { notCarried, project } = convertLegacy({
    tracker: { kind: 'github', repo: 'o/r' },
    code_host: { override: 'forgejo', url: 'https://f.example' },
    workflows: { check: 'bun test', lint: null, deep: { steps: 'oops' } },
  })
  expect(project['tools']).toEqual({ tracker: 'github', 'code-host': 'forgejo' })
  expect(project['workflows']).toBeUndefined()
  expect(notCarried.map((n) => n.key)).toEqual([
    'tracker.repo',
    'code_host.url',
    'workflows.check',
    'workflows.lint',
    'workflows.deep',
  ])
})

test('a command written as a block converts as it is', () => {
  const converted = convertLegacy({ workflows: { setup: ['echo one\necho two\n'] } })
  expect(converted.problems).toEqual([])
  expect(parseProject(converted.text).ok).toBe(true)
})

test('a records folder outside the project, or one that holds the old file, blocks the plan', () => {
  mkdirSync(join(dir, 'repo/sdlc'), { recursive: true })
  mkdirSync(join(dir, 'sibling'), { recursive: true })
  const root = join(dir, 'repo')
  const plan = (entities: string) => {
    writeFileSync(join(root, 'sdlc/sdlc.yaml'), `entities: ${JSON.stringify(entities)}\n`)
    return planConversion(root)
  }
  for (const entities of ['../sibling', '/tmp', 'sdlc', '.', 'sdlc/..']) {
    const made = plan(entities)
    expect([entities, made.blockers.length, made.move]).toEqual([entities, 1, null])
    expect(() => applyConversion(made)).toThrow('cannot be applied')
  }
  expect(existsSync(join(dir, 'sibling'))).toBe(true)
  expect(existsSync(join(root, 'osdlc'))).toBe(false)
})

test('each thing that blocks a plan is named', () => {
  write('sdlc/sdlc.yaml', 'a: [unclosed\n')
  expect(planConversion(dir).blockers[0]).toContain('sdlc.yaml: ')
  write('sdlc/sdlc.yaml', '- a\n')
  expect(planConversion(dir).blockers).toEqual([`${join(dir, 'sdlc/sdlc.yaml')} is not a mapping`])
  write('sdlc/sdlc.yaml', 'slug: Bad_Slug\n')
  expect(planConversion(dir).blockers[0]).toContain('would not follow the spec: slug')
  write('sdlc/sdlc.yaml', 'slug: dev\n')
  write('sdlc/entities/a.md', 'x\n')
  write('osdlc/corpus/b.md', 'x\n')
  expect(planConversion(dir).blockers).toEqual([`${join(dir, 'osdlc/corpus')} exists already`])
})

test('the corpusPath option moves the records there and writes it in the file', () => {
  write('sdlc/sdlc.yaml', 'slug: dev\n')
  write('sdlc/entities/a.md', 'x\n')
  const plan = planConversion(dir, { corpusPath: 'osdlc/model' })
  expect(plan.move?.to).toBe(join(dir, 'osdlc/model'))
  applyConversion(plan)
  expect(loadProject(dir, { env: {} }).corpusPath).toBe(join(dir, 'osdlc/model'))
  expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toBe('osdlc/.local/\nosdlc/.cache/\n')
})

test('a move that fails leaves the repository as it was, so the plan can run again', () => {
  write('sdlc/sdlc.yaml', 'slug: dev\n')
  write('sdlc/entities/a.md', 'x\n')
  const plan = planConversion(dir)
  rmSync(join(dir, 'sdlc/entities'), { recursive: true })
  expect(() => applyConversion(plan)).toThrow()
  expect(existsSync(join(dir, 'osdlc/project.yaml'))).toBe(false)
  write('sdlc/entities/a.md', 'x\n')
  applyConversion(planConversion(dir))
  expect(existsSync(join(dir, 'osdlc/corpus/a.md'))).toBe(true)
})

test('a corpus folder inside the records folder blocks the plan', () => {
  write('sdlc/sdlc.yaml', 'entities: docs\n')
  write('docs/a.md', 'x\n')
  const plan = planConversion(dir, { corpusPath: 'docs/corpus' })
  expect(plan.move).toBeNull()
  expect(plan.blockers).toEqual([
    `${join(dir, 'docs/corpus')} is inside ${join(dir, 'docs')}, so the folder cannot be moved into itself`,
  ])
})
