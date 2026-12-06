/**
 * Install a pinned coding-agent CLI (claude, codex or cursor) on Linux or
 * macOS: plan the steps with {@link planInstall}, run them with
 * {@link runPlan}, or do both with {@link installAgent}.
 */

export {
  CURSOR_CHECKSUMS,
  DEFAULT_VERSIONS,
  HARNESSES,
  isHarness,
  VERSION_PATTERNS,
  type Harness,
  type InstallArch,
  type InstallPlatform,
} from './harnesses.ts'
export { installAgent, runPlan, type InstallResult, type RunOptions } from './install.ts'
export {
  AgentInstallError,
  describeStep,
  planInstall,
  type AgentInstallErrorKind,
  type InstallOptions,
  type InstallPlan,
  type InstallStep,
} from './plan.ts'
