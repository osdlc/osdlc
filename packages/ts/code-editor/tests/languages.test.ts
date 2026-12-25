import { describe, expect, test } from 'vitest'

import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'

import {
  codeFileExtension,
  codeLanguageForPath,
  loadCodeLanguage,
  type CodeLanguageId,
} from '../src/languages.ts'

describe('codeFileExtension', () => {
  test('reads the final extension, lowercased', () => {
    expect(codeFileExtension('scripts/build.SH')).toBe('sh')
    expect(codeFileExtension('a.tar.gz')).toBe('gz')
  })

  test('a dot in a directory name is not the file s extension', () => {
    expect(codeFileExtension('.claude/skills/run')).toBe('')
  })

  test('a dotfile has no extension, but a dotfile with one does', () => {
    expect(codeFileExtension('.gitignore')).toBe('')
    expect(codeFileExtension('.eslintrc.json')).toBe('json')
  })

  test('a bare name has none', () => {
    expect(codeFileExtension('Makefile')).toBe('')
    expect(codeFileExtension('')).toBe('')
  })
})

describe('codeLanguageForPath', () => {
  test.each([
    ['skills/demo/manifest.json', 'json'],
    ['skills/demo/config.yaml', 'yaml'],
    ['skills/demo/config.yml', 'yaml'],
    ['skills/demo/run.py', 'python'],
    ['skills/demo/hook.js', 'javascript'],
    ['skills/demo/install.sh', 'shell'],
    ['skills/demo/wire.ts', 'typescript'],
    ['src/App.vue', 'vue'],
  ] as const)('%s resolves to %s', (path, expected) => {
    expect(codeLanguageForPath(path)).toBe(expected)
  })

  test('an unknown extension falls back to plain rather than throwing', () => {
    expect(codeLanguageForPath('skills/demo/notes.xyz')).toBe('plain')
    expect(codeLanguageForPath('skills/demo/LICENSE')).toBe('plain')
  })

  test.each(['a.constructor', 'a.toString', 'a.__proto__'])(
    '%s is plain, not a property of Object.prototype',
    (path) => {
      expect(codeLanguageForPath(path)).toBe('plain')
    },
  )

  test('markdown is not one of them: @osdlc/markdown-editor edits markdown', () => {
    expect(codeLanguageForPath('skills/demo/SKILL.md')).toBe('plain')
  })
})

describe('loadCodeLanguage', () => {
  test.each([
    'json',
    'jsonc',
    'json5',
    'yaml',
    'javascript',
    'jsx',
    'typescript',
    'tsx',
    'python',
    'shell',
    'vue',
  ] as const satisfies readonly CodeLanguageId[])('%s loads a real grammar', async (id) => {
    const extension = await loadCodeLanguage(id)
    // Every grammar is a non-empty extension; the plain fallback below is the
    // one that is not.
    expect(Array.isArray(extension) && extension.length === 0).toBe(false)
  })

  test('plain is the empty extension', async () => {
    expect(await loadCodeLanguage('plain')).toEqual([])
  })

  test('an unknown path loads without throwing', async () => {
    await expect(loadCodeLanguage(codeLanguageForPath('a.unknown'))).resolves.toEqual([])
  })
})

/** The node names a path's grammar parses `doc` into, error nodes as `⚠`. */
async function parse(path: string, doc: string): Promise<string[]> {
  const state = EditorState.create({
    doc,
    extensions: await loadCodeLanguage(codeLanguageForPath(path)),
  })
  const tree = ensureSyntaxTree(state, state.doc.length, 5_000)
  if (!tree) throw new Error(`${path}: the parse never finished`)
  const names: string[] = []
  tree.iterate({ enter: (node) => void names.push(node.type.isError ? '⚠' : node.name) })
  return names
}

describe('dialects the extension implies', () => {
  test.each(['settings.jsonc', 'settings.json5'])(
    '%s parses its comments as comments',
    async (path) => {
      const names = await parse(path, '{\n  // the port\n  "port": 8080, /* trailing */\n}')
      expect(names).not.toContain('⚠')
      expect(names).toContain('LineComment')
      expect(names).toContain('BlockComment')
    },
  )

  test('a .json5 file s unquoted keys and single-quoted strings parse', async () => {
    expect(await parse('a.json5', "{ port: 8080, name: 'x', }")).not.toContain('⚠')
  })

  test.each(['a.jsx', 'a.tsx'])('%s parses JSX as JSX', async (path) => {
    const names = await parse(path, 'const a = <div className="x">hi</div>')
    expect(names).not.toContain('⚠')
    expect(names).toContain('JSXElement')
  })

  test('a .tsx file still parses TypeScript', async () => {
    expect(await parse('a.tsx', 'const n: number = f<string>(1)')).not.toContain('⚠')
  })

  test('a .ts file keeps the angle-bracket type assertion JSX would break', async () => {
    expect(await parse('a.ts', 'const n = <number>x')).not.toContain('⚠')
  })
})

describe('a .vue file', () => {
  const file = [
    '<script setup lang="ts">',
    'const n: number = 1',
    '</script>',
    '<template>',
    '  <p v-if="n > 0" :title="String(n)" @click="go(n)">{{ n + 1 }}</p>',
    '</template>',
    '<style scoped>',
    'p { color: red }',
    '</style>',
  ].join('\n')

  test('parses its script as TypeScript, its style as CSS and its bindings as Vue', async () => {
    const names = await parse('App.vue', file)
    expect(names).not.toContain('⚠')
    expect(names).toContain('TypeAnnotation')
    expect(names).toContain('StyleSheet')
    expect(names).toContain('VueAttributeName')
    expect(names).toContain('Interpolation')
  })
})
