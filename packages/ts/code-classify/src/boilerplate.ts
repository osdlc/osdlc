/**
 * What makes a code line boilerplate, under a narrow rule:
 *
 * - `import`: import, use, include, package and re-export statements, each
 *   line of a multi-line one included;
 * - `license`: the licence header, the first comment block of a file when it
 *   names a licence or copyright;
 * - `delimiter`: a line whose code is only delimiters — `}`, `})`, `},`,
 *   `});`, `];` and the like. Comment markers (`/**`, `*`, `*\/`, `///`) are
 *   comment syntax, not delimiters;
 * - `shebang`: a `#!` first line.
 *
 * Type-only declarations, attributes and trivial accessors are not
 * boilerplate: they are code a reviewer reads.
 *
 * @experimental
 */

export const BOILERPLATE_REASONS = ['import', 'license', 'delimiter', 'shebang'] as const
/** @experimental */
export type BoilerplateReason = (typeof BOILERPLATE_REASONS)[number]

/**
 * Every character of a delimiter-only line, after whitespace is dropped.
 *
 * @experimental
 */
export const DELIMITERS = '{}()[];,'

/** @experimental */
export const LICENSE_HEADER =
  /SPDX-License-Identifier|Copyright\s*(?:\(c\)|©|\d{4})|Licensed under|Permission is hereby granted|All rights reserved/i

/**
 * One statement form. `start` is tested against a trimmed code line; the
 * statement runs to the first line, from the start line on, that `end`
 * accepts (at most `MAX_STATEMENT_LINES`). When `require` is set the last line
 * must also match it, or the statement is not boilerplate (an `export { a }`
 * list of local names is a declaration, `export { a } from './x'` a re-export).
 *
 * @experimental
 */
export interface ImportRule {
  start: RegExp
  end: (line: string, isStart: boolean) => boolean
  require?: RegExp
}

export const MAX_STATEMENT_LINES = 200

const single = (): boolean => true
const upTo =
  (re: RegExp) =>
  (line: string): boolean =>
    re.test(line)

const FROM = /\bfrom\s*['"`]/
const JS: ImportRule[] = [
  {
    start: /^import\s+(?:type\s+)?(?:[\w$*{]|['"])/,
    end: upTo(/\bfrom\s*['"`]|^\s*import\s+['"`]|\brequire\s*\(/),
  },
  { start: /^export\s+(?:type\s+)?\*/, end: single, require: FROM },
  { start: /^export\s+(?:type\s+)?\{/, end: upTo(/\}/), require: FROM },
]
const PYTHON: ImportRule[] = [
  {
    start: /^(?:import\s+[\w.]|from\s+[.\w]+\s+import\b)/,
    end: (line, isStart) =>
      isStart ? !/\(\s*(?:#.*)?$/.test(line) && !line.trimEnd().endsWith('\\') : /\)/.test(line),
  },
]
const VIS = String.raw`(?:pub(?:\([^)]*\))?\s+)?`
const RUST: ImportRule[] = [
  { start: new RegExp(`^${VIS}(?:use\\s|extern\\s+crate\\s)`), end: upTo(/;/) },
  { start: new RegExp(`^${VIS}mod\\s+\\w+\\s*;`), end: single },
]
const GO: ImportRule[] = [
  { start: /^package\s+\w/, end: single },
  { start: /^import\s*\(/, end: upTo(/\)/) },
  { start: /^import\s+(?:[\w.]+\s+)?"/, end: single },
]
const JVM: ImportRule[] = [{ start: /^(?:package|import)\s+[\w.]/, end: single }]
const DART: ImportRule[] = [{ start: /^(?:import|export|part|library)\s+['"\w]/, end: upTo(/;/) }]
const C: ImportRule[] = [{ start: /^#\s*(?:include|import)\b|^#\s*pragma\s+once\b/, end: single }]
const CSHARP: ImportRule[] = [
  {
    start:
      /^(?:global\s+)?using\s+(?:static\s+)?[\w.]+(?:\s*=\s*[\w.<>, ]+)?\s*;|^namespace\s+[\w.]+\s*;/,
    end: single,
  },
]
const PHP: ImportRule[] = [
  { start: /^(?:use|namespace)\s+[\\\w]/, end: upTo(/;/) },
  { start: /^(?:require|require_once|include|include_once)\b/, end: upTo(/;/) },
]
const RUBY: ImportRule[] = [
  { start: /^(?:require|require_relative|load)\b\s*\(?\s*['"]/, end: single },
]
const SWIFT: ImportRule[] = [{ start: /^(?:@testable\s+)?import\s+\w/, end: single }]
const SHELL: ImportRule[] = [{ start: /^(?:source|\.)\s+\S/, end: single }]
const STYLE: ImportRule[] = [{ start: /^@(?:import|use|forward)\b/, end: upTo(/;/) }]

/**
 * Import rules by scc language name.
 *
 * @experimental
 */
export const IMPORT_RULES: Readonly<Record<string, readonly ImportRule[]>> = {
  TypeScript: JS,
  'TypeScript Typings': JS,
  JavaScript: JS,
  JSX: JS,
  Vue: JS,
  Svelte: JS,
  Astro: JS,
  Python: PYTHON,
  Rust: RUST,
  Go: GO,
  Java: JVM,
  Kotlin: JVM,
  Scala: JVM,
  Groovy: JVM,
  Dart: DART,
  C: C,
  'C Header': C,
  'C++': C,
  'C++ Header': C,
  'Objective C': C,
  'C#': CSHARP,
  PHP: PHP,
  Ruby: RUBY,
  Swift: SWIFT,
  Shell: SHELL,
  BASH: SHELL,
  Zsh: SHELL,
  CSS: STYLE,
  Sass: STYLE,
  LESS: STYLE,
}
