/** The commits that shaped a package, across its moves. The README has the rules. */
export { PackageHistoryError, type PackageHistoryErrorCode } from './error.ts'
export {
  type DeclChange,
  DEFAULT_BOILERPLATE,
  defaultBranchRef,
  type Ecosystem,
  type HistoryCommit,
  type Home,
  type IgnoreRule,
  type PackageHistory,
  packageHistory,
  type PackageHistoryOptions,
  prFromSubject,
  type ReleaseUnit,
} from './history.ts'
