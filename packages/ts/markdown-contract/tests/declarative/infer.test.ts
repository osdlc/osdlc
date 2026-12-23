/**
 * Unit tests for `inferConfig`. The main checks are the fixtures in `tests/fixtures/infer`
 * (accept-by-construction and deterministic, over realistic folders). These add fast, direct
 * checks on what a small temporary folder produces: frontmatter types, the required list, order
 * detection, additionalProperties, naming, `--meta` splits, heading-case merges, and the
 * emitted YAML, which is mcVersion 2.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { parse } from 'yaml'
import type { InferredContract } from '../../src/declarative/infer.js'
import { inferConfig } from '../../src/declarative/infer.js'
import { compileContractObject } from '../../src/declarative/compile.js'
import { runCorpus } from '../../src/runner/index.js'

let root: string

/** Writes one `*.md` into the temp folder, creating parent folders. */
function file(rel: string, body: string): void {
  const abs = join(root, rel)
  mkdirSync(join(abs, '..'), { recursive: true })
  writeFileSync(abs, body, 'utf8')
}

/** The single contract's `def` (the v2 vocabulary), typed loosely for direct property reads. */
function def(c: InferredContract): {
  frontmatter?: {
    type?: string
    required?: string[]
    additionalProperties?: boolean
    properties?: Record<string, Record<string, unknown>>
  }
  body?: {
    order?: string
    additionalSections?: boolean
    sections?: Array<{
      section: string
      aliases?: string[]
      minContains?: number
      maxContains?: number
    }>
  }
} {
  return c.def as never
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mc-infer-'))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('inferConfig — single-contract mode shape', () => {
  it('emits one contract in single mode named after the root basename slug', () => {
    file('a.md', '---\ntitle: A\n---\n\n## Summary\n\nx\n')
    const r = inferConfig(root)
    expect(r.mode).toBe('single')
    expect(r.contracts).toHaveLength(1)
    expect(r.contracts[0]!.include).toEqual(['**/*.md'])
    // The temp dir basename slugs to lowercase-with-dashes.
    expect(r.contracts[0]!.name).toMatch(/^[a-z0-9-]+$/)
    expect(r.warnings).toEqual([])
  })

  it('does not read .git or node_modules folders', () => {
    file('top.md', '## Summary\n\nx\n')
    file('node_modules/pkg/readme.md', '## Vendored\n\nx\n')
    file('.git/notes.md', '## Git\n\nx\n')
    file('sub/node_modules/deep.md', '## Nested\n\nx\n')
    const sections = def(inferConfig(root).contracts[0]!).body?.sections
    expect(sections).toEqual([{ section: 'Summary' }])
  })

  it('recurses into subdirectories (single mode is the whole subtree)', () => {
    file('top.md', '## Summary\n\nx\n')
    file('nested/deep.md', '## Summary\n\ny\n')
    const r = inferConfig(root)
    // Summary appears in both files, so it is required.
    expect(def(r.contracts[0]!).body?.sections).toEqual([{ section: 'Summary' }])
  })
})

describe('inferConfig — sections: universal required, the rest counted optional', () => {
  it('splits universal vs partial sections and closes the unknown door', () => {
    file('one.md', '## Summary\n\nx\n\n## Context\n\nx\n')
    file('two.md', '## Summary\n\nx\n')
    const body = def(inferConfig(root).contracts[0]!).body!
    expect(body.additionalSections).toBe(false)
    expect(body.sections).toContainEqual({ section: 'Summary' })
    expect(body.sections).toContainEqual({ section: 'Context', minContains: 0, maxContains: 1 })
  })
})

