/**
 * `@osdlc/repo-cleaner` — what has been merged into the default branch, and
 * what can go away.
 *
 * `sweep` inventories worktrees, local branches and remote branches across
 * one repository or many, and judges each row: `delete`, `review`, `keep` or
 * `blocked`, with the risks its deletion carries and the evidence behind it.
 * The sweep deletes nothing. `plan` saves the rows and their evidence;
 * `check` resolves a person's approval against a plan and shows the steps a
 * run would take; `run` takes them, compare-and-swap, verifying each.
 *
 * A host that knows more than git does (an issue tracker, say) passes
 * `annotate` to re-rank the rows, rather than reaching into classification,
 * which is why every row carries its evidence and why `notes` is a list.
 */

export {
  sweep,
  inspectWorktree,
  DEFAULT_FETCH_TIMEOUT_MS,
  type Runners,
  type SweepOptions,
} from './sweep.ts'
export {
  PLAN_VERSION,
  PlanSchema,
  fingerprint,
  plan,
  readPlan,
  sameFingerprint,
  writePlan,
  type Plan,
  type PlanRepo,
  type PlanRow,
} from './plan.ts'
export {
  DEFAULT_MAX_FILE_BYTES,
  mayContribute,
  type ArchiveOptions,
  type LeftOut,
} from './archive.ts'
export { DEFAULT_MAX_DEPTH } from './resolve.ts'
export {
  isGlob,
  parseAge,
  pickedByAge,
  type Allow,
  type Approval,
  type PickedByAge,
  type ResolvedApproval,
  type Resolved,
} from './approval.ts'
export { globRegExp } from './util.ts'
export {
  archiveCandidates,
  archiveProblem,
  check,
  noRemote,
  prunableWorktrees,
  PruneListUnreadable,
  removeCandidate,
  REMOVAL_CODES,
  run,
  type CandidateArchive,
  type CandidateRemoval,
  type PrunableWorktree,
  type RemovalReason,
  type CheckOptions,
  type Preview,
  type RemoveCandidateOptions,
  type RunOptions,
} from './clean.ts'
export { candidatesOf, type CleanCandidate } from './candidates.ts'
export { writeJsonAtomic } from './write-json.ts'
export {
  RECEIPT_VERSION,
  ReceiptSchema,
  type DropReason,
  type Dropped,
  type ArchiveRecord,
  type Receipt,
  type Step,
} from './receipt.ts'
export { render, type RunSummary, type Style } from './render.ts'
export { formatBytes, sizeOf, type SizeOfOptions } from './size.ts'
export {
  busyHolders,
  defaultProcessProbe,
  PS_ENV as PS_LSTART_ENV,
  startMs,
  type ProcessHolder,
  type ProcessProbe,
} from './processes.ts'
export { providers, type PrProvider, type ProviderChoice } from './providers/index.ts'
export type { Annotate } from './hooks.ts'
export {
  KINDS,
  RISKS,
  RepoCleanerError,
  judgedRemotes,
  landedFor,
  refOf,
  type Action,
  type Blocker,
  type BranchEvidence,
  type BranchRow,
  type Bucket,
  type Counts,
  type ErrorCode,
  type Kind,
  type LandedAgainst,
  type LandingEvidence,
  type PrEvidence,
  type PrFoundBy,
  type RemoteEvidence,
  type RemoteInfo,
  type RemoteRow,
  type RepoInfo,
  type RepoNote,
  type RepoSweep,
  type Reclaimable,
  type Risk,
  type Row,
  type RowId,
  type SubjectsLanded,
  type SubmoduleEvidence,
  type Sweep,
  type SweepProgress,
  type SweptWith,
  type Verdict,
  type WorktreeEvidence,
  type WorktreeRow,
} from './types.ts'
