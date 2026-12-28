// The README's example, run through the package name on a small repository.
import { packageHistory } from '@osdlc/package-history'
import { makeGitFixture } from '@osdlc/typed-git/testing'
import { afterAll, expect, test } from 'vitest'

const repo = makeGitFixture()
afterAll(() => repo.cleanup())

test('a package that moved', () => {
  repo.commit('feat: add parser (#12)', {
    'lib/parser/package.json': '{ "name": "parser", "exports": "./index.ts" }\n',
    'lib/parser/index.ts': 'export function parse(text: string) {\n  return text\n}\n',
  })
  repo.git.rawChecked(['mv', 'lib', 'packages'])
  repo.commit('refactor: move to packages (#15)')
  const git = repo.git

  const { homes, units } = packageHistory(git, { packageDir: 'packages/parser' })
  const seen = units.map((u) => [u.pr, u.subject, u.touchesPublicApi])

  expect(homes.map((h) => h.paths)).toEqual([['packages/parser'], ['lib/parser']])
  expect(seen).toEqual([
    [12, 'feat: add parser (#12)', true],
    [15, 'refactor: move to packages (#15)', true],
  ])
})
