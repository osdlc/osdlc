// Runs the built package under Node, importing it by name as a consumer does.
// Not in `files`; the package checks copy it into a clean project, so it must
// not import other files of the repository.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { EditorState } from '@codemirror/state'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'

const core = await import('@osdlc/code-editor')
assert.equal(core.codeLanguageForPath('a.yml'), 'yaml')
for (const id of ['json', 'jsonc', 'yaml', 'tsx', 'python', 'shell', 'vue']) {
  const grammar = await core.loadCodeLanguage(id)
  assert.ok(EditorState.create({ doc: 'a', extensions: [grammar] }), `${id} loads`)
}
// A second copy of @codemirror/state would make this throw.
const { rows, digits, text } = core.codeDiffDocument([])
const extensions = [core.codeSurfaceTheme, core.codeDiffLines(rows, digits)]
assert.ok(EditorState.create({ doc: text, extensions }))

// On a server the component renders its frame, and the editor mounts in the browser.
const { CodeSurface } = await import('@osdlc/code-editor/vue')
const app = createSSRApp({ render: () => h(CodeSurface, { content: 'a', label: 'a.txt' }) })
assert.match(await renderToString(app), /class="code-surface"/)

const css = readFileSync(fileURLToPath(import.meta.resolve('@osdlc/code-editor/style.css')), 'utf8')
assert.match(css, /\.code-surface/, 'style.css has content')
process.stdout.write('code-editor smoke: OK\n')
