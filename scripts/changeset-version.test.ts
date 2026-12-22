// Tests for changeset-version.ts. The CHANGELOG texts are built the way
// `changeset version` writes them, without running it.
//
//   node --test scripts/changeset-version.test.ts
import { strict as assert } from 'node:assert'
import { test } from 'node:test'

import {
  addedEntry,
  insertEntry,
  keepAChangelogEntry,
  rewriteChangelog,
} from './changeset-version.ts'

/** What `changeset version` inserts for one release, as @changesets/apply-release-plan does. */
function changesetsInsert(file: string | null, name: string, entry: string): string {
  const template = `\n\n${entry.trim()}\n`
  if (file === null) return `# ${name}${template}`
  const at = file.search(/^#{1,6}\s+\d+\.\d+/m)
  if (at >= 0) return file.slice(0, at) + template.trimStart() + '\n' + file.slice(at)
  const nl = file.indexOf('\n')
  return nl === -1 ? file + template : file.slice(0, nl) + template + file.slice(nl + 1)
}

const entry = `## 1.3.0

### Minor Changes

- abc1234: Added: \`--json\` prints the plan as JSON.
- bcd2345: **Breaking:** Removed: the \`--old\` flag.
  Use \`--new\`.

  It reads the same file.

### Patch Changes

- cde3456: Fixed: a crash on an empty folder.
- def4567: The README says how to install it.
- Updated dependencies [abc1234]
- Updated dependencies [cde3456]
  - @x/a@2.0.0
  - @x/b@1.1.0
`

test('keepAChangelogEntry dates the heading and groups by prefix', () => {
  assert.equal(
    keepAChangelogEntry(entry.trim(), '1.3.0', '2026-12-21'),
    `## [1.3.0] - 2026-12-21

### Added

- abc1234: \`--json\` prints the plan as JSON.

### Changed

- def4567: The README says how to install it.
- Updated dependencies:
  - @x/a@2.0.0
  - @x/b@1.1.0

### Removed

- bcd2345: **Breaking:** the \`--old\` flag.
  Use \`--new\`.

  It reads the same file.

### Fixed

- cde3456: a crash on an empty folder.`,
  )
})

test('keepAChangelogEntry keeps a group word placed after Breaking', () => {
  const out = keepAChangelogEntry(
    '## 2.0.0\n\n### Major Changes\n\n- Removed: **Breaking:** `x`.',
    '2.0.0',
    '2026-01-02',
  )
  assert.equal(out, '## [2.0.0] - 2026-01-02\n\n### Removed\n\n- **Breaking:** `x`.')
})

test('keepAChangelogEntry: a dependency-only entry is one Changed item', () => {
  const out = keepAChangelogEntry(
    '## 0.10.3\n\n### Patch Changes\n\n- Updated dependencies [323f422]\n- Updated dependencies [323f422]\n  - @osdlc/cli-tool@0.25.0\n  - @osdlc/repo-cleaner@0.29.0',
    '0.10.3',
    '2026-12-21',
  )
  assert.equal(
    out,
    '## [0.10.3] - 2026-12-21\n\n### Changed\n\n- Updated dependencies:\n  - @osdlc/cli-tool@0.25.0\n  - @osdlc/repo-cleaner@0.29.0',
  )
})

const old = `# @x/tool

## 1.2.0

### Minor Changes

- 1111111: First.
`

test('rewriteChangelog: an old changesets file gets Unreleased and the new entry on top', () => {
  const after = changesetsInsert(old, '@x/tool', entry)
  const out = rewriteChangelog(old, after, '1.3.0', '2026-12-21', '@x/tool')
  assert.match(
    out,
    /^# @x\/tool\n\n## \[Unreleased\]\n\n## \[1\.3\.0\] - 2026-12-21\n\n### Added\n/,
  )
  assert.ok(out.endsWith('\n## 1.2.0\n\n### Minor Changes\n\n- 1111111: First.\n'), out)
})

test('rewriteChangelog: the next entry goes under Unreleased, above the last one', () => {
  const first = rewriteChangelog(
    old,
    changesetsInsert(old, '@x/tool', entry),
    '1.3.0',
    '2026-12-21',
    '@x/tool',
  )
  const next = '## 1.3.1\n\n### Patch Changes\n\n- 2222222: Fixed: a typo.\n'
  // Changesets puts it above the first bare version heading, `## 1.2.0`, below 1.3.0.
  const after = changesetsInsert(first, '@x/tool', next)
  assert.ok(after.indexOf('## 1.3.1') > after.indexOf('## [1.3.0]'))
  const out = rewriteChangelog(first, after, '1.3.1', '2026-12-22', '@x/tool')
  const headings = out.split('\n').filter((l) => l.startsWith('## '))
  assert.deepEqual(headings, [
    '## [Unreleased]',
    '## [1.3.1] - 2026-12-22',
    '## [1.3.0] - 2026-12-21',
    '## 1.2.0',
  ])
  assert.ok(out.includes('### Fixed\n\n- 2222222: a typo.\n\n## [1.3.0]'), out)
})

test('rewriteChangelog: a file with no bare version heading keeps its intro', () => {
  const kac = `# Changelog

All notable changes are listed here.

## [Unreleased]

## [1.0.0] - 2026-01-01

### Added

- First.
`
  const after = changesetsInsert(
    kac,
    '@x/tool',
    '## 1.0.1\n\n### Patch Changes\n\n- 3333333: Fixed: it.\n',
  )
  const out = rewriteChangelog(kac, after, '1.0.1', '2026-02-03', '@x/tool')
  assert.equal(
    out,
    `# Changelog

All notable changes are listed here.

## [Unreleased]

## [1.0.1] - 2026-02-03

### Fixed

- 3333333: it.

## [1.0.0] - 2026-01-01

### Added

- First.
`,
  )
})

test('rewriteChangelog: a new CHANGELOG.md', () => {
  const after = changesetsInsert(
    null,
    '@x/new',
    '## 0.1.0\n\n### Minor Changes\n\n- 4444444: Added: it.\n',
  )
  assert.equal(
    rewriteChangelog(null, after, '0.1.0', '2026-03-04', '@x/new'),
    '# @x/new\n\n## [Unreleased]\n\n## [0.1.0] - 2026-03-04\n\n### Added\n\n- 4444444: it.\n',
  )
})

test('insertEntry skips a heading inside fenced code', () => {
  const text = '# t\n\n## [Unreleased]\n\n```md\n## not a heading\n```\n\n## [1.0.0] - 2026-01-01\n'
  const out = insertEntry(text, '## [1.0.1] - 2026-01-02', 't')
  assert.ok(out.includes('```\n\n## [1.0.1] - 2026-01-02\n\n## [1.0.0]'), out)
})

test('addedEntry refuses a file changed in more than one place', () => {
  const after = changesetsInsert(old, '@x/tool', entry).replace('First.', 'Edited.')
  assert.throws(() => addedEntry(old, after, '1.3.0'), /not the only change/)
  assert.throws(() => addedEntry(old, old, '9.9.9'), /no "## 9.9.9" heading/)
})
