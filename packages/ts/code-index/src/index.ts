/**
 * `@osdlc/code-index`: one repository at one revision in one SQLite file. `indexRepo`
 * writes it; `CodeIndex` answers questions over one or several of them. See the README
 * for what is extracted, per language.
 */
export { indexRepo, type IndexRepoOptions, type IndexRepoResult } from './index-repo.ts'
export {
  CodeIndex,
  type CallHit,
  type CallRollupRow,
  type ImportHit,
  type Location,
  type SearchHit,
  type SymbolHit,
} from './query.ts'
export {
  IMPORT_KINDS,
  IMPORT_RESOLUTIONS,
  createIndex,
  openIndexFile,
  parseSymbol,
  type DocumentRow,
  type ImportRow,
  type IndexMeta,
  type IndexWriter,
  type OccurrenceRow,
  type SymbolRow,
} from './store.ts'
export {
  ImportResolver,
  TS_LANGUAGES,
  findImports,
  importsOf,
  packageOfSpecifier,
  scriptsOf,
} from './extract/imports-ts.ts'
export { loadScip, readScip } from './extract/scip.ts'
export {
  runScipTypescript,
  typescriptProjects,
  type ScipRun,
  type ScipRunOptions,
} from './extract/scip-run.ts'
export { indexFileName, repoOfIndexFile } from './file-name.ts'
export { SCHEMA_VERSION } from './schema.ts'