describe('inferConfig — order detection', () => {
  it('strict when every file has the identical gap-free sequence', () => {
    file('one.md', '## A\n\nx\n\n## B\n\nx\n')
    file('two.md', '## A\n\nx\n\n## B\n\nx\n')
    const body = def(inferConfig(root).contracts[0]!).body!
    expect(body.order).toBe('strict')
    expect(body.sections!.map((s) => s.section)).toEqual(['A', 'B'])
  })

  it('recognized-relative when files agree on relative order of differing subsets', () => {
    file('one.md', '## A\n\nx\n\n## B\n\nx\n')
    file('two.md', '## A\n\nx\n\n## C\n\nx\n')
    file('three.md', '## B\n\nx\n\n## C\n\nx\n')
    const body = def(inferConfig(root).contracts[0]!).body!
    expect(body.order).toBe('recognized-relative')
    // An order that fits every file: A before B before C.
    expect(body.sections!.map((s) => s.section)).toEqual(['A', 'B', 'C'])
  })

  it('none when two files disagree on order', () => {
    file('one.md', '## A\n\nx\n\n## B\n\nx\n')
    file('two.md', '## B\n\nx\n\n## A\n\nx\n')
    expect(def(inferConfig(root).contracts[0]!).body!.order).toBe('none')
  })
})

describe('inferConfig — frontmatter required list + additionalProperties', () => {
  it('required = present in every file; partial keys stay off the required list', () => {
    file('one.md', '---\ntitle: A\nstatus: open\n---\n\n## S\n\nx\n')
    file('two.md', '---\ntitle: B\n---\n\n## S\n\nx\n')
    const fm = def(inferConfig(root).contracts[0]!).frontmatter!
    expect(fm.type).toBe('object')
    expect(fm.additionalProperties).toBe(false)
    expect(fm.required).toEqual(['title'])
    expect(fm.properties!.title).toEqual({ type: 'string' })
    // `status` is in only one file, so it is optional. One example is below the default
    // min-const-examples (3), so it does not become a const. It is a plain string.
    expect(fm.properties!.status).toEqual({ type: 'string' })
  })

  it('--min-const-examples 1 restores pinning a single-example uniform field as const', () => {
    file('one.md', '---\ntitle: A\nstatus: open\n---\n\n## S\n\nx\n')
    file('two.md', '---\ntitle: B\n---\n\n## S\n\nx\n')
    const fm = def(inferConfig(root, { minConstExamples: 1 }).contracts[0]!).frontmatter!
    expect(fm.properties!.status).toEqual({ const: 'open' })
    expect(fm.required).toEqual(['title']) // status is optional because one file lacks it
  })

  it('picks the tightest type that admits every observed value (the value ladder)', () => {
    file('one.md', '---\nn: 1\nb: true\narr: [x, y]\ns: hello\n---\n\n## S\n\nx\n')
    file('two.md', '---\nn: 2\nb: false\narr: [z]\ns: 2026-01-01\n---\n\n## S\n\nx\n')
    const properties = def(inferConfig(root).contracts[0]!).frontmatter!.properties!
    // All-integer numbers → integer; booleans → boolean; arrays → array of loose element.
    expect(properties.n).toEqual({ type: 'integer' })
    expect(properties.b).toEqual({ type: 'boolean' })
    expect(properties.arr).toEqual({ type: 'array', items: { type: 'string' } })
    // `hello` matches no format and the set is too small to enum (2 distinct ≥ half of 2) → string.
    expect(properties.s).toEqual({ type: 'string' })
  })

  it('--relax opens the frontmatter object and the body floor', () => {
    file('one.md', '---\ntitle: A\n---\n\n## A\n\nx\n\n## B\n\nx\n')
    file('two.md', '---\ntitle: B\n---\n\n## A\n\nx\n\n## B\n\nx\n')
    const c = inferConfig(root, { relax: true }).contracts[0]!
    expect(def(c).frontmatter!.additionalProperties).toBeUndefined()
    expect(def(c).body!.order).toBe('none')
    expect(def(c).body!.additionalSections).toBe(true)
  })
})

