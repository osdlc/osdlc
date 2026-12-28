/**
 * `@osdlc/pr-update`: survey and update out-of-date, stacked pull requests, as
 * a library. A host builds a `PrUpdateConfig` and a `Ports` and calls
 * `runSurvey` or `runUpdate` directly. The `pr-update` binary (`src/cli.ts`) is
 * one host, not a required layer in front of these. A host that keeps this
 * package's config blocks in its own file passes that file's
 * `{ name, envVar }` to `loadConfigLayers`.
 */

export {
  prUpdateConfigSchema,
  prUpdateStandaloneSchema,
  prUpdateSection,
  prUpdateStandaloneSection,
  DEFAULT_PR_UPDATE_CONFIG,
  type PrUpdateConfig,
  type PrUpdateStandaloneConfig,
} from './config.ts'
export {
  STANDALONE_SECTIONS,
  loadConfigLayers,
  standaloneConfig,
  type ConfigFileSpec,
  type LoadEnv,
  type StandaloneConfig,
} from './config-file.ts'
export { selectedCodeHostFor, type CodeHostTarget } from './code-host.ts'
export { EXIT_UNTRUSTED, projectSourcedCommands, untrustedMessage } from './trust.ts'
export { repairPrompt } from './repair/prompt.ts'
export {
  REPAIR_AGENTS,
  REPAIR_AGENT_SUMMARIES,
  REPAIR_KEY_VARS,
  agentRepair,
  planRepair,
  repairCallSpec,
  repairKeyRing,
  type AgentRepairOptions,
  type HeadlessRepairOptions,
  type CallAgent,
  type RepairAgent,
} from './repair/agents.ts'
export {
  commandRepair,
  standalonePorts,
  standaloneTargetHome,
  type StandalonePortsOptions,
  type StandaloneTargetHomeConfig,
  type StandaloneTargetHomeOptions,
} from './defaults.ts'
export type { CloneLookup, MissedCheckout } from './locate.ts'
export { detectVerifyCommand, NothingDetectedError, type DetectedVerify } from './detect.ts'
export { attemptFile, fileAttemptStore, listAttempts } from './update/attempts.ts'
export { refAttemptStore, type RefAttemptStore } from './update/ref-attempts.ts'
export { refBranchLease, defaultLeaseTtlSeconds } from './update/lease.ts'
export { attemptRef, DEFAULT_REF_PREFIX } from './update/ref-attempts.ts'
export { lockRef } from './update/lease.ts'
export { formatPreview, terminalConfirmPush } from './update/confirm.ts'
export type {
  AttemptKey,
  AttemptRecord,
  AttemptStore,
  BranchLease,
  CheckoutSource,
  ConfirmPush,
  FoundCheckout,
  Generator,
  Locate,
  LocateTarget,
  Ports,
  PushPreview,
  Repair,
  RepairKind,
  RepairRequest,
  RepairResult,
  RepairSessionMode,
  RunVerb,
  TargetCheckout,
  TrustTarget,
  TargetHome,
  UpdatePorts,
  VerifyVerbsRequest,
  VerifyWhich,
} from './ports.ts'

export {
  branchMatchesGlob,
  chooseStrategy,
  matchOverride,
  type Strategy,
  type StrategyDecision,
  type StrategySignals,
} from './strategy.ts'

export {
  measure,
  nearestBehindAncestor,
  num,
  parentEdges,
  parsePrKey,
  prKey,
  selectorLabel,
  renderSurveyText,
  repoFailuresOf,
  resolveTargets,
  runSurvey,
  statusFor,
  surveyRows,
  topoOrder,
  unpushedLocalWork,
  scopeToPrs,
  SCOPE_SHAPE,
  SurveyUsageError,
  row as surveyRowSchema,
  output as surveyOutputSchema,
  repoEntry as surveyRepoSchema,
  type ManagedClones,
  type RemovedTree,
  type MergePrediction,
  type PrSelector,
  type RepoTarget,
  type ResolveTargetsOptions,
  type SurveyArgs,
  type SurveyEnv,
  type SurveyReport,
  type SurveyRow,
  type SurveyStatus,
} from './survey.ts'

export {
  applyStrategyOverride,
  attemptKey,
  renderUpdateText,
  runUpdate,
  selectTargets,
  toResult,
  syncLocalCheckout,
  UpdateUsageError,
  wantsWrite,
  input as updateInputSchema,
  output as updateOutputSchema,
  result as updateResultSchema,
  type FailedAttemptPolicy,
  type LocalCheckout,
  type Selection,
  type SkippedPr,
  type UpdateArgs,
  type UpdateEnv,
  type UpdateOutput,
} from './update.ts'

export {
  describeOutcome,
  isStalePush,
  tally,
  updateAll,
  updateOne,
  WORK_BRANCH,
  scratchBranch,
  type Repaired,
  type UpdateOutcome,
  type UpdateResult,
  type UpdateSettings,
  type UpdateTarget,
} from './update/execute.ts'

export {
  generatorNames,
  isLockfile,
  matchRegenerate,
  planPaths,
  rebuildVerbs,
  unclaimed,
  type PathPlan,
  type RegenerateRule,
} from './update/resolvers.ts'
