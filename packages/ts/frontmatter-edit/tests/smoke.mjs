// Runs the built package under Node. The unit tests run the TypeScript source
// (vitest.config.ts aliases the package name to it), so a broken emit, or a
// dist/ that cannot find its dependencies, could pass them and fail on the
// consumer's machine.
//
// It imports the package by name, so Node resolves it through `exports` as a
// consumer would. `package-checks ts` copies it into a clean project that
// installed the tarball, so it must not import other repo files. It is not
// in `files`.

import { strict as assert } from 'node:assert'

import { editFrontmatter, editYaml, FrontmatterEditError } from '@osdlc/frontmatter-edit'

const note = "---\r\ntitle: 'Draft'  # keep\r\nstatus: draft\r\n---\r\nBody\r\n"
assert.equal(
  editFrontmatter(note, { status: 'done' }),
  "---\r\ntitle: 'Draft'  # keep\r\nstatus: done\r\n---\r\nBody\r\n",
)
assert.equal(editYaml('a: 1\nb: 2\n', { b: null }), 'a: 1\n')
assert.throws(
  () => editYaml('- a\n', { a: 1 }),
  (err) => err instanceof FrontmatterEditError && err.code === 'NotMapping',
)

// oxlint-disable-next-line no-console
console.log('frontmatter-edit smoke: OK')
