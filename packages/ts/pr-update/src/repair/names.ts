/**
 * The headless agents `repair.agent` and `--repair-agent` choose from, and the
 * one line each gets in `update --help`.
 *
 * Kept free of imports so the config schema can name the choices without
 * loading the agent runner.
 */

export const REPAIR_AGENTS = ['claude', 'codex', 'cursor', 'pi'] as const

export type RepairAgent = (typeof REPAIR_AGENTS)[number]

/** The ways a repair agent runs; `repair.mode` in config.ts describes each. */
export const REPAIR_MODES = ['headless', 'interactive', 'terminal'] as const

export type RepairMode = (typeof REPAIR_MODES)[number]

/**
 * The agents a headless `on_rebase_conflict: handoff` can use: those that can be allowed single
 * git commands. cursor and pi run a repair with no shell, and codex's sandbox does not let a
 * command write to the git directory of a linked worktree, which is outside its folder.
 */
export const HANDOFF_AGENTS: readonly RepairAgent[] = ['claude']

/** One line per agent: what it is and the binary it runs. */
export const REPAIR_AGENT_SUMMARIES: Record<RepairAgent, string> = {
  claude: 'Claude Code (the `claude` CLI)',
  codex: 'OpenAI Codex (the `codex` CLI, `codex exec`)',
  cursor: 'Cursor (the `agent` CLI)',
  pi: 'the pi coding agent (the `pi` CLI)',
}
