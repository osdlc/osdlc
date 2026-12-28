/**
 * `@osdlc/agent-seat`: put an interactive coding-agent session in front of a
 * person, in the terminal app, multiplexer or editor they already use.
 *
 * A {@link Host} is one place a session can open: a terminal tab, a tmux
 * session, a WezTerm pane, a VS Code terminal. A host fulfils the contract in
 * parts (open a session, run a command, send text, find, focus, capture,
 * close); a caller asks for the part it needs with {@link requirePart} and gets
 * a {@link HostPartMissing} error when the host lacks it, never a silent
 * fallback to another host.
 *
 * A {@link Harness} is the agent CLI the session runs (claude, codex, ...).
 * Every host runs any harness through {@link harnessArgv}, so where a session
 * opens and which agent runs in it are independent choices.
 *
 * {@link hostRegistry} builds every built-in host. Hosts that remember panes or
 * read an IDE companion's registry keep their files under the caller's
 * `runtimeDir`.
 */

import type { HostRegistry } from './contract.ts'
import { makeCmuxHost } from './hosts/cmux.ts'
import { makeHerdrHost } from './hosts/herdr.ts'
import { makeHerdrAppHost } from './hosts/herdr-app.ts'
import { makeJetbrainsHost, type JetbrainsSettings } from './hosts/jetbrains.ts'
import { makeOrcaHost } from './hosts/orca.ts'
import { makeOttyHost } from './hosts/otty.ts'
import { terminalHost } from './hosts/terminal.ts'
import { windowHost } from './hosts/window.ts'
import { makeTmuxHost } from './hosts/tmux.ts'
import { makeVscodeHost } from './hosts/vscode.ts'
import { makeWeztermHost } from './hosts/wezterm.ts'