describe('inferConfig — value-type ladder', () => {
  /** Six files exercising the ladder, so the rung-6 enum ratio (< half of 6) is satisfiable. */
  function ladderVault(): void {
    for (let i = 1; i <= 6; i++) {
      const severity = i % 2 === 0 ? 'high' : 'low'
      file(
        `f${i}.md`,
        `---\nkind: policy\nversion: ${i}\nactive: ${i % 2 === 0}\n` +
          `created: 2024-0${i}-0${i}\nseverity: ${severity}\ntitle: Doc ${i}\n---\n\n## Body\n\nx\n`,
      )
    }
  }

  it('walks const → integer → boolean → format → enum → string', () => {
    ladderVault()
    const properties = def(inferConfig(root).contracts[0]!).frontmatter!.properties!
    expect(properties.kind).toEqual({ const: 'policy' }) // rung 1 — uniform
    expect(properties.version).toEqual({ type: 'integer' }) // rung 2 — all integers
    expect(properties.active).toEqual({ type: 'boolean' }) // rung 3
    expect(properties.created).toEqual({ type: 'string', format: 'date' }) // rung 5 — ISO dates
    expect(properties.severity).toEqual({ enum: ['low', 'high'] }) // rung 6 — small closed set
    expect(properties.title).toEqual({ type: 'string' }) // rung 7 — all-distinct free-form
  })

  it('--relax drops rung 6: a categorical field stays a plain string', () => {
    ladderVault()
    const properties = def(inferConfig(root, { relax: true }).contracts[0]!).frontmatter!
      .properties!
    expect(properties.severity).toEqual({ type: 'string' })
    // The tighter, non-categorical rungs still fire under --relax.
    expect(properties.kind).toEqual({ const: 'policy' })
    expect(properties.created).toEqual({ type: 'string', format: 'date' })
  })

  it('non-integer numbers → number (not integer)', () => {
    file('a.md', '---\nratio: 1.5\n---\n\n## S\n\nx\n')
    file('b.md', '---\nratio: 2\n---\n\n## S\n\nx\n')
    const properties = def(inferConfig(root).contracts[0]!).frontmatter!.properties!
    expect(properties.ratio).toEqual({ type: 'number' })
  })
})

describe('inferConfig — const string-length cap', () => {
  /** N files each carrying the same `<key>: <value>` frontmatter line. */
  function repeat(n: number, key: string, value: string): void {
    for (let i = 0; i < n; i++) file(`f${i}.md`, `---\n${key}: ${value}\n---\n\n## S\n\nx\n`)
  }

  it('pins a uniform short string as const', () => {
    repeat(3, 'label', 'draft') // 5 chars, uniform across 3 docs (clears the floor) → const
    expect(def(inferConfig(root).contracts[0]!).frontmatter!.properties!.label).toEqual({
      const: 'draft',
    })
  })

  it('a uniform string longer than the cap falls through to a plain string', () => {
    repeat(3, 'note', `"${'x'.repeat(65)}"`) // 65 > default cap 64
    expect(def(inferConfig(root).contracts[0]!).frontmatter!.properties!.note).toEqual({
      type: 'string',
    })
  })

  it('the cap is inclusive: a string of exactly the cap length is still const', () => {
    const atCap = 'a'.repeat(64)
    repeat(3, 'k', `"${atCap}"`)
    expect(def(inferConfig(root).contracts[0]!).frontmatter!.properties!.k).toEqual({
      const: atCap,
    })
  })

  it('--max-const-len 0 disables string const; numeric const is untouched', () => {
    for (let i = 0; i < 3; i++) file(`f${i}.md`, '---\ns: hi\nn: 5\n---\n\n## S\n\nx\n')
    const properties = def(inferConfig(root, { maxConstStringLength: 0 }).contracts[0]!)
      .frontmatter!.properties!
    expect(properties.s).toEqual({ type: 'string' }) // every non-empty string is over a 0 cap
    expect(properties.n).toEqual({ const: 5 }) // the cap is string-only
  })

  it('excludes a field from enum when any observed value is over the cap', () => {
    // 6 docs and 2 distinct values would give an enum (2*2 < 6), but one value is too long, so rung 6 is skipped.
    for (let i = 0; i < 6; i++) {
      const v = i % 2 === 0 ? 'short' : `"${'y'.repeat(70)}"`
      file(`g${i}.md`, `---\ntag: ${v}\n---\n\n## S\n\nx\n`)
    }
    expect(def(inferConfig(root).contracts[0]!).frontmatter!.properties!.tag).toEqual({
      type: 'string',
    })
  })
})

