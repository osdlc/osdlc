/**
 * `@osdlc/config`: the reader of the osdlc config.
 *
 * `osdlc/project.yaml` says what a project is and how work is done in it.
 * {@link findProjectRoot} finds the project a folder belongs to, and
 * {@link loadProject} reads its file, merges one person's
 * `osdlc/.local/project.yaml` over it, checks it against the spec and gives a
 * {@link Project} in one shape. {@link toolFor} answers which tool does a
 * job, and {@link workflowPlan} what a workflow runs.
 *
 * `osdlc/portfolio.yaml` lists the repositories managed together.
 * {@link loadPortfolio} reads it and {@link resolvePortfolio} follows nested
 * portfolios, refusing a loop.
 *
 * {@link parseProject} and {@link parsePortfolio} check text with no disk, and
 * report every fault as a {@link ConfigProblem} whose `kind` is the same in
 * every implementation of the spec. {@link convertLegacy} turns an older
 * `sdlc.yaml` into a project file.
 *
 * The spec is `packages/conformance/config/SPEC.md` in osdlc/osdlc.
 */

export { PROBLEM_KINDS, ConfigProblemsError } from './problems.ts'
export type { Checked, ConfigProblem, ProblemKind } from './problems.ts'

export {
  ADDRESS_PATTERN,
  COMMAND_PATTERN,
  LOCAL_PROJECT_FILE,
  NAME,
  PROJECT_FILE,
  RECORD_KIND,
  REPOSITORY,
  TEXT_PATTERN,
  isRepository,
  projectPathProblem,
} from './names.ts'

export { STANDARD_JOBS, WORKFLOW_ROLES } from './jobs.ts'
export type { StandardJob } from './jobs.ts'

export {
  PROJECT_SECTIONS,
  dataSection,
  descriptionSection,
  linksSection,
  profilesSection,
  projectPath,
  slugSection,
  toolsSection,
  workflowsSection,
} from './sections.ts'

export {
  EXTENSION_PREFIX,
  SPEC_VERSION,
  checkProject,
  checkProjectWithPersonal,
  checkVersion,
  parseConfigText,
  parseProject,
  toolFor,
  workflowPlan,
} from './project.ts'
export type {
  CheckProjectOptions,
  CheckedProject,
  PlanStep,
  Project,
  ToolChoice,
  Workflow,
  WorkflowStep,
} from './project.ts'

export { PortfolioSchema, checkPortfolio, parsePortfolio, resolvePortfolio } from './portfolio.ts'
export type { Portfolio, PortfolioMember, PortfolioRepo } from './portfolio.ts'

export {
  CACHE_DIR,
  LOCAL_DIR,
  OSDLC_DIR,
  PORTFOLIO_FILE,
  PROJECT_FILE_ENV,
  SCAN_FILE,
  findProjectRoot,
  loadPortfolio,
  loadProject,
  resolveProjectPath,
  slugFromFolder,
} from './load.ts'
export type { LoadProjectOptions, LoadedProject } from './load.ts'

export { applyConversion, convertLegacy, planConversion } from './convert.ts'
export type {
  ConversionPlan,
  ConvertOptions,
  Converted,
  LegacyHome,
  NotCarried,
} from './convert.ts'

export { portfolioJsonSchema, projectJsonSchema } from './schemas.ts'

export { main } from './bin.ts'
