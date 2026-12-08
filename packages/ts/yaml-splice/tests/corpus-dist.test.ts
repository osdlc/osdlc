// Runs the conformance family against the built package. The other tests run
// the TypeScript source; this one runs dist/, the code npm users get. It
// imports `../dist/index.js`, so it needs the build, which the workspace runs
// before the tests (`pnpm -r build`, then `pnpm test`).
import { expect, test } from 'vitest'

import * as dist from '../dist/index.js'

import { runFamily } from './family.ts'

test('the built package passes every case of the family', () => {
  const { failures, stale } = runFamily(dist)
  expect(stale).toEqual([])
  expect(failures).toEqual([])
})