describe('inferConfig — min-const-examples floor', () => {
  function repeat(n: number, key: string, value: string): void {
    for (let i = 0; i < n; i++) file(`f${i}.md`, `---\n${key}: ${value}\n---\n\n## S\n\nx\n`)
  }

  it('does not pin a uniform field seen in fewer than 3 docs (default floor)', () => {
    repeat(2, 'kind', 'policy') // uniform, but only 2 examples < 3
    expect(def(inferConfig(root).contracts[0]!).frontmatter!.properties!.kind).toEqual({
      type: 'string',
    })
  })

  it('pins a uniform field once seen in exactly 3 docs (the boundary)', () => {
    repeat(3, 'kind', 'policy')
    expect(def(inferConfig(root).contracts[0]!).frontmatter!.properties!.kind).toEqual({
      const: 'policy',
    })
  })

  it('a uniform date below the floor falls to format, not const', () => {
    repeat(2, 'created', '2026-06-21')
    expect(def(inferConfig(root).contracts[0]!).frontmatter!.properties!.created).toEqual({
      type: 'string',
      format: 'date',
    })
  })

  it('--min-const-examples 1 pins on a single example', () => {
    repeat(1, 'kind', 'policy')
    expect(
      def(inferConfig(root, { minConstExamples: 1 }).contracts[0]!).frontmatter!.properties!.kind,
    ).toEqual({ const: 'policy' })
  })
})

describe('inferConfig — nullable fields (accept-by-construction)', () => {
  it('an all-null field infers a nullable string placeholder (not a bare string that rejects null)', () => {
    file('a.md', '---\nparent: null\n---\n\n## S\n\nx\n')
    file('b.md', '---\nparent: null\n---\n\n## S\n\nx\n')
    expect(def(inferConfig(root).contracts[0]!).frontmatter!.properties!.parent).toEqual({
      type: ['string', 'null'],
    })
  })

  it('a field mixing null and non-null infers the non-null type, paired with null', () => {
    file('a.md', '---\nn: 1\n---\n\n## S\n\nx\n')
    file('b.md', '---\nn: null\n---\n\n## S\n\nx\n')
    // 'n' is present in both files (one null) → required; the non-null value is an integer.
    expect(def(inferConfig(root).contracts[0]!).frontmatter!.properties!.n).toEqual({
      type: ['integer', 'null'],
    })
  })

  it('a nullable field never pins const/enum (no v2 spelling) — it loosens to the base type', () => {
    // "policy" in 3 docs would give a const, but the 4th doc's null needs a type union, and v2
    // cannot combine a const or enum with "null".
    for (const [i, v] of ['policy', 'policy', 'policy', 'null'].entries()) {
      file(`f${i}.md`, `---\nkind: ${v}\n---\n\n## S\n\nx\n`)
    }
    expect(def(inferConfig(root).contracts[0]!).frontmatter!.properties!.kind).toEqual({
      type: ['string', 'null'],
    })
  })
})