export {
  HOST_NAMES,
  HostNameSchema,
  HostPartMissing,
  WAIT_TIMEOUT_EXIT,
  checkFocus,
  focusParts,
  notFocused,
  hostCanWait,
  onPath,
  requirePart,
  supportsPlatform,
  tryFocus,
  type CommandRequest,
  type FindQuery,
  type FocusFailure,
  type FocusFailureKind,
  type FocusResult,
  type FoundSession,
  type HarnessProcess,
  type Host,
  type HostName,
  type HostPart,
  type HostParts,
  type HostRegistry,
  type OpenedWorkspace,
  type OpenWorkspaceQuery,
  type SendReceipt,
  type SendRequest,
  type SessionListing,
  type SessionProgress,
  type SessionRequest,
  type WaitRequest,
} from './contract.ts'
export {
  listHarnessProcesses,
  listHarnessProcessesAsync,
  type AsyncListHarnessProcessesOptions,
  type HarnessProcessListing,
  type ListHarnessProcessesOptions,
} from './processes.ts'
export {
  CLAUDE_HOOK_EVENTS,
  ClaudeSessionFlagsSchema,
  HarnessSchema,
  claudeHookSettings,
  claudeResumeArgv,
  claudeSessionArgv,
  codexSessionsDir,
  findCodexSessionId,
  harnessArgv,
  harnessAvailable,
  harnessNativeSend,
  hasInteractiveArgv,
  parseRolloutMeta,
  walkRolloutFiles,
  wrapperSession,
  type ClaudeLaunchFlags,
  type ClaudeSessionFlags,
  type Harness,
  type NativeSendResult,
} from './harness.ts'
export { SESSION_ID_ENV, commandArgv, commandLine, envPrefixLine, withEnv } from './command-line.ts'
export { harnessOrNull } from './harness-id.ts'
export { ensureWorkspace } from './open-workspace.ts'
export {
  cmuxCloseArgv,
  cmuxCreateArgv,
  cmuxFocusArgv,
  cmuxReadScreenArgv,
  cmuxSendArgv,
  cmuxSendEnterArgv,
  cmuxSessionsArgv,
  cmuxSetProgressArgv,
  cmuxWorkspaceListArgv,
  makeCmuxHost,
} from './hosts/cmux.ts'
export {
  herdrAgentPromptArgv,
  herdrPaneCloseArgv,
  herdrPaneListArgv,
  herdrPaneReadArgv,
  herdrPaneRunArgv,
  herdrTabFocusArgv,
  herdrWorkspaceCreateArgv,
  herdrWorkspaceFocusArgv,
  makeHerdrHost,
} from './hosts/herdr.ts'
export {
  HC_SESSION_LABEL,
  hcConnectArgv,
  hcCoreState,
  hcInterruptArgv,
  hcKillArgv,
  hcListRequest,
  hcReadArgv,
  hcRmArgv,
  hcRunArgv,
  hcSendArgv,
  hcSpaceId,
  herdrAppDoArgv,
  herdrAppLsArgv,
  makeHerdrAppHost,
  type HcCoreState,
} from './hosts/herdr-app.ts'
export type { JsonValue } from './json.ts'
export { JETBRAINS_PROTOCOL, makeJetbrainsHost, type JetbrainsSettings } from './hosts/jetbrains.ts'
export {
  ORCA_BUNDLED_CLI,
  makeOrcaHost,
  orcaCloseArgv,
  orcaCreateArgv,
  orcaFindArgv,
  orcaInterruptArgv,
  orcaListArgv,
  orcaRenameArgv,
  orcaSendArgv,
  orcaSwitchArgv,
  type OrcaCreateRequest,
} from './hosts/orca.ts'
export {
  makeOttyHost,
  ottyCaptureArgv,
  ottyCloseArgv,
  ottyCreateArgv,
  ottyFocusArgv,
  ottyListArgv,
  ottySendArgv,
} from './hosts/otty.ts'
export { hostRegistryDir, type HostStateOptions } from './hosts/registry.ts'
export { makeTerminalHost, terminalHost } from './hosts/terminal.ts'
export {
  makeTerminalAppOpener,
  makeWindowHost,
  terminalAppArgv,
  windowHost,
  windowShellCommand,
  type WindowOpener,
} from './hosts/window.ts'
export {
  insideTmux,
  makeTmuxHost,
  tmuxAttachArgv,
  tmuxCapturePaneArgv,
  tmuxCreateArgv,
  tmuxHasSessionArgv,
  tmuxInterruptArgv,
  tmuxKillSessionArgv,
  tmuxListAllArgv,
  tmuxLivePaneArgv,
  tmuxPaneArgv,
  tmuxListSessionsArgv,
  tmuxLoadBufferArgv,
  tmuxPaneStatusArgv,
  tmuxPasteBufferArgv,
  tmuxRenameWindowArgv,
  tmuxSendEnterArgv,
  tmuxIdSessionName,
  tmuxRunSessionName,
  tmuxSessionName,
  tmuxSwitchClientArgv,
} from './hosts/tmux.ts'
export { makeVscodeHost } from './hosts/vscode.ts'
export {
  liveWindows,
  subprocessTransport,
  type VscodeReply,
  type VscodeTransport,
  type VscodeWindow,
} from './hosts/vscode-client.ts'
export {
  makeWeztermHost,
  weztermActivateArgv,
  weztermGetTextArgv,
  weztermKillPaneArgv,
  weztermListArgv,
  weztermSendTextArgv,
  weztermSpawnArgv,
} from './hosts/wezterm.ts'

/** What {@link hostRegistry} needs. */
export interface HostRegistryOptions {
  /**
   * The caller's runtime directory. Hosts that keep state use
   * `<runtimeDir>/hosts/<name>`; the VS Code and JetBrains companions register
   * there too, so they must be given the same directory.
   */
  runtimeDir: string
  /** Lets Orca register this repository when it does not know the worktree. */
  repoRoot?: string | undefined
  /** Which JetBrains IDEs may host a session; none means any. */
  jetbrains?: JetbrainsSettings | undefined
}

/**
 * Every built-in host, by name. Each one is a wrapper: it opens a terminal or
 * workspace and runs whichever harness the request names, so none hardcodes an
 * agent CLI. A consumer that wants a fake builds its own `HostRegistry`.
 */
export function hostRegistry(opts: HostRegistryOptions): HostRegistry {
  const { runtimeDir } = opts
  return {
    terminal: terminalHost,
    orca: makeOrcaHost({ repoRoot: opts.repoRoot, runtimeDir }),
    cmux: makeCmuxHost({}),
    tmux: makeTmuxHost({}),
    herdr: makeHerdrHost({ runtimeDir }),
    'herdr-app': makeHerdrAppHost(),
    otty: makeOttyHost(),
    wezterm: makeWeztermHost({ runtimeDir }),
    vscode: makeVscodeHost({ runtimeDir }),
    jetbrains: makeJetbrainsHost({ runtimeDir, settings: opts.jetbrains }),
    window: windowHost,
  }
}
