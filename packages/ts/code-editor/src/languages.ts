/**
 * File extension → CodeMirror language, resolved in two steps.
 *
 * `codeLanguageForPath` is pure and synchronous: it answers WHICH language a
 * path is, and it always answers — an extension nothing claims is `plain`,
 * never an error and never a throw. `loadCodeLanguage` then imports that one
 * language's grammar, and only that one: every branch is a dynamic `import()`,
 * so a surface showing a YAML file never downloads the Python parser.
 */
import type { Extension } from '@codemirror/state'

/**
 * Every language this surface can colour, plus the fallback.
 *
 * A dialect that needs a different grammar has its own id: `jsx` and `tsx`
 * turn on JSX, and `jsonc`/`json5` allow comments. So a caller asking "is this
 * TypeScript?" checks both `typescript` and `tsx`.
 *
 * @experimental
 */
export type CodeLanguageId =
  | 'json'
  | 'jsonc'
  | 'json5'
  | 'yaml'
  | 'javascript'
  | 'jsx'
  | 'typescript'
  | 'tsx'
  | 'python'
  | 'shell'
  | 'vue'
  | 'plain'

/**
 * Lowercased final extension → language.
 *
 * A `Map`, not an object: a file named `notes.constructor` must miss, not find
 * a property of `Object.prototype`.
 */
const EXTENSION_LANGUAGES: ReadonlyMap<string, CodeLanguageId> = new Map(
  Object.entries<CodeLanguageId>({
    json: 'json',
    jsonc: 'jsonc',
    json5: 'json5',
    yaml: 'yaml',
    yml: 'yaml',
    js: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    jsx: 'jsx',
    ts: 'typescript',
    mts: 'typescript',
    cts: 'typescript',
    tsx: 'tsx',
    py: 'python',
    pyi: 'python',
    sh: 'shell',
    bash: 'shell',
    zsh: 'shell',
    ksh: 'shell',
    vue: 'vue',
  }),
)

/**
 * The extension of a path, lowercased, or `''` when it has none.
 *
 * The basename is taken first so a dot in a DIRECTORY name (`~/.config/run`)
 * cannot be read as the file's extension. A leading dot is a dotfile, not an
 * extension: `.gitignore` has none, and `.eslintrc.json` has `json`.
 *
 * @experimental
 */
export function codeFileExtension(path: string): string {
  const name = path.split('/').pop() ?? ''
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return ''
  return name.slice(dot + 1).toLowerCase()
}

/**
 * The language a path is written in, from its extension: `plain` when nothing claims it.
 *
 * @experimental
 */
export function codeLanguageForPath(path: string): CodeLanguageId {
  return EXTENSION_LANGUAGES.get(codeFileExtension(path)) ?? 'plain'
}

/**
 * The grammar for one language, imported on demand.
 *
 * `plain` resolves to the empty extension, which highlights nothing and costs
 * no download.
 *
 * @experimental
 */
export async function loadCodeLanguage(language: CodeLanguageId): Promise<Extension> {
  switch (language) {
    case 'json': {
      const { json } = await import('@codemirror/lang-json')
      return json()
    }
    case 'jsonc':
    case 'json5': {
      // Strict JSON's grammar has no comments, unquoted keys or trailing
      // commas, so it parses all three as errors. Every JSONC and JSON5
      // document is a JavaScript expression, and the JavaScript grammar's
      // `SingleExpression` top parses exactly one.
      const [{ LanguageSupport }, { javascriptLanguage }] = await Promise.all([
        import('@codemirror/language'),
        import('@codemirror/lang-javascript'),
      ])
      return new LanguageSupport(
        javascriptLanguage.configure({ top: 'SingleExpression' }, language),
      )
    }
    case 'yaml': {
      const { yaml } = await import('@codemirror/lang-yaml')
      return yaml()
    }
    case 'javascript': {
      const { javascript } = await import('@codemirror/lang-javascript')
      return javascript()
    }
    case 'jsx': {
      const { javascript } = await import('@codemirror/lang-javascript')
      return javascript({ jsx: true })
    }
    case 'typescript': {
      const { javascript } = await import('@codemirror/lang-javascript')
      // Not `jsx: true`: JSX would break the `<T>x` type assertion a .ts file may hold.
      return javascript({ typescript: true })
    }
    case 'tsx': {
      const { javascript } = await import('@codemirror/lang-javascript')
      return javascript({ typescript: true, jsx: true })
    }
    case 'python': {
      const { python } = await import('@codemirror/lang-python')
      return python()
    }
    case 'shell': {
      // No first-party shell grammar exists; the legacy CodeMirror 5 mode is
      // the supported way to reach one, and `StreamLanguage` is the adapter
      // CodeMirror ships for exactly that.
      const [{ StreamLanguage }, { shell }] = await Promise.all([
        import('@codemirror/language'),
        import('@codemirror/legacy-modes/mode/shell'),
      ])
      return StreamLanguage.define(shell)
    }
    case 'vue': {
      // Holds its own nested grammars: HTML and Vue in the template, TypeScript for
      // `<script lang="ts">` and CSS for a plain `<style>`.
      const { vue } = await import('@codemirror/lang-vue')
      return vue()
    }
    case 'plain':
      return []
  }
}
