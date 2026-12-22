/**
 * The `soft` table: the one place that says which verbs have a `git.soft.*`
 * form and what each falls back to.
 *
 * It is typed against both `Git` and `AsyncGit`. Adding a verb that returns
 * a list, a nullable or a boolean to either client is a compile error here
 * until it is added, so the two clients cannot have different `soft` methods.
 * A mutation that returns nothing has no soft form, and `configRemoveSection`
 * is left out by name. The four mutations here (`configUnsetAll`,
 * `worktreePrune`, `revertOnly`, `pushUpstream`) fold a failed write into the
 * value that means "nothing to do", so use `try` where that matters.
 */

import type { AsyncGit } from './async.ts'
import type { SoftTableFor } from './outcome.ts'
import type { Git } from './sync.ts'

export const SOFT_TABLE = {
  showAtRev: 'null',
  revParse: 'null',
  resolveRef: 'null',
  hasHistory: 'false',
  headRef: 'null',
  topLevel: 'null',
  gitCommonDir: 'null',
  gitDir: 'null',
  symbolicRef: 'null',
  mainCheckout: 'null',
  currentBranch: 'null',
  statusPorcelain: 'empty',
  statusEntries: 'empty',
  isDirty: 'false',
  hasStagedChanges: 'false',
  branches: 'empty',
  branchExists: 'false',
  worktrees: 'empty',
  mergeBase: 'null',
  logSubject: 'null',
  configGet: 'null',
  configGetAll: 'empty',
  configGetBool: 'null',
  objectExists: 'false',
  lsRemote: 'empty',
  lsFiles: 'empty',
  lsFilesTagged: 'empty',
  submodules: 'empty',
  refs: 'empty',
  forEachRef: 'empty',
  diffNameOnly: 'empty',
  diffNameStatus: 'empty',
  logLines: 'empty',
  lsTree: 'empty',
  diffTree: 'empty',
  diffTreeNumstat: 'empty',
  grep: 'empty',
  isAncestor: 'false',
  cherry: 'empty',
  remotes: 'empty',
  remoteGetUrl: 'null',
  remoteGetUrls: 'empty',
  remoteHead: 'null',
  remoteOwnerRepo: 'null',
  lsFilesUnmerged: 'empty',
  checkIgnoreVerbose: 'empty',
  checkAttr: 'empty',
  gitPaths: 'empty',
  commitPaths: 'empty',
  shortSha: 'null',
  logOneline: 'empty',
  fileBytesAt: 'null',
  revertOnly: 'null',
  upstreamOfHead: 'null',
  pushUpstream: 'null',
  worktreeIsHealthy: 'false',
  configUnsetAll: 'false',
  configGetRegexp: 'empty',
  reflog: 'empty',
  mergeBaseIndependent: 'empty',
  mergeBaseOctopus: 'null',
  remotesWithUrls: 'empty',
  worktreePrune: 'empty',
} as const satisfies SoftTableFor<Git> & SoftTableFor<AsyncGit>
