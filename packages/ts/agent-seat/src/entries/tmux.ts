/**
 * `@osdlc/agent-seat/tmux`: tmux's argv builders and reply parsers, without the host.
 */

export {
  TMUX_SESSION_ID_OPTION,
  insideTmux,
  parseTmuxSessions,
  tmuxAttachArgv,
  tmuxCapturePaneArgv,
  tmuxCreateArgv,
  tmuxHasSessionArgv,
  tmuxIdSessionName,
  tmuxInterruptArgv,
  tmuxKillSessionArgv,
  tmuxListAllArgv,
  tmuxListSessionsArgv,
  tmuxLivePaneArgv,
  tmuxLoadBufferArgv,
  tmuxPaneArgv,
  tmuxPaneStatusArgv,
  tmuxPasteBufferArgv,
  tmuxRenameWindowArgv,
  tmuxRunSessionName,
  tmuxSendEnterArgv,
  tmuxSessionName,
  tmuxSwitchClientArgv,
} from '../hosts/tmux-argv.ts'
