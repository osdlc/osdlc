/**
 * Checks for a repository of TypeScript and Rust packages: each package's
 * shape, its packed tarball in a clean consumer, that a breaking change to a
 * published crate sets its version, that a breaking change to a package on
 * npm has a breaking changeset, which packages and crates a pull request
 * affects, staging a new package on npm, and the first release of a new crate.
 * The rules are osdlc's package standard;
 * `package-checks.json` changes the parts that differ by repository.
 */

export {
  CONFIG_FILE,
  DEFAULT_SHARED,
  loadConfig,
  OSDLC,
  readConfig,
  type PackageChecksConfig,
} from './config.ts'
export {
  affectedOutputs,
  changedFiles,
  fileAt,
  LOCKFILE,
  pick,
  readFamilies,
  readLockfileImporters,
  readWorkspace,
  sharedPatterns,
  withDependencies,
  type AffectedSettings,
  type Families,
  type Manifest,
  type Manifests,
} from './affected.ts'
export {
  crateOutputs,
  pickCrates,
  readCrates,
  type AffectedCratesSettings,
  type Crate,
  type CratePick,
  type Crates,
} from './affected-crates.ts'
export { changedLockedCrates, changedWorkspaceDependencies } from './cargo-workspace.ts'
export { changedImporters } from './lockfile.ts'
export { checkTsPackages, failureLine, packageDirs } from './check-ts.ts'
export {
  cratesIoToken,
  indexEntries,
  indexPath,
  publishesToCratesIo,
  swappedName,
  type CargoDependency,
  type CargoMetadata,
  type CargoPackage,
  type IndexEntry,
} from './crates-io.ts'
export {
  addTrustedPublisher,
  CRATE_ENVIRONMENT,
  CRATE_WORKFLOW,
  firstRelease,
  releaseNotes,
  retryTime,
  withoutHold,
  type FirstReleaseOptions,
  type TrustedPublisher,
} from './first-release.ts'
export {
  appConfig,
  appManifest,
  appWorkspace,
  layerSmoke,
  workspaceDependencies,
} from './layer-smoke.ts'
export { cratesIoLogin, githubLogin, logins, npmLogin, type Login } from './logins.ts'
export { section } from './markdown.ts'
export {
  nextBreaking,
  printSemverReport,
  semverCheck,
  semverOutcome,
  semverTable,
  type SemverReport,
  type SemverRow,
  type Version,
} from './semver.ts'
export { npmWorkflow, planText, publish, type PublishOptions } from './publish.ts'
export * as shapeRs from './shape-rs.ts'
export * as stabilityRs from './stability-rs.ts'
export * as shapeTs from './shape-ts.ts'
export {
  DEFAULT_WORKFLOW,
  githubRepository,
  NPM,
  PLACEHOLDER,
  readTarget,
  stage,
  trustArgs,
  type StageOptions,
  type StageTarget,
} from './stage.ts'
export {
  apiBreaks,
  breakingBump,
  breakingVersion,
  declaresBreak,
  latestRelease,
  npmRegistry,
  parseChangeset,
  printTsApiReport,
  readChangesets,
  tsApiCheck,
  tsApiTable,
  typeEntries,
  type Bump,
  type Changeset,
  type Registry,
  type TsApiReport,
  type TsApiRow,
} from './ts-api.ts'
export {
  findUnpublished,
  npmVersions,
  unpublishedText,
  type Unpublished,
  type UnpublishedReport,
} from './unpublished.ts'
export { capture, RunFailed, stream, tee } from './run.ts'
export { main } from './cli.ts'
