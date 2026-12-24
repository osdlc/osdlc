// Check a document's frontmatter against a kind of the sdlc pack, and read the pack and its
// compiled form.
import { expect, test } from 'vitest'
import {
  ir,
  pack as validatePack,
  packs as validatePacks,
  validate,
} from '@osdlc/pack-sdlc/validate'
import { pack, packs } from '@osdlc/pack-sdlc/packs'
import type { Kinds, WorkItem } from '@osdlc/pack-sdlc/types'

test('validate accepts a work item and fills its defaults', () => {
  const result = validate('work_item', {
    type: 'task',
    id: 'T-0001',
    title: 'Ship it',
    created: '2026-05-01',
  })
  expect(result.ok).toBe(true)
  if (result.ok) {
    const item: WorkItem = result.value
    expect(item.tags).toEqual([])
  }
})

test('validate reports each problem with its path and rule', () => {
  const result = validate('work_item', { type: 'task', id: 'wrong', title: 'x' })
  expect(result.ok).toBe(false)
  expect(result.issues[0]).toHaveProperty('path')
})

test('the pack is the sdlc pack, built on document and intent, and ir holds its kinds', () => {
  expect(pack.pack).toBe('sdlc')
  expect([...new Set(packs.map((p) => p.pack))]).toEqual(['document', 'intent', 'sdlc'])
  expect(validatePack).toBe(pack)
  expect(validatePacks).toBe(packs)
  const kinds: (keyof Kinds)[] = ['work_item', 'milestone', 'backlog']
  for (const kind of kinds) expect(ir.kinds[`sdlc.${kind}`]).toBeDefined()
})
