/**
 * Our additions to and corrections of the vendored scc language table, applied
 * by `scripts/sync-data.ts` when it generates `src/languages.generated.ts`.
 * Everything here is keyed by scc's language name.
 *
 * scc gives comment and string syntax. It has no notion of a language's type,
 * of doc comments, or of which extension wins when two languages claim one;
 * those come from here. `type` follows Linguist's split
 * (programming / markup / data / prose).
 */

import type { LanguageType, QuoteRule } from '../src/language-data.ts'

export type { LanguageType, QuoteRule }

/** Linguist's type for each language not of type `programming`. */
export const TYPES: Readonly<Record<string, LanguageType>> = {
  // data
  JSON: 'data',
  JSON5: 'data',
  JSONC: 'data',
  JSONL: 'data',
  'CloudFormation (JSON)': 'data',
  'CloudFormation (YAML)': 'data',
  YAML: 'data',
  TOML: 'data',
  CSV: 'data',
  XML: 'data',
  'XML Schema': 'data',
  SVG: 'data',
  INI: 'data',
  'Properties File': 'data',
  'Protocol Buffers': 'data',
  Patch: 'data',
  gitignore: 'data',
  ignore: 'data',
  'Docker ignore': 'data',
  // prose
  Markdown: 'prose',
  MDX: 'prose',
  'Plain Text': 'prose',
  ReStructuredText: 'prose',
  AsciiDoc: 'prose',
  Org: 'prose',
  Textile: 'prose',
  License: 'prose',
  'Rich Text Format': 'prose',
  // markup
  HTML: 'markup',
  CSS: 'markup',
  Sass: 'markup',
  LESS: 'markup',
  Vue: 'markup',
  Svelte: 'markup',
  Astro: 'markup',
  TeX: 'markup',
  LaTeX: 'markup',
  Jupyter: 'markup',
}

/** Which language an extension means when scc lists it under more than one. */
export const PREFERRED_BY_EXTENSION: Readonly<Record<string, string>> = {
  ts: 'TypeScript', // not Qt Translation Source
  h: 'C Header',
  json: 'JSON',
  yaml: 'YAML',
  yml: 'YAML',
  m: 'Objective C',
  tex: 'TeX',
}

/** Extensions and file names scc does not list. */
export const EXTRA: Readonly<Record<string, { extensions?: string[]; filenames?: string[] }>> = {
  GraphQL: { extensions: ['gql'] },
  Just: { filenames: ['justfile', '.justfile'] },
  CSV: { extensions: ['tsv'] },
}

const JS_QUOTES: QuoteRule[] = [
  { start: "'", end: "'" },
  { start: '`', end: '`' },
]

/** Corrections to scc's syntax. */
export const FIXES: Readonly<Record<string, { lineComment?: string[]; addQuotes?: QuoteRule[] }>> =
  {
    // CSS has no line comment; scc and tokei both list `//`, which would make the
    // `//` in an unquoted `url(https://…)` start one.
    CSS: { lineComment: [] },
    // scc lists only `"` for these; their scripts use `'` and template literals
    // too, and an unquoted glob like '**/*.ts' would otherwise open a block comment.
    JSX: { addQuotes: JS_QUOTES },
    Vue: { addQuotes: JS_QUOTES },
    Svelte: { addQuotes: JS_QUOTES },
    Astro: { addQuotes: JS_QUOTES },
    Sass: { addQuotes: [{ start: "'", end: "'" }] },
  }

/**
 * Languages whose plain `"` and `'` strings may run past the end of a line. In
 * every other language a plain string still open at the end of a line is
 * closed there, so a stray quote (a regex literal, an apostrophe in a template)
 * cannot swallow the rest of the file. Multi-character openers (triple quotes,
 * raw strings) and backticks always run on.
 */
export const MULTILINE_PLAIN_STRINGS: ReadonlySet<string> = new Set([
  'Rust',
  'Shell',
  'BASH',
  'Zsh',
  'PHP',
  'Ruby',
  'Perl',
])

const JSDOC: [string, string][] = [['/**', '*/']]

/** Doc-comment openers. Neither scc nor tokei marks them. */
export const DOC: Readonly<Record<string, { docLine?: string[]; docBlock?: [string, string][] }>> =
  {
    TypeScript: { docBlock: JSDOC },
    'TypeScript Typings': { docBlock: JSDOC },
    JavaScript: { docBlock: JSDOC },
    JSX: { docBlock: JSDOC },
    Vue: { docBlock: JSDOC },
    Svelte: { docBlock: JSDOC },
    Astro: { docBlock: JSDOC },
    Java: { docBlock: JSDOC },
    Kotlin: { docBlock: JSDOC },
    Scala: { docBlock: JSDOC },
    Groovy: { docBlock: JSDOC },
    PHP: { docBlock: JSDOC },
    C: { docLine: ['///'], docBlock: JSDOC },
    'C Header': { docLine: ['///'], docBlock: JSDOC },
    'C++': { docLine: ['///'], docBlock: JSDOC },
    'C++ Header': { docLine: ['///'], docBlock: JSDOC },
    'Objective C': { docLine: ['///'], docBlock: JSDOC },
    Swift: { docLine: ['///'], docBlock: JSDOC },
    'C#': { docLine: ['///'], docBlock: JSDOC },
    Dart: { docLine: ['///'], docBlock: JSDOC },
    Rust: {
      docLine: ['///', '//!'],
      docBlock: [
        ['/**', '*/'],
        ['/*!', '*/'],
      ],
    },
    Zig: { docLine: ['///', '//!'] },
  }
