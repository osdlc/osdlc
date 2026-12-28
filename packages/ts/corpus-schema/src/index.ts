/**
 * Find the corpora that hold a corpus-schema root file, validate them against version 0 of the
 * corpus-schema spec (packages/conformance/corpus-schema/SPEC.md), load one as data, sync the
 * copies of the corpora they reference, move an old layout to `_schema/`, write new records and
 * TypeScript types, and build the package URLs that identify packaged corpora, types and records.
 */
export {
  type CorpusReport,
  type Data,
  findCorpora,
  idProblem,
  type RefForm,
  validateCorpus,
} from './validate.ts'
export {
  type Backlink,
  type CorpusField,
  type CorpusModel,
  type CorpusRecord,
  type CorpusType,
  type FieldRef,
  getCorpus,
  getRecord,
  getType,
  loadCorpus,
  type LoadedCorpus,
  type LoadOptions,
  type RecordLink,
  type RecordReference,
  type RecordTarget,
  recordsOf,
  resolveTarget,
  type TypeRef,
} from './load.ts'
export { type ProblemCode, type ValidationProblem } from './problems.ts'
export { type Problem, runRules, type RulesReport } from './rules.ts'
export { newRecord, type NewRecordOptions, recordSkeleton } from './skeleton.ts'
export { generateTypes } from './types.ts'
export { type SyncReport, syncCorpus } from './sync.ts'
export { type MigrateReport, migrateCorpus } from './migrate.ts'
export { encodePath, fold, markdownLink } from './links.ts'
export { npmPackageUrl, type PackageUrl, packageUrl } from './identity.ts'
