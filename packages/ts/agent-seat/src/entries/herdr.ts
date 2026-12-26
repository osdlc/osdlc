/**
 * `@osdlc/agent-seat/herdr`: the herdr CLI's argv builders and reply parsers, without the host.
 */

export {
  herdrAgentPromptArgv,
  herdrErrorCode,
  herdrPaneCloseArgv,
  herdrPaneListArgv,
  herdrPaneReadArgv,
  herdrPaneRunArgv,
  herdrPanesAt,
  herdrPromptReceipt,
  herdrTabFocusArgv,
  herdrWorkspaceCreateArgv,
  herdrWorkspaceFocusArgv,
  parseHerdrPanes,
  parseHerdrRootPane,
  type HerdrPane,
} from '../hosts/herdr-argv.ts'
