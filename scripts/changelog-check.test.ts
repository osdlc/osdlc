// Tests for changelog-check.ts.
//
//   node --test scripts/changelog-check.test.ts
import { strict as assert } from 'node:assert'
import { test } from 'node:test'

import { changelogProblems, dateVersion, workspaceProblems } from './changelog-check.ts'

const firstRelease = `# @x/tool

## [Unreleased]

First public release.

### Added

- It.

## History before the first public release

### [0.0.9] - 2025-01-01 (unpublished)
`

test('a first release with its notes under Unreleased', () => {
  assert.deepEqual(changelogProblems(firstRelease, '0.1.0'), [
    'no "## [0.1.0] - <date>" heading',
    'the 0.1.0 notes are under Unreleased',
  ])
})

test('dateVersion moves the notes of a first release under a dated heading', () => {
  const out = dateVersion(firstRelease, '0.1.0', '2026-01-02')
  assert.equal(
    out,
    firstRelease.replace('## [Unreleased]\n', '## [Unreleased]\n\n## [0.1.0] - 2026-01-02\n'),
  )
  assert.deepEqual(changelogProblems(out, '0.1.0'), [])
  assert.equal(dateVersion(out, '0.1.0', '2026-03-04'), out)
})

test('a heading with no date', () => {
  for (const heading of ['## [0.1.0]', '## 0.1.0', '## [0.1.0] - Unreleased']) {
    const text = `# t\n\n${heading}\n\n- It.\n`
    assert.deepEqual(changelogProblems(text, '0.1.0'), ['the 0.1.0 heading has no date'])
    assert.equal(
      dateVersion(text, '0.1.0', '2026-01-02'),
      '# t\n\n## [0.1.0] - 2026-01-02\n\n- It.\n',
    )
  }
})

test('an older version: a bare heading passes, a bracketed one needs a date', () => {
  const text = (old: string): string =>
    `# t\n\n## [0.2.0] - 2026-01-02\n\n- New.\n\n${old}\n\n- Old.\n`
  assert.deepEqual(changelogProblems(text('## 0.1.0'), '0.2.0'), [])
  assert.deepEqual(changelogProblems(text('## [0.1.0]'), '0.2.0'), [
    'the 0.1.0 heading has no date',
  ])
})

test('notes left above a later release are reported, and not moved', () => {
  const text = '# t\n\n## [Unreleased]\n\n- First.\n\n## [0.1.1] - 2026-01-02\n\n- Next.\n'
  assert.match(changelogProblems(text, '0.1.1').join('\n'), /^there are notes under Unreleased/)
  assert.equal(dateVersion(text, '0.1.1', '2026-01-03'), text)
})

test('a heading inside fenced code does not count', () => {
  const text = '# t\n\n```md\n## [0.1.0] - 2026-01-02\n```\n'
  assert.deepEqual(changelogProblems(text, '0.1.0'), ['no "## [0.1.0] - <date>" heading'])
})

test('workspaceProblems names the file, and skips private packages', () => {
  const pkg = { name: '@x/tool', dir: '/r/packages/tool', private: false, version: '0.1.0' }
  assert.deepEqual(
    workspaceProblems('/r', [
      { ...pkg, changelog: '# t\n\n## [0.1.0]\n' },
      { ...pkg, changelog: null },
      { ...pkg, private: true, changelog: firstRelease },
    ]),
    [
      'packages/tool/CHANGELOG.md: the 0.1.0 heading has no date',
      'packages/tool/CHANGELOG.md: missing',
    ],
  )
})