describe('inferConfig — object and mixed-type fields (accept-by-construction)', () => {
  it('an object-valued field infers a nested object schema that accepts its own files', () => {
    file('a.md', '---\nauthor: { name: Ann }\n---\n\n## S\n\nx\n')
    file('b.md', '---\nauthor: { name: Bob, email: bob@example.com }\n---\n\n## S\n\nx\n')
    const c = inferConfig(root).contracts[0]!
    expect(def(c).frontmatter!.properties!.author).toMatchObject({
      type: 'object',
      required: ['name'],
      additionalProperties: false,
    })
    const contract = compileContractObject(c.def)
    const ok = (src: string) =>
      contract.validate(src, { path: 'x.md' }).findings.filter((f) => f.level === 'error')
    expect(ok('---\nauthor: { name: Ann }\n---\n\n## S\n\nx\n')).toEqual([])
    expect(ok('---\nauthor: { name: Bob, email: bob@example.com }\n---\n\n## S\n\nx\n')).toEqual([])
  })

  it('a field mixing a number and a string is left unconstrained, not typed `string`', () => {
    file('a.md', '---\nversion: 1\ntitle: A\n---\n\n## S\n\nx\n')
    file('b.md', '---\nversion: beta\ntitle: B\n---\n\n## S\n\nx\n')
    const c = inferConfig(root).contracts[0]!
    const fm = def(c).frontmatter!
    expect(fm.properties!.version).toBeUndefined()
    expect(fm.required).toEqual(['title'])
    // The key must stay allowed, so the object is not closed.
    expect(fm.additionalProperties).toBeUndefined()
    const contract = compileContractObject(c.def)
    for (const v of ['1', 'beta']) {
      const res = contract.validate(`---\nversion: ${v}\ntitle: A\n---\n\n## S\n\nx\n`, {
        path: 'x.md',
      })
      expect(res.findings.filter((f) => f.level === 'error')).toEqual([])
    }
  })

  it('an array of objects infers object items', () => {
    file('a.md', '---\ntags: [{ id: 1 }]\n---\n\n## S\n\nx\n')
    file('b.md', '---\ntags: [{ id: 2 }]\n---\n\n## S\n\nx\n')
    const c = inferConfig(root).contracts[0]!
    expect(def(c).frontmatter!.properties!.tags).toMatchObject({
      type: 'array',
      items: { type: 'object' },
    })
    const res = compileContractObject(c.def).validate(
      '---\ntags: [{ id: 1 }]\n---\n\n## S\n\nx\n',
      {
        path: 'a.md',
      },
    )
    expect(res.findings.filter((f) => f.level === 'error')).toEqual([])
  })
})

