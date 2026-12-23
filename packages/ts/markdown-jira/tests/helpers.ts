import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

export const KINDS = ['feature', 'bug', 'planning', 'general'] as const

export const GOLDEN = (name: string): string => join(HERE, 'golden', name)

/** The bundle `pnpm run bundle` writes. A test that needs it skips when it is absent. */
export const BUNDLE = join(HERE, '..', 'dist', 'to-adf.mjs')

/** The markdown example for one PR body kind, kept in `tests/input/`. */
export const kindExample = (kind: (typeof KINDS)[number]): string =>
  readFileSync(join(HERE, 'input', `kind-${kind}.md`), 'utf8')
