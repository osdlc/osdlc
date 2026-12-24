// The committed generated/ is what pack.yaml builds, and a kind of another pack that extends
// Document gets its keys and the provenance records' checks.
import { join } from 'node:path'
import { build, createValidator, mustCompile, type Pack } from '@osdlc/pack-schema'
import { describe, expect, it } from 'vitest'
import { packs } from '../src/packs.ts'

const DIR = join(import.meta.dirname, '..', 'src')

describe('@osdlc/pack-document', () => {
  it('has an up-to-date generated/', () => {
    const r = build(DIR, { check: true })
    expect(r.errors).toEqual([])
    expect(r.files.filter((f) => f.status !== 'unchanged')).toEqual([])
  })

  it('is a base another pack’s kind extends', () => {
    const memos: Pack = {
      pack: 'memos',
      version: '0.1.0',
      requires: { document: '^0.1.0' },
      records: {},
      aliases: {},
      enums: {},
      relations: {},
      augment: {},
      kinds: {
        memo: {
          extends: ['document.Document'],
          props: { id: { type: 'string', pattern: '^N-[0-9]{4}$', required: true } },
        },
      },
    }
    const validate = createValidator(mustCompile([...packs, memos]))
    const doc = { type: 'memo', id: 'N-0001', state: 'open', title: 'A', created: '2026-11-07' }
    expect(validate('memo', doc).value).toMatchObject({ tags: [], need_human_review: false })
    expect(
      validate('memo', { ...doc, generated: { by: 'someone' } }).issues.map((i) => i.path),
    ).toEqual(['/generated/by'])
  })
})
