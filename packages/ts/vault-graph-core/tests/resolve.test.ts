import { test } from 'vitest'
import assert from 'node:assert/strict'
import { buildIndex, normalizeTarget, resolveTarget } from '../src/resolve.ts'

const paths = [
  'Garden/Trees/birch.md',
  'Garden/Perennial/snowdrop.md',
  'Journal/2026-01-01.md',
  '_attachments/photo one.jpeg',
  'Inbox/snowdrop.md', // stem collision with Garden/Perennial/snowdrop.md
]

test('resolve: bare stem, subpath, and full path all hit', () => {
  const index = buildIndex(paths)
  assert.equal(resolveTarget(index, 'birch'), 'Garden/Trees/birch.md')
  assert.equal(resolveTarget(index, 'Trees/birch'), 'Garden/Trees/birch.md')
  assert.equal(resolveTarget(index, 'Garden/Trees/birch'), 'Garden/Trees/birch.md')
  assert.equal(resolveTarget(index, 'garden/trees/BIRCH'), 'Garden/Trees/birch.md')
  assert.equal(resolveTarget(index, 'birch.md'), 'Garden/Trees/birch.md')
})

test('resolve: attachments resolve with their extension', () => {
  const index = buildIndex(paths)
  assert.equal(resolveTarget(index, 'photo one.jpeg'), '_attachments/photo one.jpeg')
  assert.equal(resolveTarget(index, 'photo%20one.jpeg'), '_attachments/photo one.jpeg')
  assert.equal(resolveTarget(index, 'photo one'), null) // extension required
})

test('resolve: collisions go to the shorter path deterministically', () => {
  const index = buildIndex(paths)
  // both Inbox/snowdrop.md (17 chars) and Garden/Perennial/snowdrop.md (28)
  assert.equal(resolveTarget(index, 'snowdrop'), 'Inbox/snowdrop.md')
  // fully qualified always wins through
  assert.equal(resolveTarget(index, 'Garden/Perennial/snowdrop'), 'Garden/Perennial/snowdrop.md')
  assert.ok(index.collisions > 0)
})

test('resolve: unresolved returns null', () => {
  const index = buildIndex(paths)
  assert.equal(resolveTarget(index, 'no-such-note'), null)
  assert.equal(resolveTarget(index, 'nowhere/no-such-note'), null)
})

test('resolve: typed-alias prefixes fall back to the basename', () => {
  const index = buildIndex(paths)
  // `Trees/` is a real folder, so `trees/birch` is a suffix key and
  // hits before the basename fallback is reached.
  assert.equal(resolveTarget(index, 'trees/birch'), 'Garden/Trees/birch.md')
})

test('resolve: a leading-slash single-segment target resolves like a bare stem', () => {
  const index = buildIndex(paths)
  assert.equal(resolveTarget(index, '/birch'), 'Garden/Trees/birch.md')
})

test('resolve: normalizeTarget cleans slashes, dots, case, escapes', () => {
  assert.equal(normalizeTarget('./Foo\\Bar.MD'), 'foo/bar')
  assert.equal(normalizeTarget('A//B'), 'a/b')
  assert.equal(normalizeTarget('My%20Note'), 'my note')
})

test('resolve: a rooted path hits the file it names, not a shallower namesake', () => {
  const index = buildIndex(paths)
  assert.equal(resolveTarget(index, '/Garden/Perennial/snowdrop'), 'Garden/Perennial/snowdrop.md')
  assert.equal(normalizeTarget('/Garden/Perennial/snowdrop'), 'garden/perennial/snowdrop')
})

test('resolve: collisions tie-break on path length, not folder depth', () => {
  // `x/y/tie.md` is 10 chars over 3 segments; the other is 38 over 2. The Rust
  // LinkIndex this file ports measures characters, so the short deep one wins.
  const index = buildIndex(['x/y/tie.md', 'length-versus-depth-long-folder/tie.md'])
  assert.equal(resolveTarget(index, 'tie'), 'x/y/tie.md')
})

test('resolve: a note literally named `note.md.md` gets its own key', () => {
  // `normalizeTarget` is the one place `.md` comes off, on the query and on
  // the indexed suffix alike; stripping again at build time collapses the two
  // files onto one key and strands the doubled one.
  const index = buildIndex(['note.md', 'note.md.md'])
  assert.equal(index.collisions, 0)
  assert.equal(resolveTarget(index, 'note'), 'note.md')
  assert.equal(resolveTarget(index, 'note.md'), 'note.md')
  assert.equal(resolveTarget(index, 'note.md.md'), 'note.md.md')
})

test('resolve: one stray `%` does not stop the valid escapes decoding', () => {
  assert.equal(normalizeTarget('Reports/Q3%20report%20100%'), 'reports/q3 report 100%')
  const index = buildIndex(['Reports/Q3 report 100%.md'])
  assert.equal(resolveTarget(index, 'Reports/Q3%20report%20100%'), 'Reports/Q3 report 100%.md')
  assert.equal(resolveTarget(index, 'Q3%20report%20100%'), 'Reports/Q3 report 100%.md')
  // Bytes that are not UTF-8 leave the target as written.
  assert.equal(normalizeTarget('a%FFb%20'), 'a%ffb%20')
})

test('resolve: equal-length ties break like slug_collate::compare_paths', () => {
  // Case folds: `home` sorts before `Work`, as the Rust LinkIndex sorts them.
  assert.equal(
    resolveTarget(buildIndex(['Work/notes.md', 'home/notes.md']), 'notes'),
    'home/notes.md',
  )
  // Accents fold: `é` sorts with `e`, before `f`.
  assert.equal(resolveTarget(buildIndex(['f/x.md', 'é/x.md']), 'x'), 'é/x.md')
  // Segment by segment: `a/z` sorts before `a-b` though `/` > `-`.
  assert.equal(resolveTarget(buildIndex(['a-b/x.md', 'a/z/x.md']), 'x'), 'a/z/x.md')
})

test('resolve: from the linking note, as the Rust LinkIndex.resolve_from', () => {
  const index = buildIndex(['b/a.md', 'notes/a.md', 'notes/x.md'])
  // Ambiguous name: the candidate in the linking note's folder wins.
  assert.equal(resolveTarget(index, 'a', 'notes/x.md'), 'notes/a.md')
  assert.equal(resolveTarget(index, 'a', 'other.md'), 'b/a.md')
  assert.equal(resolveTarget(index, 'a'), 'b/a.md')
  // A `./` target is relative to the linking note.
  assert.equal(resolveTarget(index, './a', 'notes/x.md'), 'notes/a.md')
  // A `../` target climbs from the linking note's folder.
  const up = buildIndex(['Other/note.md', 'z/note.md', 'x/y.md'])
  assert.equal(resolveTarget(up, '../Other/note', 'x/y.md'), 'Other/note.md')
  // Climbing out of the vault falls back to the vault-wide lookup.
  assert.equal(resolveTarget(up, '../../Other/note', 'x/y.md'), 'z/note.md')
})

test('resolve: the folder preference matches whole folder names', () => {
  // `notes/` is not a prefix of `notes2/`, as markdown-link 0.5.2's
  // `prefer_in_folder_matches_whole_folder_names` pins.
  const index = buildIndex(['z/a.md', 'notes2/a.md', 'notes/x.md'])
  assert.equal(resolveTarget(index, 'a', 'notes/x.md'), 'z/a.md')
  const both = buildIndex(['notes2/a.md', 'notes/a.md', 'notes/x.md'])
  assert.equal(resolveTarget(both, 'a', 'Notes/x.md'), 'notes/a.md')
})
