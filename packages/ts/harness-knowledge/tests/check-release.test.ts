import { expect, test } from 'vitest'

import { releasesPackage, withoutSource } from '../scripts/check-release.ts'

const compiled = (repo: string, commit: string, path: string, strength = 'strong'): string =>
  JSON.stringify({
    schema: 1,
    corpus: { repo, path, commit },
    values: [
      {
        harness: 'codex',
        subject: 'cli/binary',
        strength,
        basis: `https://github.com/${repo}/blob/${commit}/${path}/statements/Codex/Binary.md`,
      },
    ],
  })

test('withoutSource leaves out the repository, commit and folder, and nothing else', () => {
  const here = compiled('osdlc/osdlc', 'aaa', 'packages/corpora/harness-reference/corpus')
  const there = compiled('osdlc/skillwright', 'bbb', 'harness-reference/corpus')
  expect(withoutSource(here)).toBe(withoutSource(there))
  expect(withoutSource(here)).toContain('"basis": "statements/Codex/Binary.md"')
  const weaker = compiled('osdlc/osdlc', 'aaa', 'packages/corpora/harness-reference/corpus', 'weak')
  expect(withoutSource(weaker)).not.toBe(withoutSource(here))
})

test('withoutSource refuses a basis outside the corpus the file names', () => {
  const k = JSON.parse(compiled('osdlc/osdlc', 'aaa', 'corpus')) as { corpus: { commit: string } }
  k.corpus.commit = 'ccc'
  expect(() => withoutSource(JSON.stringify(k))).toThrow(/outside the corpus/)
})

test('releasesPackage reads the front matter only', () => {
  const name = '@osdlc/harness-knowledge'
  expect(releasesPackage(`---\n"${name}": patch\n---\n\nFix.\n`, name)).toBe(true)
  expect(
    releasesPackage(`---\n"@osdlc/other": patch\n---\n\nMentions ${name}: here.\n`, name),
  ).toBe(false)
})

test('releasesPackage does not count a bump of none', () => {
  const name = '@osdlc/harness-knowledge'
  expect(releasesPackage(`---\n"${name}": none\n---\n\nTests only.\n`, name)).toBe(false)
  expect(releasesPackage(`---\n'${name}': none # tests only\n---\n\nTests.\n`, name)).toBe(false)
  expect(releasesPackage(`---\n'${name}': minor\n---\n\nNone.\n`, name)).toBe(true)
})

test('releasesPackage reads the front matter forms Changesets accepts', () => {
  const name = '@osdlc/harness-knowledge'
  expect(releasesPackage(`---\r\n"${name}": patch\r\n---\r\n\r\nFix.\r\n`, name)).toBe(true)
  expect(releasesPackage(`\n--- \n"${name}" : "patch"\n---\n\nFix.\n`, name)).toBe(true)
  expect(releasesPackage(`---\n---\n"${name}": patch\n---\n`, name)).toBe(false)
  expect(releasesPackage(`---\n"${name}-extra": patch\n---\n\nFix.\n`, name)).toBe(false)
})
