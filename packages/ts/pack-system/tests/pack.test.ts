// The committed generated/ is what pack.yaml builds, every kind's JSON Schema compiles under an
// independent validator, the vocabulary refers only to what it declares, and an instance the
// engine produced validates, but for the gaps pinned below.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build, enumValues, localName } from '@osdlc/pack-schema'
import { Ajv2020 } from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { describe, expect, it } from 'vitest'
import { ir, validate } from '../src/validate.ts'
import { checkInstance, type Finding, type Instance } from './instance.ts'

const DIR = join(import.meta.dirname, '..', 'src')
const kinds = Object.values(ir.kinds)
const values = (e: string) => enumValues(ir, `system.${e}`)

describe('@osdlc/pack-system', () => {
  it('has an up-to-date generated/', () => {
    const r = build(DIR, { check: true })
    expect(r.errors).toEqual([])
    expect(r.files.filter((f) => f.status !== 'unchanged')).toEqual([])
  })

  it.each(readdirSync(join(DIR, 'generated', 'schema')))('compiles %s under ajv', (file) => {
    const ajv = new Ajv2020({ strict: true, strictRequired: false })
    addFormats.default(ajv)
    expect(() =>
      ajv.compile(JSON.parse(readFileSync(join(DIR, 'generated', 'schema', file), 'utf8'))),
    ).not.toThrow()
  })

  it('places every kind in a layer, every layer in a concern, every aspect on known kinds', () => {
    const layers = new Map(ir.enums['system.Layer']!.values.map((v) => [v.value, v.meta]))
    expect(kinds.filter((k) => !layers.has(k.meta.layer as string)).map((k) => k.name)).toEqual([])
    expect(
      [...layers.values()].filter((m) => !values('Concern').includes(m!.concern as string)),
    ).toEqual([])
    const known = new Set(kinds.map((k) => localName(k.name)))
    const on = ir.enums['system.AspectCategory']!.values.flatMap((v) => v.meta!.on as string[])
    expect(on.filter((k) => !known.has(k))).toEqual([])
    expect(
      kinds.filter((k) => !['authored', 'observed', 'either'].includes(k.meta.origin as string)),
    ).toEqual([])
  })

  it('reads containment as each kind’s parent ref', () => {
    expect(ir.relations['system.contained_by']).toMatchObject({
      from: ['*'],
      to: ['*'],
      inverse: 'contains',
      via: 'parent',
    })
    expect(ir.kinds['system.module']!.props.parent!.ref).toEqual([
      'system.package',
      'system.module',
    ])
    const pkg = { id: 'pkg:npm/vue', label: 'vue', manifestKind: 'package' }
    expect(validate('package', { ...pkg, parent: 'repo:github.com/a/b' }).ok).toBe(true)
    expect(validate('package', { ...pkg, parent: 'tool:moon' }).issues).toEqual([
      expect.objectContaining({ path: '/parent', rule: 'ref' }),
    ])
    // A root takes no parent.
    const repo = { id: 'repo:github.com/a/b', label: 'b' }
    expect(validate('repo', { ...repo, parent: 'tool:moon' }).issues).toEqual([
      expect.objectContaining({ path: '/parent', rule: 'strict' }),
    ])
  })

  it('validates a task as the on-demand resolver emits it', () => {
    const task = {
      id: 'task:moon:pack-system:build?repo=github.com/acme/monorepo',
      label: 'build',
      dir: 'packages/ts/pack-system',
      runner: 'moon',
      path: ['moon', 'pack-system', 'build'],
      display: 'moon run pack-system:build',
      argv: ['moon', 'run', 'pack-system:build'],
      source: 'packages/ts/pack-system/moon.yml',
      persistent: { value: false, declared: false },
      executes: 'local',
      parameters: [],
      repo: 'repo:github.com/acme/monorepo',
    }
    expect(validate('task', task).issues).toEqual([])
    expect(validate('task', { ...task, executes: 'cloud' }).issues).toEqual([
      expect.objectContaining({ path: '/executes', rule: 'enum' }),
    ])
  })
})

/**
 * Where an instance the engine emits today and the pack disagree. Each is a producer oddity
 * kept as it is (no producer changes): the pack says what the vocabulary means, and
 * the producer follows up. Each matches on the offending value or the message as well, so a
 * gap that closes, or a new one, fails the fixture test.
 */