describe('inferConfig — meta mode', () => {
  /** A name→include map over a meta result's contracts, for order-independent assertions. */
  function includes(cs: InferredContract[]): Record<string, string[]> {
    return Object.fromEntries(cs.map((c) => [c.name, c.include]))
  }

  it('depth 1 → one recursive contract per top-level subdir, full-path slug names', () => {
    file('api/orders.md', '## Request\n\nx\n')
    file('guides/intro.md', '## Overview\n\nx\n')
    const r = inferConfig(root, { meta: true })
    expect(r.mode).toBe('meta')
    expect(r.contracts.map((c) => c.name).sort()).toEqual(['api', 'guides'])
    expect(includes(r.contracts)).toEqual({
      api: ['api/**/*.md'],
      guides: ['guides/**/*.md'],
    })
    expect(r.warnings).toEqual([])
  })

  it('depth 2 → full relative-path slug names (api/v1 → api-v1), no nested contracts', () => {
    file('api/v1/users.md', '## Request\n\nx\n')
    file('api/v2/users.md', '## Request\n\nx\n')
    file('web/v1/home.md', '## Overview\n\nx\n')
    const r = inferConfig(root, { meta: true, depth: 2 })
    expect(r.contracts.map((c) => c.name).sort()).toEqual(['api-v1', 'api-v2', 'web-v1'])
    expect(includes(r.contracts)['api-v1']).toEqual(['api/v1/**/*.md'])
    expect(includes(r.contracts)['web-v1']).toEqual(['web/v1/**/*.md'])
  })

  it('files directly in the root get a direct-only `*.md` root contract', () => {
    file('about.md', '## Overview\n\nx\n')
    file('guides/setup.md', '## Steps\n\nx\n')
    const r = inferConfig(root, { meta: true })
    const rootContract = r.contracts.find((c) => c.include.includes('*.md'))
    expect(rootContract).toBeDefined()
    expect(rootContract!.include).toEqual(['*.md']) // direct children only, never **/*.md
    expect(includes(r.contracts)['guides']).toEqual(['guides/**/*.md'])
  })

  it('warns (does not nest) for a file stranded above a depth ≥ 2 cut', () => {
    file('api/overview.md', '## Overview\n\nx\n') // depth 1, above the depth-2 split
    file('api/v1/users.md', '## Request\n\nx\n')
    const r = inferConfig(root, { meta: true, depth: 2 })
    expect(r.warnings.length).toBeGreaterThan(0)
    expect(r.warnings.join('\n')).toContain('api/overview.md')
    // No contract is an ancestor of another (no `api/**` wrapping `api/v1/**`).
    expect(r.contracts.map((c) => c.name)).toEqual(['api-v1'])
  })

  it('emits a meta-config registry plus one contract file per group', () => {
    file('api/orders.md', '## Request\n\nx\n')
    file('guides/intro.md', '## Overview\n\nx\n')
    const r = inferConfig(root, { meta: true })
    const paths = r.files.map((f) => f.path).sort()
    expect(paths).toEqual([
      'contracts/api.contract.yaml',
      'contracts/guides.contract.yaml',
      'markdown-contract.yaml',
    ])
    const cfg = parse(r.files.find((f) => f.path === 'markdown-contract.yaml')!.content) as {
      kind: string
      contracts: Record<string, string>
      rules: Array<{ include: string[]; contract: string }>
    }
    expect(cfg.kind).toBe('config')
    expect(cfg.contracts.api).toBe('./contracts/api.contract.yaml')
    expect(cfg.rules.map((rule) => rule.contract).sort()).toEqual(['api', 'guides'])
  })

  it('folders whose paths slug to one name get distinct contract names and files', () => {
    file('my_docs/x.md', '## Alpha\n\nx\n')
    file('my-docs/y.md', '## Beta\n\nx\n')
    const r = inferConfig(root, { meta: true })
    const names = r.contracts.map((c) => c.name)
    expect(new Set(names).size).toBe(2)
    expect(names.sort()).toEqual(['my-docs', 'my-docs-2'])
    const paths = r.files.map((f) => f.path)
    expect(new Set(paths).size).toBe(paths.length)
    const cfg = parse(r.files.find((f) => f.path === 'markdown-contract.yaml')!.content) as {
      contracts: Record<string, string>
    }
    expect(Object.keys(cfg.contracts).sort()).toEqual(['my-docs', 'my-docs-2'])
    expect(r.warnings.join('\n')).toMatch(/renamed/)
  })

  it('--inline emits one self-contained config with inline contract defs', () => {
    file('api/orders.md', '## Request\n\nx\n')
    file('guides/intro.md', '## Overview\n\nx\n')
    const r = inferConfig(root, { meta: true, inline: true })
    expect(r.files.map((f) => f.path)).toEqual(['markdown-contract.yaml'])
    const cfg = parse(r.files[0]!.content) as {
      rules: Array<{ include: string[]; contract: Record<string, unknown> }>
    }
    expect(cfg.rules.every((rule) => typeof rule.contract === 'object')).toBe(true)
  })
})

describe('inferConfig — heading key-collision handling', () => {
  // Two spellings that differ only by case both generate the camelCase key `scheduleForToday`.
  // In separate docs they are the same section, so they merge into one slot with an alias and
  // a warning.
  it('merges case-variant headings across docs into one aliased section, with a warning', () => {
    file('mon.md', '## Schedule For today\n\nx\n')
    file('tue.md', '## Schedule For Today\n\nx\n')
    const r = inferConfig(root)
    expect(def(r.contracts[0]!).body!.sections).toEqual([
      { section: 'Schedule For today', aliases: ['Schedule For Today'] },
    ])
    expect(r.warnings).toHaveLength(1)
    expect(r.warnings[0]).toContain('scheduleForToday')
    expect(r.warnings[0]).toMatch(/merged variant headings/)
  })

  // The merged contract must accept both spellings with no error finding.
  it('the merged contract accepts both spellings (no error findings)', () => {
    file('mon.md', '## Schedule For today\n\nx\n')
    file('tue.md', '## Schedule For Today\n\nx\n')
    const contract = compileContractObject(inferConfig(root).contracts[0]!.def)
    const a = contract.validate('## Schedule For today\n\nx\n', { path: 'a.md' })
    const b = contract.validate('## Schedule For Today\n\nx\n', { path: 'b.md' })
    expect(a.findings.filter((f) => f.level === 'error')).toEqual([])
    expect(b.findings.filter((f) => f.level === 'error')).toEqual([])
  })

  // Both spellings in one doc cannot merge: the merged slot would match twice
  // (structure/duplicate-section). Inference stops with an error naming the file.
  it('aborts with a descriptive error when key-colliding headings are peers in one doc', () => {
    file('both.md', '## Schedule For today\n\nx\n\n## Schedule For Today\n\nx\n')
    expect(() => inferConfig(root)).toThrow(/both\.md/)
    expect(() => inferConfig(root)).toThrow(/scheduleForToday/)
    expect(() => inferConfig(root)).toThrow(/Schedule For today.*Schedule For Today/)
  })

  // A heading with no alphanumeric content generates no key, so it can never collide.
  it('does not treat keyless headings (no alphanumerics) as a collision', () => {
    file('a.md', '## ---\n\nx\n')
    file('b.md', '## ***\n\nx\n')
    const r = inferConfig(root)
    expect(r.warnings).toEqual([])
    expect(r.contracts[0]!.def).toBeDefined()
  })
})

