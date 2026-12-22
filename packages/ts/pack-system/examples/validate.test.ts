// Check a node against a kind of the system pack, and read the pack and its compiled form.
import { expect, test } from 'vitest'
import {
  ir,
  pack as validatePack,
  packs as validatePacks,
  validate,
} from '@osdlc/pack-system/validate'
import { pack, packs } from '@osdlc/pack-system/packs'
import type { Kinds, Package } from '@osdlc/pack-system/types'

test('validate accepts a package node', () => {
  const node: Package = { id: 'pkg:npm/vue', label: 'vue', manifestKind: 'package' }
  expect(validate('package', node)).toEqual({ ok: true, value: node, issues: [] })
})

test('validate fills the defaults of a kind', () => {
  const result = validate('tool', { id: 'tool:moon', label: 'moon' })
  expect(result.value).toEqual({ id: 'tool:moon', label: 'moon', roles: [] })
})

test('validate reports each problem with its path and rule', () => {
  const node = { id: 'pkg:npm/vue', label: 'vue', manifestKind: 'nope' }
  const result = validate('package', node)
  expect(result.ok).toBe(false)
  expect(result.issues).toEqual([
    { path: '/manifestKind', message: expect.any(String), rule: 'enum' },
  ])
})

test('the pack is the system pack, and ir holds its kinds', () => {
  expect(pack.pack).toBe('system')
  expect(packs).toEqual([pack])
  expect(validatePack).toBe(pack)
  expect(validatePacks).toBe(packs)
  const kinds: (keyof Kinds)[] = ['repo', 'package', 'module']
  for (const kind of kinds) expect(ir.kinds[`system.${kind}`]).toBeDefined()
})
