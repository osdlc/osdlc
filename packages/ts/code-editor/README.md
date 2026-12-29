# @osdlc/code-editor

A [CodeMirror 6](https://codemirror.net/) editor for one file's text: a script, a JSON or YAML
config, a diff. It picks the grammar from the file's extension, loads only that one, and takes every
colour from CSS variables.

It has two entries:

- `@osdlc/code-editor/vue`: `CodeSurface`, a Vue 3 component, read-only unless you say otherwise.
- `@osdlc/code-editor`: the CodeMirror extensions it is made of, for an editor of your own. They
  need no framework.

Do not use it for Markdown: [`@osdlc/markdown-editor`](https://github.com/osdlc/osdlc/tree/main/packages/ts/markdown-editor#readme)
edits notes. It is not an IDE either. It has no completion, linting or language server, though you
can add them as CodeMirror extensions.

## Install

```sh
npm install @osdlc/code-editor @codemirror/state @codemirror/view @codemirror/language
```

The three CodeMirror packages are peer dependencies, so your app and the editor share one copy of
each. `vue` 3.5.2 or later is an optional peer, for the `./vue` entry. The package is ESM only. The
editor runs in evergreen browsers, and the parts that need no DOM also run in Node.js 22 or later.

A Vite app needs no setup. If yours already has settings for CodeMirror, or you use Nuxt, see the
[Vite and Nuxt guide](https://github.com/osdlc/osdlc/blob/main/packages/ts/code-editor/docs/guide/vite-and-nuxt.md).

## Quick start with Vue

Import the stylesheet once:

```vue
<script setup lang="ts">
import { CodeSurface } from '@osdlc/code-editor/vue'
import '@osdlc/code-editor/style.css'
import { ref } from 'vue'

const text = ref('{ "port": 8080 }')
const save = (current: string) => fetch('/config/app.json', { method: 'PUT', body: current })
</script>

<template>
  <!-- Read-only -->
  <CodeSurface :content="text" label="app.json" path="config/app.json" />

  <!-- Editable: ⌘S or Ctrl+S emits save -->
  <CodeSurface
    v-model:content="text"
    label="app.json"
    path="config/app.json"
    :read-only="false"
    max-height="24rem"
    @save="save"
  />
</template>
```

| Prop | Default | What it does |
| --- | --- | --- |
| `content` | required | The file's text. A new value replaces the document and starts a new undo history. |
| `label` | required | The editor's accessible name: the file's path or name. |
| `path` | `''` | The file's path. Its extension picks the grammar. A new path is a new file: see below. |
| `language` | `null` | Overrides the path. `'plain'` turns highlighting off. |
| `readOnly` | `true` | Blocks every edit. The text can still be focused, scrolled, searched and copied. |
| `maxHeight` | none | A CSS length. The surface grows to it, then scrolls inside itself. |
| `gutter` | `true` | Line numbers and fold markers. Read once, when the component mounts. |
| `vim` | `false` | Vim keys, through `@replit/codemirror-vim`, which is part of the download either way. `:w` saves. |
| `extensions` | `[]` | CodeMirror extensions of your own. |

It emits `update:content` on each edit and `save` on ⌘S, Ctrl+S or vim's `:w`, both with the current text.

- **One surface can show one file after another.** Change `path` together with `content`: the surface
  then shows the new `content` and starts a new undo history, even when both files hold the same
  text. Edits that you did not keep, with `v-model:content` or your own handler, are gone.
- **Line breaks** survive. A CRLF file stays CRLF, and a file that mixes breaks keeps each one that
  an edit did not touch. A break that you type, or that an undo brings back, is of the file's first
  kind. One edit changes the others too: when it leaves an empty line between a lone CR and an LF,
  which no file can hold, the whole file takes its first kind.
- **Tab** indents in an editable surface. To leave it with the keyboard, press Escape and then Tab.
  In vim's insert mode, press Escape twice first, because vim takes the first one.
- **Hidden characters** show as a marker in the error colour, `•` or a control's own picture such as
  `␛`: bidirectional controls, which draw a line in another order
  than a program reads it, and zero-width, tag and other characters that draw nothing. The marker's
  tooltip and accessible name give the code point. The text itself keeps the character, also when
  copied or saved. Characters that ordinary text needs are not marked. These include the zero-width joiner and
  non-joiner of emoji and Persian (U+200D and U+200C), so one of them hidden in a Latin word shows
  nothing.
- **`extensions`** come first, so your keys win over the built-in ones. The save key is stronger:
  wrap yours in CodeMirror's `Prec.high` to replace it. Vim's `:w` still emits `save` then, unless
  your replacement is this package's own `codeSaveKeymap`, which takes `:w` too. With `vim` on, vim
  sees each key before any keymap, whatever its precedence. Create the array once, not in the
  template, because a new array drops the state of the old extensions. Leave out `history()`,
  `EditorState.lineSeparator` and `highlightSpecialChars` with options: the surface handles undo,
  line breaks and hidden characters itself, and a second `highlightSpecialChars` config can throw or
  take markers away.

## Languages

| Language | Extensions |
| --- | --- |
| JSON | `.json`, `.jsonc`, `.json5` |
| YAML | `.yaml`, `.yml` |
| JavaScript | `.js`, `.mjs`, `.cjs`, `.jsx` |
| TypeScript | `.ts`, `.mts`, `.cts`, `.tsx` |
| Python | `.py`, `.pyi` |
| Shell | `.sh`, `.bash`, `.zsh`, `.ksh` |

Each grammar is a dynamic import, so showing a YAML file downloads no Python parser. Any other file
is plain text. For another language, pass its CodeMirror package in `extensions`.

## Diffs

`codeDiffLines` draws a unified diff: a gutter with the old and new line numbers and a sign, tinted
lines, and an "Added:" or "Removed:" label for screen readers. `codeDiffDocument` lays out hunks,
in the shape `git diff` prints them, as the text and rows it needs. The package does not compute
diffs: the hunks are yours.

```vue
<script setup lang="ts">
import { codeDiffDocument, codeDiffLines, type CodeDiffHunk } from '@osdlc/code-editor'
import { CodeSurface } from '@osdlc/code-editor/vue'
import { computed } from 'vue'

const props = defineProps<{ path: string; hunks: CodeDiffHunk[] }>()
const diff = computed(() => codeDiffDocument(props.hunks))
const extensions = computed(() => [codeDiffLines(diff.value.rows, diff.value.digits)])
</script>

<template>
  <CodeSurface
    :content="diff.text"
    :label="`Diff of ${path}`"
    language="plain"
    :gutter="false"
    :extensions="extensions"
  />
</template>
```

Only the visible lines are decorated, so a long diff costs what is on screen. Pass
`{ old: true, new: false }` as the second argument of `codeDiffDocument` when a side has no newline
at its end. For a reader who does not know git, `codeDiffPlainDocument(hunks)` makes the same text
and rows without `@@` headers and end-of-file notes. Where lines are left out before or between
hunks, one row counts them, such as "9 unchanged lines". A carriage return inside a line shows as
`␍`, so each diff line stays one line.

## Theming

Every colour is a `--ds-*` CSS variable, the design tokens of `@osdlc/ui`, with a fallback made from
the text colour. An app that uses `@osdlc/ui` is themed already. Another app sets the variables on an
element around the editor. The
[theming guide](https://github.com/osdlc/osdlc/blob/main/packages/ts/code-editor/docs/guide/theming.md)
lists them all.

## Without Vue

```ts
import { EditorView } from '@codemirror/view'
import {
  codeLabelExtension,
  codeLanguageForPath,
  codeSaveKeymap,
  codeSurfaceTheme,
  loadCodeLanguage,
} from '@osdlc/code-editor'

const path = 'config/app.yaml'
const view = new EditorView({
  parent: document.querySelector('#editor')!,
  doc: 'port: 8080\n',
  extensions: [
    codeSurfaceTheme,
    await loadCodeLanguage(codeLanguageForPath(path)),
    codeLabelExtension(path),
    codeSaveKeymap((text) => save(path, text)),
  ],
})
```

| Export | What it is |
| --- | --- |
| `codeLanguageForPath`, `codeFileExtension`, `loadCodeLanguage` | From a path to its language, and from a language to its grammar |
| `codeSurfaceTheme`, `codeHighlightStyle` | The whole theme, and its syntax colours alone |
| `codeReadOnlyExtension`, `codeLabelExtension`, `codeSaveKeymap`, `codeVimExtension` | The behaviours of the component, one extension each |
| `codeHiddenCharacters` | The markers of characters that hide or reorder text |
| `codeDiffLines`, `codeDiffDocument`, `codeDiffPlainDocument`, `codeDiffHunkHeader` | Diffs |

`codeSaveKeymap` joins lines with `\n`. To keep a file's own breaks, pass a function that reads the
text as its second argument.

## Alternatives

- [`vue-codemirror`](https://www.npmjs.com/package/vue-codemirror) wraps CodeMirror 6 for Vue and
  leaves the languages, theme and diff to you.
- [`@codemirror/merge`](https://www.npmjs.com/package/@codemirror/merge) computes a diff of two
  documents and shows it side by side or inline, with buttons to accept a change. Choose it when you
  have both texts. This package draws hunks that something else computed.
- [Monaco](https://microsoft.github.io/monaco-editor/) is VS Code's editor, with completion and
  language services, and a much larger download.
- [Shiki](https://shiki.style) only highlights. It suits code that nobody edits or searches.

## Stability

The package is 0.x and every export is experimental, so any release may change or remove one. The
CHANGELOG lists each break.

The experimental exports of `@osdlc/code-editor`:

`codeDiffDocument`, `codeDiffHunkHeader`, `codeDiffLines`, `codeDiffPlainDocument`,
`CodeDiffDocument`, `CodeDiffHunk`, `CodeDiffLineKind`, `CodeDiffRow`, `codeHiddenCharacters`,
`codeLabelExtension`, `codeReadOnlyExtension`, `codeSaveKeymap`, `codeFileExtension`,
`codeLanguageForPath`, `loadCodeLanguage`, `CodeLanguageId`, `codeHighlightStyle`,
`codeSurfaceTheme`, `codeVimExtension`

The experimental exports of `@osdlc/code-editor/vue`:

`CodeSurface`

A test compares these lists with the `@experimental` tags in the source.

## Licence

`MIT OR Apache-2.0`: under [MIT](./LICENSE-MIT) or [Apache-2.0](./LICENSE-APACHE), at your option.