describe('inferConfig — repeatable-slot inference', () => {
  it('infers minContains: 1 (repeatable, no upper bound) for a heading repeated as peers within one doc', () => {
    file('a.md', '## Entry\n\nx\n\n## Entry\n\ny\n')
    const r = inferConfig(root)
    expect(def(r.contracts[0]!).body!.sections).toEqual([{ section: 'Entry', minContains: 1 }])
    // A single spelling gives no alias and no warning.
    expect(r.warnings).toEqual([])
  })

  it('the inferred contract accepts its own repeated-peer corpus (accept-by-construction)', () => {
    const src = '## Entry\n\nx\n\n## Entry\n\ny\n'
    file('a.md', src)
    const contract = compileContractObject(inferConfig(root).contracts[0]!.def)
    const res = contract.validate(src, { path: 'a.md' })
    expect(res.findings.filter((f) => f.level === 'error')).toEqual([])
  })

  it('marks repeatable across docs where the heading repeats in only one of them', () => {
    file('a.md', '## Release\n\nx\n\n## Release\n\ny\n')
    file('b.md', '## Release\n\nz\n')
    const sections = def(inferConfig(root).contracts[0]!).body!.sections!
    expect(sections).toEqual([{ section: 'Release', minContains: 1 }])
  })

  it('a non-repeated heading stays a plain (non-repeatable) slot', () => {
    file('a.md', '## Summary\n\nx\n')
    file('b.md', '## Summary\n\ny\n')
    expect(def(inferConfig(root).contracts[0]!).body!.sections).toEqual([{ section: 'Summary' }])
  })

  it('optional + repeatable → minContains: 0 with no upper bound', () => {
    // `Note` repeats in one doc and is absent from the other, so it is optional and repeatable.
    file('a.md', '## Note\n\nx\n\n## Note\n\ny\n\n## S\n\nx\n')
    file('b.md', '## S\n\nx\n')
    const sections = def(inferConfig(root).contracts[0]!).body!.sections!
    expect(sections).toContainEqual({ section: 'Note', minContains: 0 })
    expect(sections).toContainEqual({ section: 'S' })
  })
})

describe('inferConfig — emission + determinism', () => {
  it('serializes a loadable contract document and is deterministic', () => {
    file('one.md', '---\ntitle: A\n---\n\n## Summary\n\nx\n')
    file('two.md', '---\ntitle: B\n---\n\n## Summary\n\nx\n')
    const a = inferConfig(root)
    const b = inferConfig(root)
    expect(b.contracts).toEqual(a.contracts)
    expect(b.files).toEqual(a.files)

    const yaml = parse(a.files[0]!.content) as Record<string, unknown>
    expect(yaml.mcVersion).toBe(2)
    expect(yaml.kind).toBe('contract')
    // The emitted def compiles with the same loader the self-check uses.
    expect(() => compileContractObject(a.contracts[0]!.def)).not.toThrow()
  })
})

