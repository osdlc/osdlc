// Check a document's frontmatter against a kind of the intent pack, and read the pack and its
// compiled form.
import { expect, test } from 'vitest'
import {
  ir,
  pack as validatePack,
  packs as validatePacks,
  validate,
} from '@osdlc/pack-intent/validate'
import { pack, packs } from '@osdlc/pack-intent/packs'
import type { Kinds, Principle } from '@osdlc/pack-intent/types'

test('validate accepts a principle and fills its defaults', () => {
  const result = validate('principle', {
    type: 'principle',
    id: 'P-0001',
    title: 'Prefer small steps',
    created: '2026-05-01',
  })
  expect(result.ok).toBe(true)
  if (result.ok) {
    const principle: Principle = result.value
    expect(principle.state).toBe('open/draft')
  }
})

test('validate reports each problem with its path and rule', () => {
  const result = validate('principle', { type: 'principle', id: 'wrong', title: 'x' })
  expect(result.ok).toBe(false)
  expect(result.issues[0]).toHaveProperty('path')
})

test('the pack is the intent pack, built on the document pack, and ir holds its kinds', () => {
  expect(pack.pack).toBe('intent')
  expect(packs.map((p) => p.pack)).toEqual(['document', 'intent'])
  expect(validatePack).toBe(pack)
  expect(validatePacks).toBe(packs)
  const kinds: (keyof Kinds)[] = ['principle', 'standard', 'decision']
  for (const kind of kinds) expect(ir.kinds[`intent.${kind}`]).toBeDefined()
})
