import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkApp, runApp } from '@osdlc/cli-tool/testing'
import { describe, expect, it } from 'vitest'
import { app } from '../src/app.ts'
import { build, outOfDate } from '../src/build.ts'
import { validate as validateAcme } from './fixtures/acme/generated/index.ts'
import { PATHS, tree } from './helpers.ts'

describe('build', () => {
  it.each(['base', 'acme', 'intent'] as const)(
    'finds the committed generated/ of %s up to date',
    (id) => {
      const r = build(PATHS[id], { check: true, paths: PATHS })
      expect(r.errors).toEqual([])
      expect(r.files.filter((f) => f.status !== 'unchanged')).toEqual([])
    },
  )

  it('reports drift, missing and stale files on check, and fixes them on build', () => {
    const dir = join(tree({}), 'base')
    cpSync(PATHS.base, dir, { recursive: true })
    writeFileSync(join(dir, 'generated/types.ts'), '// edited\n')
    rmSync(join(dir, 'generated/schema/note.schema.json'))
    writeFileSync(join(dir, 'generated/schema/gone.schema.json'), '{}\n')
    const check = build(dir, { check: true })
    expect(outOfDate(check)).toBe(true)
    expect(check.files.filter((f) => f.status !== 'unchanged')).toEqual([
      { path: 'generated/types.ts', status: 'drift' },
      { path: 'generated/schema/note.schema.json', status: 'missing' },
      { path: 'generated/schema/gone.schema.json', status: 'stale' },
    ])
    expect(readFileSync(join(dir, 'generated/types.ts'), 'utf8')).toBe('// edited\n')
    build(dir)
    expect(outOfDate(build(dir, { check: true }))).toBe(false)
  })

  it('removes only schema files from generated/schema, and leaves other files', () => {
    const dir = join(tree({}), 'base')
    cpSync(PATHS.base, dir, { recursive: true })
    writeFileSync(join(dir, 'generated/schema/gone.schema.json'), '{}\n')
    writeFileSync(join(dir, 'generated/schema/notes.txt'), 'mine\n')
    const r = build(dir)
    expect(r.files.filter((f) => f.status === 'removed')).toEqual([
      { path: 'generated/schema/gone.schema.json', status: 'removed' },
    ])
    expect(readFileSync(join(dir, 'generated/schema/notes.txt'), 'utf8')).toBe('mine\n')
  })

  it('writes nothing when the pack has errors', () => {
    const dir = tree({
      'pack.yaml': 'pack: a\nversion: 0.1.0\nkinds:\n  k: { props: { p: { type: Nope } } }\n',
    })
    const r = build(dir)
    expect(r.errors).toEqual([
      expect.objectContaining({ path: 'kinds.k.props.p.type', message: "unknown type 'Nope'" }),
    ])
    expect(r.files).toEqual([])
  })

  it('binds a pack: its generated index.ts validates with the packs it requires', () => {
    const r = validateAcme('team', {
      id: 'team-core',
      title: 'Core',
      created: '2026-01-01',
      'acme.owner': 'team-a',
    })
    expect(r).toMatchObject({ ok: true, value: { tags: [] } })
  })
})

describe('pack-schema CLI', () => {
  it('declares a sound command tree', () => {
    expect(checkApp(app)).toEqual([])
  })

  it('checks a pack and exits 1 on drift', async () => {
    const ok = await runApp(app, ['check', PATHS.acme, '--pack', `base=${PATHS.base}`])
    expect(ok.exit).toBe(0)
    expect(ok.out).toContain('up to date')
    const dir = join(tree({}), 'base')
    cpSync(PATHS.base, dir, { recursive: true })
    writeFileSync(join(dir, 'generated/pack.json'), '{}\n')
    const drift = await runApp(app, ['check', dir, '--json'])
    expect(drift.exit).toBe(1)
    expect(drift.json()).toMatchObject({
      files: expect.arrayContaining([{ path: 'generated/pack.json', status: 'drift' }]),
    })
    const built = await runApp(app, ['build', dir])
    expect(built.out).toBe('written generated/pack.json\n')
  })

  it('prints load errors with file and path, and exits 1', async () => {
    const dir = tree({ 'pack.yaml': 'pack: a\n' })
    const r = await runApp(app, ['build', dir])
    expect(r.exit).toBe(1)
    expect(r.out).toBe(
      `${join(dir, 'pack.yaml')}: version: Invalid input: expected string, received undefined\n`,
    )
  })
})