describe('inferConfig — a file with broken frontmatter YAML', () => {
  it('names a file whose frontmatter alias is undefined', () => {
    file('ok.md', '---\ntitle: A\n---\n\n## Summary\n\nx\n')
    file('bad.md', '---\ntitle: *missing\n---\n\n## Summary\n\nx\n')
    expect(() => inferConfig(root)).toThrow(/bad\.md: frontmatter is not valid YAML/)
  })

  it('names a file whose frontmatter has a duplicate key', () => {
    file('dup.md', '---\ntitle: a\ntitle: b\n---\n\n## Summary\n\nx\n')
    expect(() => inferConfig(root)).toThrow(/dup\.md: frontmatter is not valid YAML/)
  })
})

describe('inferConfig — files that need a looser contract than their parts suggest', () => {
  /** The error findings the inferred contract gives over the files it was inferred from. */
  function selfErrors(): string[] {
    const result = inferConfig(root)
    const contract = compileContractObject(result.contracts[0]!.def)
    return runCorpus({ rules: [{ include: ['**/*.md'], contract }] }, { cwd: root }).findings.map(
      (f) => `${f.path} ${f.id}`,
    )
  }
  const order = () => def(inferConfig(root).contracts[0]!).body?.order
  const fields = () => def(inferConfig(root).contracts[0]!).frontmatter?.properties

  it('three files that agree on each pair but not on one order get order: none', () => {
    file('1.md', '## A\n\n## B\n')
    file('2.md', '## B\n\n## C\n')
    file('3.md', '## C\n\n## A\n')
    expect(order()).toBe('none')
    expect(selfErrors()).toEqual([])
  })

  it('two spellings of one heading in different places count as one heading for the order', () => {
    file('1.md', '## Risks\n\n## Plan\n')
    file('2.md', '## Plan\n\n## risks\n')
    expect(order()).toBe('none')
    expect(selfErrors()).toEqual([])
  })

  it('two spellings of one heading in the same place keep the strict order', () => {
    file('1.md', '## Risks\n\n## Plan\n')
    file('2.md', '## risks\n\n## Plan\n')
    expect(order()).toBe('strict')
    expect(selfErrors()).toEqual([])
  })

  it('a heading that comes back after another one is not strict; a run of repeats is', () => {
    file('1.md', '## Log\n\n## Notes\n\n## Log\n')
    expect(order()).toBe('none')
    expect(selfErrors()).toEqual([])
    file('1.md', '## Log\n\n## Log\n\n## Notes\n')
    expect(order()).toBe('strict')
    expect(selfErrors()).toEqual([])
  })

  it('an integer too large for `type: integer` is a number, and .nan or .inf is unconstrained', () => {
    file('1.md', '---\nid: 12345678901234567890\nn: .nan\ni: 1\n---\n')
    file('2.md', '---\nid: 7\nn: 1\ni: .inf\n---\n')
    expect(fields()).toEqual({ id: { type: 'number' } })
    expect(selfErrors()).toEqual([])
  })

  it('a `!!binary` value is unconstrained', () => {
    file('1.md', '---\nid: x\nraw: !!binary aGk=\n---\n')
    expect(Object.keys(fields()!)).toEqual(['id'])
    expect(selfErrors()).toEqual([])
  })

  it('frontmatter that is not a mapping in one file leaves the schema out, with a warning', () => {
    file('1.md', '---\n\nA page that starts with a rule.\n\n---\n\n## A\n')
    file('2.md', '---\nk: v\n---\n\n## A\n')
    const result = inferConfig(root)
    expect(def(result.contracts[0]!).frontmatter).toBeUndefined()
    expect(result.warnings).toEqual([
      'no frontmatter schema: the frontmatter is not a mapping in 1.md',
    ])
    expect(selfErrors()).toEqual([])
  })

  it('a folder name with glob characters is escaped in its include glob', () => {
    file('notes (old)/a.md', '## A\n')
    expect(inferConfig(root, { meta: true }).contracts[0]!.include).toEqual([
      'notes \\(old\\)/**/*.md',
    ])
  })
})
