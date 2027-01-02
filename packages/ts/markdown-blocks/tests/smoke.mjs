// Runs the built package under Node. The unit tests run the TypeScript source
// (vitest.config.ts aliases the package name to it), so dist/ is compiled but
// never run anywhere else. A broken emit, such as an unrewritten `.ts` import,
// passes every other check and fails on the consumer's machine.
//
// It imports the package by name, so Node resolves it through `exports` as a
// consumer would. `pnpm run smoke` runs it here, where the name resolves to
// this package's own dist/. `package-checks ts` copies it into a clean project
// that installed the tarball, so it must not import other repo files. It is
// not a test-runner suite and is not in `files`.

import { strict as assert } from 'node:assert'
import { classifyLines, LINE_KINDS, lines } from '@osdlc/markdown-blocks'

const note = '---\ntitle: A\n---\n> # Title\nlazy\n\n```\n# code\n```\n\n| a |\n| - |\n'
assert.deepEqual(
  classifyLines(note).map((line) => line.kind),
  [
    'frontmatter',
    'frontmatter',
    'frontmatter',
    'atx-heading',
    'paragraph',
    'blank',
    'code-fence',
    'fenced-code',
    'code-fence',
    'blank',
    'table-header',
    'table-delimiter',
  ],
)
assert.equal(LINE_KINDS.length, 15)
assert.deepEqual(
  [...lines(note, { skip: ['frontmatter', 'code-fence', 'fenced-code', 'blank'] })].map(
    (l) => l.index,
  ),
  [3, 4, 10, 11],
)

console.log('markdown-blocks smoke: OK')
