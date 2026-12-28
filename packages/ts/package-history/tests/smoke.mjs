// Runs the BUILT package under Node. The unit tests run the TypeScript source
// (vitest.config.ts aliases the package name to it), so dist/ is compiled but
// never run anywhere else.
//
// It imports the package by name, so Node resolves it through `exports` as a
// consumer would. `package-checks ts` copies it into a clean project that
// installed the tarball, so it must not import other repo files.

import { strict as assert } from 'node:assert'

import { packageHistory, PackageHistoryError } from '@osdlc/package-history'
import { makeGitFixture } from '@osdlc/typed-git/testing'

const repo = makeGitFixture()
try {
  repo.commit('feat: first (#1)', {
    'p/package.json': '{ "exports": "./i.js" }\n',
    'p/i.js': 'export const a = 1\n',
  })
  const { units } = packageHistory(repo.git, { packageDir: 'p' })
  assert.deepEqual(
    units.map((u) => [u.pr, u.touchesPublicApi]),
    [[1, true]],
  )
  assert.throws(() => packageHistory(repo.git, { packageDir: 'nope' }), PackageHistoryError)
} finally {
  repo.cleanup()
}

process.stdout.write('package-history smoke: OK\n')
