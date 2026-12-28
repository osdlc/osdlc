/**
 * `@osdlc/agent-seat/wezterm`: the WezTerm CLI's argv builders and reply parsers, without the host.
 */

export {
  parseSpawnedPane,
  parseWeztermList,
  parseWeztermRows,
  type WeztermPane,
  type WeztermRow,
  weztermActivateArgv,
  weztermCwdPath,
  weztermGetTextArgv,
  weztermKillPaneArgv,
  weztermListArgv,
  weztermSendTextArgv,
  weztermSpawnArgv,
} from '../hosts/wezterm-argv.ts'
