// Runs every section of the yaml-splice conformance family on the source:
// packages/conformance/yaml-splice/load_accept.json, load_value.json,
// edit.json and edit_path.json. The runner is in family.ts.
//
// A case with a `skip.ts` still runs, and this fails if it passes, so the skip
// is removed with the fix. Every other case must pass. An unknown section or
// case key fails it.
import { expect, test } from 'vitest'

import * as pkg from '@osdlc/yaml-splice'

import { FILES, runFamily } from './family.ts'

test('every case of every section of the family passes', () => {
  const { total, failures, stale } = runFamily(pkg)
  expect(Object.keys(total)).toEqual(['load_accept', 'load_value', 'edit', 'edit_path'])
  expect(FILES.map(([section]) => section)).toEqual(Object.keys(total))
  for (const n of Object.values(total)) expect(n).toBeGreaterThan(0)
  const all = Object.values(total).reduce((a, b) => a + b, 0)
  expect(
    stale,
    `these cases pass now; remove their TypeScript skips:\n${stale.join('\n')}`,
  ).toEqual([])
  expect(failures, `${failures.length} of ${all} cases fail:\n${failures.join('\n')}`).toEqual([])
})
