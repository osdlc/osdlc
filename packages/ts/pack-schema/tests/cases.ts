/**
 * Values and whether each is valid, over the three fixture packs compiled together. The
 * validator test and the JSON Schema test both run every case, so the two agree.
 */
export interface Case {
  name: string
  kind: string
  value: unknown
  /** The rule the validator reports, or undefined for a valid value. */
  rule?: string
}

const pkg = { id: 'pkg:core', kind: 'package', dir: 'packages/core' }
const note = { id: 'N-0001', title: 'A note', created: '2026-11-07' }
const team = { id: 'team-core', title: 'Core', created: '2026-01-01' }
const principle = {
  type: 'principle',
  id: 'P-0001',
  state: 'open/published',
  title: 'Drop duplication',
  created: '2026-01-01',
  tags: ['principle/technical'],
}
const standard = {
  type: 'standard',
  id: 'S-0001',
  title: 'Use the seam',
  created: '2026-01-01',
  applies_to: { paths: ['src/**'] },
}

export const CASES: Case[] = [
  { name: 'a minimal package', kind: 'package', value: pkg },
  {
    name: 'a missing required prop',
    kind: 'package',
    value: { id: 'pkg:core', kind: 'package' },
    rule: 'required',
  },
  { name: 'a pattern', kind: 'package', value: { ...pkg, id: 'core' }, rule: 'pattern' },
  { name: 'a const', kind: 'package', value: { ...pkg, kind: 'library' }, rule: 'const' },
  { name: 'a boolean', kind: 'package', value: { ...pkg, private: 'yes' }, rule: 'type' },
  { name: 'a named enum', kind: 'package', value: { ...pkg, origin: 'guessed' }, rule: 'enum' },
  {
    name: 'a record',
    kind: 'package',
    value: { ...pkg, loc: { files: 2, lines: 30, comment_ratio: 0.5 } },
  },
  {
    name: 'a record that is not an object',
    kind: 'package',
    value: { ...pkg, loc: 3 },
    rule: 'type',
  },
  {
    name: 'a minimum',
    kind: 'package',
    value: { ...pkg, loc: { files: -1, lines: 3 } },
    rule: 'minimum',
  },
  {
    name: 'a maximum',
    kind: 'package',
    value: { ...pkg, loc: { files: 1, lines: 3, comment_ratio: 2 } },
    rule: 'maximum',
  },
  {
    name: 'an integer',
    kind: 'package',
    value: { ...pkg, loc: { files: 1.5, lines: 3 } },
    rule: 'type',
  },
  {
    name: 'a strict nested record',
    kind: 'package',
    value: { ...pkg, loc: { files: 1, lines: 3, words: 9 } },
    rule: 'strict',
  },
  { name: 'a map', kind: 'package', value: { ...pkg, scripts: { build: 'tsc', test: 'vitest' } } },
  {
    name: 'a map value',
    kind: 'package',
    value: { ...pkg, scripts: { build: '' } },
    rule: 'minLength',
  },
  {
    name: 'a map that is a list',
    kind: 'package',
    value: { ...pkg, scripts: ['tsc'] },
    rule: 'type',
  },
  { name: 'a date-time', kind: 'package', value: { ...pkg, released: '2026-11-07T10:00:00Z' } },
  {
    name: 'a bad date-time',
    kind: 'package',
    value: { ...pkg, released: '2026-11-07 25:00' },
    rule: 'format',
  },
  { name: 'a date', kind: 'package', value: { ...pkg, since: '2024-02-29' } },
  { name: 'a bad date', kind: 'package', value: { ...pkg, since: '2026-02-30' }, rule: 'format' },
  { name: 'a strict kind', kind: 'package', value: { ...pkg, colour: 'red' }, rule: 'strict' },
  { name: 'a uri', kind: 'package', value: { ...pkg, homepage: 'https://example.com/a?b#c' } },
  { name: 'a bad uri', kind: 'package', value: { ...pkg, homepage: 'not a uri' }, rule: 'format' },
  { name: 'a relative uri', kind: 'package', value: { ...pkg, homepage: '/a/b' }, rule: 'format' },
  { name: 'a nullable ref, null', kind: 'package', value: { ...pkg, parent: null } },
  { name: 'a nullable ref, set', kind: 'package', value: { ...pkg, parent: 'pkg:base' } },
  { name: 'a nullable ref, bad', kind: 'package', value: { ...pkg, parent: 'base' }, rule: 'ref' },
  {
    name: 'a bare ref added by augment',
    kind: 'package',
    value: { ...pkg, 'acme.team': 'team-core' },
  },
  {
    name: 'a bare ref to the wrong id',
    kind: 'package',
    value: { ...pkg, 'acme.team': '[[team-core]]' },
    rule: 'ref',
  },
  {
    name: "a strict kind and another pack's key",
    kind: 'package',
    value: { ...pkg, 'other.colour': 'red' },
  },
  {
    name: "a strict kind and a loaded pack's undeclared key",
    kind: 'package',
    value: { ...pkg, 'acme.colour': 'red' },
    rule: 'strict',
  },

  { name: 'a minimal note', kind: 'note', value: note },
  { name: 'a note that is not an object', kind: 'note', value: 'N-0001', rule: 'type' },
  { name: 'a minLength', kind: 'note', value: { ...note, title: '' }, rule: 'minLength' },
  {
    name: 'a maxLength',
    kind: 'note',
    value: { ...note, title: 'x'.repeat(121) },
    rule: 'maxLength',
  },
  {
    name: 'an alias pattern',
    kind: 'note',
    value: { ...note, created: '07/11/2026' },
    rule: 'pattern',
  },
  { name: 'unique items', kind: 'note', value: { ...note, tags: ['a', 'a'] }, rule: 'unique' },
  { name: 'a list item', kind: 'note', value: { ...note, tags: [''] }, rule: 'minLength' },
  { name: 'a list that is a string', kind: 'note', value: { ...note, tags: 'a' }, rule: 'type' },
  {
    name: 'wikilinks to two kinds',
    kind: 'note',
    value: { ...note, about: ['[[pkg:core]]', '[[N-0002-a-slug]]'] },
  },
  {
    name: 'a bare id under wikilink',
    kind: 'note',
    value: { ...note, about: ['pkg:core'] },
    rule: 'ref',
  },
  {
    name: 'a maxItems',
    kind: 'note',
    value: { ...note, about: Array(6).fill('[[N-0002]]') },
    rule: 'maxItems',
  },
  {
    name: 'requiredWhen, missing',
    kind: 'note',
    value: { ...note, state: 'closed' },
    rule: 'requiredWhen',
  },
  {
    name: 'requiredWhen, present',
    kind: 'note',
    value: { ...note, state: 'closed', closed_on: '2026-11-08' },
  },
  {
    name: 'allowedWhen, not allowed',
    kind: 'note',
    value: { ...note, reason: 'done' },
    rule: 'allowedWhen',
  },
  {
    name: 'allowedWhen, allowed',
    kind: 'note',
    value: { ...note, state: 'closed', closed_on: '2026-11-08', reason: 'done' },
  },
  {
    name: 'forbiddenWhen, present',
    kind: 'note',
    value: { ...note, state: 'open', replaced_by: '[[N-0002]]' },
    rule: 'forbiddenWhen',
  },
  {
    name: 'matchesWhen, matching',
    kind: 'note',
    value: { ...note, state: 'closed', closed_on: '2026-11-08', replaced_by: '[[N-0002]]' },
  },
  {
    name: 'matchesWhen, not matching',
    kind: 'note',
    value: { ...note, state: 'closed', closed_on: '2026-11-08', replaced_by: '[[pkg:core]]' },
    rule: 'matchesWhen',
  },
  { name: 'contains, at the max', kind: 'note', value: { ...note, tags: ['area/a', 'b'] } },
  {
    name: 'contains, over the max',
    kind: 'note',
    value: { ...note, tags: ['area/a', 'area/b'] },
    rule: 'contains',
  },
  {
    name: 'a prop another pack adds to a record',
    kind: 'note',
    value: { ...note, 'acme.owner': '[[team-core]]' },
  },
  {
    name: 'a prop another pack adds, unprefixed',
    kind: 'note',
    value: { ...note, owner: '[[team-core]]' },
    rule: 'strict',
  },
  {
    name: 'refs to any kind',
    kind: 'note',
    value: { ...note, mentions: ['[[team-core]]', '[[roadmap]]', '[[S-0001-a-slug]]'] },
  },
  {
    name: 'a ref to any kind that is not a wikilink',
    kind: 'note',
    value: { ...note, mentions: ['roadmap'] },
    rule: 'ref',
  },

  { name: 'a team', kind: 'team', value: team },
  { name: 'an override in place', kind: 'team', value: { ...team, title: 'C' }, rule: 'minLength' },
  { name: 'a non-strict kind', kind: 'team', value: { ...team, floor: 3 } },
  { name: 'a team pattern', kind: 'team', value: { ...team, slack: 'core' }, rule: 'pattern' },

  { name: 'a principle', kind: 'principle', value: principle },
  {
    name: 'a principle with defaults',
    kind: 'principle',
    value: { type: 'principle', id: 'P-0002', title: 'Defaults', created: '2026-01-01' },
  },
  {
    name: 'two category tags',
    kind: 'principle',
    value: { ...principle, tags: ['principle/product', 'principle/project'] },
    rule: 'contains',
  },
  {
    name: 'no category tag',
    kind: 'principle',
    value: { ...principle, tags: ['x'] },
    rule: 'contains',
  },
  {
    name: 'a principle related to a decision',
    kind: 'principle',
    value: { ...principle, related: ['[[D-0001]]'] },
    rule: 'ref',
  },
  {
    name: 'a principle related to a standard',
    kind: 'principle',
    value: { ...principle, related: ['[[S-0001-use-the-seam]]'] },
  },
  {
    name: 'a bad OKF datetime',
    kind: 'principle',
    value: { ...principle, created_at: '2026-11-07' },
    rule: 'format',
  },
  {
    name: 'a nested record in a list',
    kind: 'principle',
    value: { ...principle, verified: [{ by: 'human:shane', at: '2026-11-07T10:00:00+01:00' }] },
  },
  {
    name: 'a nested required prop',
    kind: 'principle',
    value: { ...principle, verified: [{ by: 'human:shane' }] },
    rule: 'required',
  },
  { name: 'a standard', kind: 'standard', value: standard },
  {
    name: 'empty paths',
    kind: 'standard',
    value: { ...standard, applies_to: { paths: [] } },
    rule: 'minItems',
  },
  {
    name: 'repeated paths',
    kind: 'standard',
    value: { ...standard, applies_to: { paths: ['a', 'a'] } },
    rule: 'unique',
  },
  {
    name: 'superseded without a successor',
    kind: 'standard',
    value: { ...standard, state: 'closed/superseded' },
    rule: 'requiredWhen',
  },
  {
    name: 'superseded with a successor',
    kind: 'standard',
    value: { ...standard, state: 'closed/superseded', superseded_by: '[[S-0002]]' },
  },
  {
    name: 'a floor without block',
    kind: 'standard',
    value: { ...standard, severity_floor: 'drift' },
    rule: 'allowedWhen',
  },
  {
    name: 'a floor with block',
    kind: 'standard',
    value: { ...standard, enforcement: 'block', severity_floor: 'drift' },
  },
]
