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
