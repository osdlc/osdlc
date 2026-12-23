// The package, the pack source and the generated pack.json carry one version. A consumer's
// `requires` range is checked against the one in pack.json.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { expect, test } from 'vitest'

const DIR = join(import.meta.dirname, '..')
const read = (path: string) => readFileSync(join(DIR, path), 'utf8')

test('package.json, pack.yaml and generated/pack.json have the same version', () => {
  const pkg = JSON.parse(read('package.json')) as { version: string }
  const source = parse(read('src/pack.yaml')) as { version: string }
  const generated = JSON.parse(read('src/generated/pack.json')) as { version: string }
  expect([source.version, generated.version]).toEqual([pkg.version, pkg.version])
})
