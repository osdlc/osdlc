/**
 * `@osdlc/markdown-vault-bases`: runs Obsidian Bases (`.base`) files against a
 * folder of Markdown notes, in memory.
 *
 * Parse a base, then run a view of it against a vault from
 * `@osdlc/markdown-corpus`. The query functions return rows, groups and
 * summaries. The Obsidian app is never involved.
 *
 * Every export is `@experimental` until the package reaches 1.0.
 *
 * ```ts
 * import { readFile } from 'node:fs/promises'
 * import { scanVault } from '@osdlc/markdown-corpus'
 * import { parseBase, runView } from '@osdlc/markdown-vault-bases'
 *
 * const vault = await scanVault('/path/to/vault')
 * const base = parseBase(await readFile('tasks.base', 'utf8'))
 * const { rows } = runView(vault, base, 'All tasks')
 * ```
 */

// .base file parsing
export {
  parseBase,
  extractEmbeddedBases,
  BaseParseError,
  type BaseDef,
  type BaseViewDef,
  type FilterNode,
  type SortKey,
} from './base/parse.ts'

// Expression language
export { parseExpression, ExpressionError } from './expr/parser.ts'
export type * from './expr/ast.ts'
export { tokenize, type Token, type TokenType } from './expr/lexer.ts'
export {
  evaluate,
  evaluateSafe,
  resolveNote,
  runLinkResolver,
  type EvalContext,
} from './expr/eval.ts'
export {
  DateValue,
  DurationValue,
  LinkValue,
  FileValue,
  RegexpValue,
  HtmlValue,
  ImageValue,
  IconValue,
  ErrorValue,
  ExpressionEvalError,
  isTruthy,
  isEmptyValue,
  valueEquals,
  compareValues,
  toDisplayString,
  toNumber,
  typeName,
  parseDate,
  parseDuration,
  fromFrontmatter,
  type LinkResolver,
  type Value,
} from './expr/values.ts'
export { formatDateMoment, formatRelative } from './expr/format-date.ts'

// Query execution
export {
  runView,
  queryBase,
  queryExpression,
  queryVault,
  selectView,
  matchesFilter,
  evaluatePropertyId,
  type QueryOptions,
  type FilterQueryOptions,
  type FilterQueryResult,
  type ViewResult,
  type ViewRow,
  type ViewGroup,
} from './query.ts'
