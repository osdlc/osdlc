/**
 * `@osdlc/markdown-contract/core`: the parser, the contract builders, the typed model and the
 * read helpers, with no Node import, so it also runs in a browser. The package root adds the
 * folder runner.
 */

// Parse.
export { parse } from './projection.js'
export { splitFrontmatter } from './frontmatter.js'
export type { FrontmatterSplit } from './frontmatter.js'

// Build a contract.
export {
  anyOrder,
  ContractBuildError,
  contract,
  docRule,
  gap,
  oneOf,
  optional,
  rule,
  section,
  sections,
} from './grammar.js'
export { LENIENT, lenientBody, optionalSection, STRICT, strictBody } from './presets.js'
export { code, list, maxWords, table } from './leaves.js'
export type { RowOf } from './leaves.js'
export { forbids, requires, textRule } from './text-constraints.js'
export type { TextRuleSpec } from './text-constraints.js'
export type { TextMatchSpec } from './text-match.js'

// Find `[[wikilinks]]` and `![[transclusions]]` in flattened text.
export { extractVaultRefs } from './dialect/index.js'
export type { VaultRef } from './dialect/index.js'

// Findings.
export { ContractError } from './finding.js'
export {
  countByLevel,
  filterFindings,
  findingLocation,
  formatFinding,
  hasErrors,
} from './finding-view.js'

// Read the parse tree.
export {
  blockById,
  blocksOfKind,
  findSection,
  sectionForLine,
  sectionSpans,
  sectionsAt,
} from './navigate.js'
export type { SectionSpan } from './navigate.js'
export { codeBlockLines, tableRowLines } from './block-lines.js'
export { rawTableRow, rawTableRows } from './table-source.js'

// Select part of a note the way an Obsidian link fragment does.
export {
  atxHeading,
  selectBlock,
  selectBlockRange,
  selectFragment,
  selectFragmentRange,
  selectHeading,
  selectHeadingPath,
  selectHeadingPathRange,
  selectHeadingRange,
} from './select.js'
export type { AtxHeading, BodyRange } from './select.js'

export type {
  AnyOrderMember,
  AnyOrderSpec,
  BlockKind,
  BlockNode,
  BlockParagraph,
  BlockSelect,
  BlockView,
  BodyOf,
  CodeView,
  Contract,
  ContractDef,
  Ctx,
  Doc,
  DocRule,
  DocTree,
  Finding,
  FindingInput,
  FindingLevel,
  GapSpec,
  Infer,
  InlineSpan,
  LeafBlockNode,
  LeafSpec,
  LevelOpts,
  ListItem,
  ListMarker,
  ListView,
  Mdast,
  MicromarkExtension,
  OneOfSpec,
  OptionalSpec,
  OtherBlockKind,
  OtherBlockNode,
  ParagraphView,
  ParseOptions,
  Rule,
  SectionGroup,
  SectionNode,
  SectionOpts,
  SectionSeq,
  SectionSpec,
  SectionValue,
  SectionView,
  SourcePos,
  Spec,
  TableView,
  TextEdit,
  ValidateCtx,
  ValidationResult,
} from './types.js'
