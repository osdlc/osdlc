/**
 * `@osdlc/code-classify` — what a file is and what its lines are.
 *
 * - `languageOf(path)`: the language, from scc's vendored table plus our
 *   overlay (Linguist's type, doc-comment openers, corrections).
 * - `fileRole(path, opts)`: generated, vendored, instructions, docs, tests,
 *   config, data, source or other, with `.gitattributes` first
 *   (`readLinguistAttributes`), then the consumer's rules, then built-ins from
 *   Linguist.
 * - `scanFile(path, text)`: blank, comment, doc, boilerplate (with a reason) or
 *   logic for every line; `scanKinds` is the compact form.
 *
 * `@osdlc/code-classify/heuristic` is the older one-line comment floor.
 */

export {
  LANGUAGES,
  languageNamed,
  languageOf,
  type Language,
  type LanguageData,
  type LanguageType,
  type QuoteRule,
} from './language.ts'
export {
  FILE_ROLES,
  fileRole,
  firstLineOf,
  globToRegExp,
  isDocsPath,
  type FileRole,
  type RoleDecision,
  type RoleOptions,
  type RoleRules,
} from './role.ts'
export { readLinguistAttributes, type LinguistAttributes } from './attributes.ts'
export {
  BLANK,
  BOILERPLATE,
  COMMENT,
  CONTENT_KINDS,
  DOC,
  LOGIC,
  scanFile,
  scanKinds,
  type ContentKind,
  type ScannedLine,
  type ScannerId,
  type ScanOptions,
  type ScanResult,
} from './scan.ts'
export {
  BOILERPLATE_REASONS,
  DELIMITERS,
  IMPORT_RULES,
  LICENSE_HEADER,
  type BoilerplateReason,
  type ImportRule,
} from './boilerplate.ts'
export { BINARY_EXTENSIONS, isBinaryPath, looksBinary } from './binary.ts'
