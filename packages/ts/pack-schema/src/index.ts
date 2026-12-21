/**
 * `@osdlc/pack-schema`, the pack harness. Load packs, compile them into one IR, validate
 * values against it, and emit TypeScript types, JSON Schema and the pack as JSON. The zod
 * emitter is the `./zod` subpath.
 */
export type * from './pack.ts'
export { ANY_KIND, BUILTIN_TYPES } from './pack.ts'
export type * from './ir.ts'
export { enumValues, findKind, fits, localName, refSpec } from './ir.ts'
export {
  idInner,
  idPattern,
  parseWikilink,
  refId,
  refPattern,
  wikilink,
  type RefPatternOptions,
} from './wikilink.ts'
export {
  describeWhere,
  evaluateRule,
  ruleMessage,
  ruleOf,
  type RuleBody,
  type RuleFailure,
  type RuleName,
} from './rules.ts'
export { loadPack, nodeResolver, type LoadOptions, type LoadResult, type Resolver } from './load.ts'
export { compile, mustCompile, type CompileResult } from './compile.ts'
export {
  createValidator,
  checkValue,
  type Issue,
  type Result,
  type Validate,
  type ValidatorOptions,
} from './validate.ts'
export { emitTypes } from './emit/types.ts'
export { emitJsonSchema, type JsonSchema, type JsonSchemaOptions } from './emit/json-schema.ts'
export {
  CORPUS_SCHEMA_VERSION,
  emitCorpusProfile,
  folderOf,
  type CorpusProfile,
  type CorpusProfileOptions,
} from './emit/corpus.ts'
export {
  build,
  buildCorpus,
  type BuildFile,
  type BuildOptions,
  type BuildResult,
  type CorpusBuildOptions,
} from './build.ts'
