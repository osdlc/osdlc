/**
 * `@osdlc/typed-git/client`: the git clients, their backend and runner
 * types, without the git-reference parsers and the checkout walks.
 *
 * The package entry minus what `index.ts` adds: the git-reference parsers and
 * the remote matching built on them, which pull in `hosted-git-info`, and the
 * checkout walks. A consumer that only runs git, such as a runner
 * discovery pass or a check script, imports from here and keeps
 * `hosted-git-info` off its module graph. It stays in `dependencies` either
 * way, so this is a bundle saving, not an install one.
 *
 * The package entry is defined as this module plus those two groups, so there
 * is one list of exports rather than two to keep in step.
 */

export { Git, type GitSyncCallOptions } from './sync.ts'
export { AsyncGit } from './async.ts'
export { parseRemoteUrl, type RemoteCoordinate } from './remote-url.ts'

export {
  cliBackend,
  partialBackend,
  type GitBackend,
  type GitCallOptions,
  type GitRequest,
  type GitRequestKind,
  type GitResults,
} from './backend.ts'

export {
  classifyGitFailure,
  describeGitFailure,
  UnsupportedRequest,
  type GitFailure,
  type GitFailureKind,
} from './failure.ts'
export { type Soft, type TriedAsync, type TriedSync } from './outcome.ts'
export {
  GIT_FEATURES,
  GIT_FLOOR,
  gitSupports,
  type GitFeature,
  type GitFeatureSpec,
  type GitRelease,
  type UnsupportedGit,
} from './features.ts'
export { compareGitVersions, parseGitVersion, type GitVersion } from './git-version.ts'
export { gitInstall, type GitInstall, type GitInstallOptions } from './git-install.ts'
export {
  nodeGitDirsFs,
  resolveGitDirs,
  type GitDirs,
  type GitDirsFs,
  type ResolveGitDirsOptions,
} from './git-dirs.ts'

export {
  forceWithLeaseArg,
  parseRefRows,
  parseStatusV2,
  emptyTreeId,
  EMPTY_TREE_SHA1,
  EMPTY_TREE_SHA256,
  PUSH_REJECTIONS,
  REF_FORMAT,
  type AddOptions,
  type ObjectType,
  type PrunedWorktree,
  type WorktreePruneOptions,
  type ConfigEntry,
  type ObjectFormat,
  type ReflogEntry,
  type RemoteUrls,
  type RmCachedOptions,
  type SubmoduleSyncOptions,
  type MaintenanceRunOptions,
  type PullOptions,
  type CheckoutIndexOptions,
  type ReflogOptions,
  type RevSelection,
  type WorktreeLockOptions,
  type HashObjectFileOptions,
  type CachedCheckout,
  type Upstream,
  type LogOnelineOptions,
  type ShortShaOptions,
  type RestoreOptions,
  type RevertOptions,
  type GitConfigEntry,
  type GitEnv,
  type RepoState,
  type StatusReport,
  type StatusReportEntry,
  type SubmoduleStatus,
  type IgnoreSubmodules,
  type StatusReportOptions,
  type AheadBehind,
  type CherryEntry,
  type CommitTreeOptions,
  type CheckoutOptions,
  type CleanOptions,
  type CloneOptions,
  type CommitFlags,
  type CommitOptions,
  type ConfigGetOptions,
  type ConfigScope,
  type ConfigSetOptions,
  type ConflictSide,
  type DiffCheckOptions,
  type DiffCheckResult,
  type DiffEntry,
  type DiffNameOnlyOptions,
  type DiffNameStatusOptions,
  type DiffStatOptions,
  type DiffAddedFileOptions,
  type DiffNoIndexOptions,
  type DiffTextOptions,
  type DiffTreeOptions,
  type FetchManyOptions,
  type FetchOptions,
  type ForEachRefOptions,
  type ForceLease,
  type GcOptions,
  type GrepOptions,
  type HasStagedChangesOptions,
  type HashObjectOptions,
  type InitOptions,
  type IntegrationOutcome,
  type LogOptions,
  type IgnoreMatch,
  type AttrValue,
  type LsFilesOptions,
  type LsRemoteOptions,
  type LsTreeOptions,
  type MergeOptions,
  type MergeOutcome,
  type MergeTreeOptions,
  type MergeTreeOutcome,
  type MktreeEntry,
  type NumstatEntry,
  type PushFlag,
  type PushOptions,
  type PushRefResult,
  type PushRejection,
  type PushRejectionInfo,
  type PushReport,
  type RebaseOptions,
  type RebaseOutcome,
  type RefSets,
  type RemoteGetUrlOptions,
  type RemoteRef,
  type RemoteSetBranchesOptions,
  type RemoteSetHeadOptions,
  type StatusEntriesOptions,
  type StatusEntry,
  type StatusPorcelainOptions,
  type IndexSubmodule,
  type TaggedFile,
  type TreeEntry,
  type UnmergedEntry,
  type UpdateRefOptions,
  type Worktree,
  type WorktreeAddOptions,
  type WorktreeMoveOptions,
} from './verbs.ts'

// The command-seam exports are re-exported so a caller wiring a runner or catching
// a failure needs one import, not two. `@osdlc/command-seam` is the package
// that owns these; it is usable on its own, without a git client.
export {
  asAsync,
  CommandFailed,
  runChecked,
  runCheckedAsync,
  spawnRunner,
  spawnRunnerAsync,
  spawnRunnerBytes,
  spawnRunnerBytesAsync,
  type AsyncBytesCommandRunner,
  type AsyncCommandRunner,
  type AsyncCommandRunOptions,
  type BytesCommandRunner,
  type CommandResult,
  type CommandRunner,
  type CommandRunOptions,
} from '@osdlc/command-seam'

export { REPOSITORY_VARS, withoutRepositoryVars } from './repository-vars.ts'
export { gitConfigEnv, hooksOffEnv } from './hooks-off.ts'

export type { CatFileBatchOptions, CatFileEntry } from './cat-file.ts'