export const GAPS: (Pick<Finding, 'where' | 'path' | 'rule'> &
  Partial<Pick<Finding, 'message' | 'value'>> & { name: string; followUp: string })[] = [
  {
    name: 'combine’s alias_of edges carry evidence of kind `derived`, which EvidenceKind lacks',
    where: 'alias_of',
    path: '/evidence/0/kind',
    rule: 'enum',
    value: 'derived',
    followUp: 'add `derived` to EvidenceKind, or give combine an existing kind',
  },
  {
    name: 'code-index rolls a file import up to a repo when no package holds the target file',
    where: 'imports',
    path: '/to',
    rule: 'end',
    message: 'a repo is not a imports to',
    followUp: 'add repo to imports.to, or roll up to the repo root package',
  },
]

const pinned = (f: Finding) =>
  GAPS.find(
    (g) =>
      g.where === f.where &&
      g.path === f.path &&
      g.rule === f.rule &&
      (g.message === undefined || g.message === f.message) &&
      (g.value === undefined || g.value === f.value),
  )

describe('an instance the engine produced', () => {
  const inst = JSON.parse(
    readFileSync(join(import.meta.dirname, 'fixtures', 'instance.json'), 'utf8'),
  ) as Instance
  const findings = checkInstance(ir, inst)

  it('validates, but for the pinned gaps', () => {
    expect(findings.filter((f) => !pinned(f))).toEqual([])
  })

  it('has aspects only on kinds their category lists', () => {
    const on = new Map(
      ir.enums['system.AspectCategory']!.values.map((v) => [v.value, v.meta!.on as string[]]),
    )
    const placed = inst.nodes.flatMap((n) =>
      ((n.aspects as { id: string }[] | undefined) ?? []).map((a) => [a.id.split(':')[0]!, n.kind]),
    )
    expect(placed.length).toBeGreaterThan(0)
    expect(placed.filter(([category, kind]) => !on.get(category!)?.includes(kind!))).toEqual([])
  })

  it.each(GAPS)('still has the gap: $name', (g) => {
    expect(findings.some((f) => pinned(f) === g)).toBe(true)
  })

  it('catches what it should', () => {
    const repo = inst.nodes.find((n) => n.kind === 'repo')!
    const pkg = inst.nodes.find((n) => n.kind === 'package' && n.parent === repo.id)!
    const moon = { id: 'tool:moon', kind: 'tool', label: 'moon', props: { roles: ['runner'] } }
    const bad: Instance = {
      nodes: [
        repo,
        { ...pkg, props: { ...pkg.props, stray: 1, repo: 'repo:github.com/nowhere/x' } },
        { id: 'svc:x', kind: 'gadget', label: 'x', props: {} },
        { ...moon, loose: 1 } as typeof moon,
      ],
      edges: [
        { from: repo.id, to: pkg.id, rel: 'contains', evidence: [] },
        { from: 'tool:moon', to: pkg.id, rel: 'contains', evidence: [] },
        { from: repo.id, to: 'tool:moon', rel: 'contains', evidence: [] },
        { from: pkg.id, to: pkg.id, rel: 'contains', evidence: [] },
        { from: pkg.id, to: repo.id, rel: 'pulls', evidence: [] },
        { from: pkg.id, to: pkg.id, rel: 'depends_on', props: { scope: 'prod' }, evidence: [] },
      ],
    }
    expect(checkInstance(ir, bad).map((f) => `${f.where} ${f.path} ${f.rule}`)).toEqual([
      'package /stray strict',
      'package /repo resolves',
      'gadget  kind',
      'tool /loose strict',
      'contains /from end',
      'contains /to end',
      'contains /from stored',
      'pulls  relation',
      'depends_on /props/specifierKind required',
      'depends_on /props/range required',
    ])
  })
})

/** The full instance, when `SYSTEM_MODEL_INSTANCE` names one: every finding a pinned gap. */
describe.skipIf(!process.env.SYSTEM_MODEL_INSTANCE)(
  'the instance SYSTEM_MODEL_INSTANCE names',
  () => {
    it('validates, but for the pinned gaps', () => {
      const inst = JSON.parse(readFileSync(process.env.SYSTEM_MODEL_INSTANCE!, 'utf8')) as Instance
      expect(checkInstance(ir, inst).filter((f) => !pinned(f))).toEqual([])
    })
  },
)
