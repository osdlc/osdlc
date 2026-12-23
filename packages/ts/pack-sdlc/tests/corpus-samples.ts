/**
 * One valid record of each kind of intent and sdlc, by corpus-schema type folder. `ref` writes a
 * ref as the profile reads it: `[[<id>]]` for a wikilink profile, the bare id for one by id.
 */
export function samples(ref: (id: string) => string): Record<string, Record<string, unknown>> {
  const base = { title: 'A sample', created: '2026-11-11' }
  return {
    principles: {
      ...base,
      type: 'principle',
      id: 'P-0001',
      tags: ['principle/technical'],
      related: [ref('S-0001')],
    },
    standards: {
      ...base,
      type: 'standard',
      id: 'S-0001',
      state: 'closed/superseded',
      superseded_by: ref('S-0002'),
      applies_to: { paths: ['src/**'] },
    },
    decisions: { ...base, type: 'decision', id: 'D-0001', state: 'open/accepted' },
    drivers: {
      ...base,
      type: 'driver',
      id: 'DR-0001',
      kind: 'pain-point',
      product: ref('PR-0001'),
    },
    products: { ...base, type: 'product', id: 'PR-0001', related: ['[[D-0001]]'] },
    capabilities: {
      ...base,
      type: 'capability',
      id: 'C-0001',
      parent_key: null,
      product: ref('PR-0001'),
    },
    terms: { ...base, type: 'term', id: 'TM-0001', aliases: ['sample'] },
    references: { ...base, type: 'reference', id: 'RF-0001', url: 'https://example.com/a' },
    tasks: {
      ...base,
      type: 'task',
      id: 'T-0001',
      state: 'closed/done',
      completion_note: 'Shipped.',
      parent_key: ref('T-0002'),
      depends_on: [ref('T-0002'), ref('D-0001'), ref('M-0001.1')],
    },
    milestones: {
      ...base,
      type: 'milestone',
      id: 'M-0001',
      state: 'closed/done',
      version: '1.0.0',
      completion_note: 'Shipped.',
      capabilities: [ref('C-0001')],
    },
    backlog: {
      ...base,
      type: 'backlog',
      id: 'B-0001',
      state: 'promoted/decision',
      result: ref('D-0001'),
    },
    roadmaps: { ...base, type: 'roadmap', id: 'RM-0001', plan_doc: ref('N-0001') },
    frictions: {
      ...base,
      type: 'friction',
      id: 'FR-0001',
      source: 'reported',
      subjects: [ref('T-0001'), ref('S-0001')],
    },
    notes: { ...base, type: 'note', id: 'N-0001', genre: 'plan', parent: ref('N-0002') },
  }
}

export const wikilink = (id: string): string => `[[${id}]]`
