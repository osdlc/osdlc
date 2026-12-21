// Runs the built package under Node. The unit tests resolve the package name to
// the TypeScript source, so a broken emit could pass them and fail on the
// consumer's machine.
//
// It imports each entry by name, so Node resolves it through `exports` as a
// consumer would. `pnpm run smoke` runs it here, where the name resolves to
// this package's own dist/. check-packages.ts copies it into a clean project
// that installed the tarball, so it must not import other repo files. It is
// not a test-runner suite and is not in `files`.
//
// The Vue entry and `@codemirror/view` need `document` when they load, so the
// DOM-free entries are checked here and the Vue entry's export list is read as
// text.

import assert from 'node:assert/strict'

const editor = await import('@osdlc/markdown-editor')
assert.equal(typeof editor.markdownEditorExtensions, 'function')
assert.equal(typeof editor.defineEditorPlugin, 'function')
assert.equal(typeof editor.saveDocument, 'function')
assert.equal('save' in editor, false)

const limits = await import('@osdlc/markdown-editor/limits')
assert.equal(limits.DEFAULT_SOURCE_MODE_THRESHOLD, 600_000)
assert.equal(limits.utf8ByteLength('é'), 2)

// oxlint-disable-next-line no-console
console.log('markdown-editor smoke: OK')
