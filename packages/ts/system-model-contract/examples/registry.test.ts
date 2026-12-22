// Read the registry: the kinds and relations of the system pack, with their standards.
import { expect, test } from 'vitest'
import {
  ASPECT_CATEGORIES,
  CONCERNS,
  EVIDENCE,
  IDS,
  KINDS,
  LAYERS,
  RELATIONS,
  STANDARDS,
  materializationOf,
} from '@osdlc/system-model-contract/registry'
import type {
  Alignment,
  AspectCategory,
  Concern,
  EvidenceKindDef,
  Fit,
  IdScheme,
  Kind,
  KindProp,
  Layer,
  Materialization,
  Relation,
  Standard,
} from '@osdlc/system-model-contract/registry'

test('every layer belongs to a concern, and every kind to a layer', () => {
  const concerns: Concern[] = CONCERNS
  const layers: Layer[] = LAYERS
  const kinds: Kind[] = KINDS
  expect(layers.every((l) => concerns.some((c) => c.id === l.concern))).toBe(true)
  expect(kinds.every((k) => layers.some((l) => l.id === k.layer))).toBe(true)
})

test('a kind lists its declared props and how it aligns to a standard', () => {
  const repo = KINDS.find((k) => k.id === 'repo')!
  const props: KindProp[] = repo.props ?? []
  expect(props.length).toBeGreaterThan(0)
  const alignments: Alignment[] = KINDS.flatMap((k) => k.aligns)
  const fits = new Set<Fit>(alignments.map((a) => a.fit))
  expect([...fits].every((f) => ['equal', 'refines', 'partial'].includes(f))).toBe(true)
  const standards: Standard[] = STANDARDS
  expect(alignments.every((a) => standards.some((s) => s.id === a.std))).toBe(true)
})

test('a kind says how its instances exist', () => {
  const how: Materialization = materializationOf(KINDS.find((k) => k.id === 'task')!)
  expect(how).toBe('on_demand')
})

test('relations, aspect categories, evidence kinds and id schemes are lists', () => {
  const relations: Relation[] = RELATIONS
  const categories: AspectCategory[] = ASPECT_CATEGORIES
  const evidence: EvidenceKindDef[] = EVIDENCE
  const ids: IdScheme[] = IDS
  expect(relations.some((r) => r.id === 'depends_on')).toBe(true)
  expect(categories.length).toBeGreaterThan(0)
  expect(evidence.length).toBeGreaterThan(0)
  expect(ids.length).toBeGreaterThan(0)
})
