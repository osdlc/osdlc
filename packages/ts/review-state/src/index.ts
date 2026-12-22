/**
 * `@osdlc/review-state`: the per-PR review state that a reviewer and a responder share, kept on a
 * git ref, and the commands that post a review to a pull request.
 *
 * The state of PR `<n>` is one JSON file in the commit at `refs/pr-review/<n>` on a git remote.
 * Every write is a compare-and-swap push, so two sessions never overwrite each other. `main` is
 * the command line; the parsers and validators are the pure parts, for callers that build or
 * check the JSON themselves.
 */
export { main, usageFor, type CliDeps } from './cli.ts'
export {
  parseJsonArrays,
  parseReviewState,
  type RebuildInput,
  type RebuiltFinding,
  type RestReview,
  type RestReviewComment,
} from './parse.ts'
export {
  PostError,
  checkReviewPayload,
  comment,
  postReview,
  reply,
  resolveThread,
  type Posted,
  type ReviewPayload,
  type SelfPostSink,
} from './post.ts'
export {
  ANSWER_ACTIONS,
  SEVERITIES,
  diffFiles,
  parseItemIds,
  validateAnswers,
  validateFindings,
  type AnswerAction,
  type FindingSeverity,
  type TypedAnswer,
  type TypedFinding,
  type Validated,
} from './schema.ts'
export type { Claim, Finding, FindingStatus, ReviewState } from './store.ts'
