/**
 * `@osdlc/typed-gh`: a typed GitHub client for TypeScript, over the `gh`
 * CLI. The GitHub-side companion of `@osdlc/typed-git`.
 *
 * It has three parts:
 *
 *   - A model. `PullRequest`, `Review`, `CheckRun` and their enums, so a
 *     caller does not read `payload["mergeable"] as string | undefined`. Every
 *     field always has a value. A field the query did not ask for gets its
 *     "not known" value, because absent and unknowable are the same answer.
 *   - Argv builders and parsers with no side effects. The verb table and
 *     `parse.ts` never start a process, so code that runs many calls at once
 *     can run them through its own runner and reuse the parsing.
 *   - A client. `Gh` has the same three call styles as `Git`. The method that
 *     throws returns a value or throws a `FailureError` carrying the
 *     classified `GhFailure`. `gh.try.*` returns a `Result<T, GhFailure>`.
 *     `gh.soft.*` returns `null` for a failed query. `raw` runs any `gh` call.
 *
 * Authentication is `gh`'s. No token is read, stored, or forwarded.
 */

export {
  AsyncGh,
  type AsyncCallOptions,
  type AsyncGhOptions,
  type AsyncGhRepoOptions,
} from './async.ts'

export { classifyGhFailure, type GhFailure, type GhFailureKind } from './failure.ts'

export { type Soft, type TriedAsync, type TriedSync } from './doors.ts'

export { runVerb, runVerbAsync, type RunVerbAsyncOptions, type RunVerbOptions } from './run.ts'

export {
  Gh,
  defaultRunnerFactory,
  type GhOptions,
  type GhRepoOptions,
  type RunnerFactory,
} from './sync.ts'

export {
  api,
  authStatus,
  editPr,
  editPrBody,
  fromTarget,
  graphql,
  createReview,
  installed,
  isSteps,
  issueList,
  issueView,
  nodesAt,
  pickPrForBranch,
  prBody,
  prComment,
  issueCommentEdit,
  prActivity,
  prDiff,
  prReviewThreads,
  raw,
  rawChecked,
  setIssueLabel,
  NO_COLOUR_ENV,
  PR_LIST_FIELDS,
  PR_REF_FIELDS,
  PR_VIEW_FIELDS,
  REPO_FIELDS,
  SEARCH_PR_FIELDS,
  type ApiOptions,
  type ApiResponse,
  type AuthStatus,
  type CreateReviewOptions,
  type FromTarget,
  type GhTarget,
  type GraphqlError,
  type GraphqlOptions,
  type GraphqlPage,
  type GraphqlPartialOptions,
  type GraphqlVariable,
  type GhVerb,
  type GhSteps,
  type GhCall,
  type IssueListOptions,
  type ListResult,
  type PartialNodes,
  type PrActivityOptions,
  type PrListOptions,
  type RepoListOptions,
  type ReviewComment,
  type ReviewThread,
  type SearchPrsOptions,
} from './verbs.ts'

export { openPrsForBranch, prList, prView, PR_FIELDS } from './pr-reads.ts'

export {
  createPr,
  prMerge,
  prSetDraft,
  prUpdateBranch,
  type CreatePrOptions,
  type PrMergeMethod,
} from './pr-writes.ts'

export {
  createLabel,
  editLabel,
  labelList,
  repoList,
  repoView,
  searchPrs,
  type CreateLabelOptions,
} from './repo-reads.ts'

export { anyCheckFailed, normalizeAuthorLogin, parsePullRequest } from './parse.ts'

export { parseJsonPages } from './pages.ts'

export {
  ownerRepoSlug,
  parseOwnerRepo,
  parsePrRef,
  parsePrUrl,
  type PrRef,
  type PullRequestRef,
} from './repo.ts'

export type {
  Actor,
  CheckConclusion,
  CheckRun,
  Comment,
  IssueRow,
  Label,
  MergeableState,
  MergeStateStatus,
  OwnerRepo,
  PullRequest,
  PrActivityItem,
  PrActivityKind,
  PrSearchHit,
  PullRequestState,
  Repository,
  RepositoryVisibility,
  Review,
  ReviewDecision,
  ReviewState,
} from './types.ts'

// command-seam's error and runner types appear in this package's signatures, so
// they are re-exported. Its functions are not: import them from
// `@osdlc/command-seam`.
export {
  CommandFailed,
  type AsyncCommandRunner,
  type CommandResult,
  type CommandRunner,
  type CommandRunOptions,
} from '@osdlc/command-seam'
