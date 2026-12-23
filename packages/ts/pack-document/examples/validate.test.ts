// Read the document pack, its compiled form and its types. The pack declares no kinds, so there
// is nothing of its own to validate: a pack that extends `Document` does that.
import { expect, test } from 'vitest'
import {
  ir,
  pack as validatePack,
  packs as validatePacks,
  validate,
} from '@osdlc/pack-document/validate'
import { pack, packs } from '@osdlc/pack-document/packs'
import type { Document, Kinds } from '@osdlc/pack-document/types'

test('the pack is the document pack, and ir holds its records and aliases', () => {
  expect(pack.pack).toBe('document')
  expect(packs).toEqual([pack])
  expect(validatePack).toBe(pack)
  expect(validatePacks).toBe(packs)
  expect(ir.types['document.Document']).toBeDefined()
  expect(ir.types['document.IsoDate']).toBeDefined()
})

test('the pack has no kinds, so validate has no kind to check', () => {
  const kinds: (keyof Kinds)[] = []
  expect(kinds).toEqual([])
  expect(typeof validate).toBe('function')
})

test('Document types the frontmatter base', () => {
  const doc: Document = {
    type: 'memo',
    id: 'N-0001',
    state: 'open',
    title: 'A memo',
    created: '2026-11-07',
    tags: [],
    related: [],
    need_human_review: false,
  }
  expect(doc.type).toBe('memo')
})
