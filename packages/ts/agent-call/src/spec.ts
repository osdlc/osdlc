/**
 * The description of one headless agent call, the same for every agent.
 *
 * A spec says what you want: prompt, permission posture, context, output
 * shape and session behavior. It does not say how a particular CLI expresses
 * it. Each built-in adapter translates the spec into a command line on a
 * best-effort basis and records every approximation as a `CapabilityNote` (see
 * plan.ts). Custom and template adapters note `permissions.mode`,
 * `permissions.tools` and the fields they fold into the prompt, except
 * `context.text`. They do not note other fields that the `args` builder leaves
 * out.
 */

import type { EffortLevel } from './models.js'

/** Adapters shipped with this package. Custom adapters may use any name. */
export type AgentName =
  | 'claude'
  | 'codex'
  | 'antigravity'
  | 'opencode'
  | 'copilot'
  | 'pi'
  | 'qwen'
  | 'droid'
  | 'cursor'
  | 'deepseek'

/**
 * Permission posture, ordered from most to least restricted.
 *
 * - `read-only`  — the agent may read but not change anything.
 * - `default`    — the agent's own default posture.
 * - `edits`      — file edits are pre-approved. Shell and network still need
 *                  approval, which a headless run denies since nothing prompts.
 * - `full-auto`  — edits and workspace-scoped commands are pre-approved,
 *                  inside whatever sandbox the agent offers.
 * - `bypass`     — skip all approvals and sandboxing. Dangerous. Use it only
 *                  in an environment sandboxed from outside.
 */
export type PermissionMode = 'read-only' | 'default' | 'edits' | 'full-auto' | 'bypass'

/** Permission posture for a call: a mode, plus per-tool rules where the CLI has them. */
export interface PermissionSpec {
  mode?: PermissionMode | undefined
  /**
   * Tool patterns to pre-approve. Passed through verbatim where the agent
   * supports tool rules: claude's `--allowedTools "Bash(git *),Edit"`,
   * copilot's `--allow-tool` and qwen's `--allowed-tools`. pi and droid take
   * tool names. cursor gets claude-style names translated to its own rules. The
   * other built-in adapters record it as dropped. Each agent has its own tool
   * names.
   */
  allowTools?: string[] | undefined
  /** Tool patterns to deny. Passed through the same way as `allowTools`. */
  denyTools?: string[] | undefined
  /**
   * The exact set of built-in tools the agent has at all, so a tool outside
   * it is not offered to the model (unlike `allowTools`, which only
   * pre-approves). `[]` means no tools. Which agents support it: the
   * capability tables in README.md. It combines with `allowTools`, `denyTools` and `mode`: a tool they name
   * that is not in this set is still not offered. Each agent has its own tool names.
   */
  tools?: string[] | undefined
  /**
   * Hold a `read-only` call to a locked-down posture, for an agent that judges
   * text or a repository you do not trust. The agent has only the tools that
   * read files, and reads only the working directory and `context.dirs`. No
   * user, project or local settings, hooks, MCP servers, plugins, skills or
   * instruction files are loaded, and a call that would ask is denied.
   *
   * It is a security boundary, so it is never approximated. Planning throws
   * for an agent that cannot express it (only claude can), without
   * `mode: 'read-only'`, and for a field that would loosen it: `allowTools`, a
   * `tools` entry other than `Read`, `Grep` and `Glob`, `mcp.servers`,
   * `plugins`, `session.resume`, `session.continueLast` and `extraArgs`. It also
   * throws for a `context.files` entry outside `cwd` and `context.dirs`, which
   * the agent could not read.
   */
  locked?: boolean | undefined
}

/** What the agent should know about beyond the prompt: files, directories, free text. */
export interface ContextSpec {
  /**
   * Files the agent should consider. Attached with a flag where the CLI has
   * one (opencode `--file`). Otherwise a prompt preamble lists the paths, as
   * `@path` references for agents that read `@path` in the prompt.
   */
  files?: string[] | undefined
  /** Extra directories the agent may access (`--add-dir` or the agent's equivalent). */
  dirs?: string[] | undefined
  /** Free text prepended to the prompt on every agent. */
  text?: string | undefined
}

/** The shape of the CLI's output; see {@link OutputSpec.format}. */
export type OutputFormat = 'text' | 'json' | 'stream-json'

/** The output shape a call asks for: a format, and optionally a JSON Schema for the answer. */
export interface OutputSpec {
  /**
   * - `text`        — final answer as plain text.
   * - `json`        — one machine-readable envelope with metadata.
   * - `stream-json` — line-delimited JSON events as the run progresses.
   *
   * When omitted, adapters default to their richest aggregate format, so
   * usage, cost and session metadata can be captured. `AgentResult.text`
   * carries the final answer either way.
   */
  format?: OutputFormat | undefined
  /**
   * JSON Schema the final answer must satisfy. Passed with a flag where the
   * CLI has one (claude `--json-schema`, codex `--output-schema`). Otherwise
   * the prompt gets an instruction to respond only with matching JSON.
   * The parsed value goes in `AgentResult.structured`.
   */
  schema?: Record<string, unknown> | undefined
}

/** Session behaviour: pin an id, resume, continue the last session, or keep the run off disk. */
export interface SessionSpec {
  /** Pin the new session's id (claude, copilot, pi, qwen; droid and cursor approximate it). */
  id?: string | undefined
  /** Resume an existing session or thread by id. */
  resume?: string | undefined
  /** Resume the most recent session instead of naming one. */
  continueLast?: boolean | undefined
  /** Set false to keep the run off disk where supported. Defaults to the agent's own behavior. */
  persist?: boolean | undefined
}

/** MCP servers to expose to the agent for this call. */
export interface McpSpec {
  /**
   * MCP servers to expose to the agent, in the common `mcpServers` config
   * shape: name → `{command, args?, env?}` or `{url}`. Passed with a flag on
   * claude (`--mcp-config`), qwen and copilot (each from a temp file).
   * Written as `-c mcp_servers.*` overrides on codex and as a `--patch`
   * overlay on deepseek, and as a session-only `--plugin-dir` plugin on
   * cursor (approximated: user and project servers still load). The other
   * agents read MCP servers only from their config files, so it is dropped
   * there, with a note.
   */
  servers?: Record<string, Record<string, unknown>> | undefined
  /**
   * Use only these servers and ignore user and project config (claude and
   * qwen. copilot approximates it). It has no effect without `servers`.
   */
  strict?: boolean | undefined
}

/**
 * Plugins for this session only (claude. copilot and cursor load `dirs` only).
 * `dirs` load with `--plugin-dir`. `disable` lists installed plugin ids
 * (`name@marketplace`) to turn off through `--settings`.
 */
export interface PluginSpec {
  dirs: string[]
  disable: string[]
}

/** One agent call. Only `prompt` is required. */
export interface AgentCallSpec {
  prompt: string
  /** Concrete model id or alias for the target agent, passed through as given. */
  model?: string | undefined
  effort?: EffortLevel | undefined
  mcp?: McpSpec | undefined
  plugins?: PluginSpec | undefined
  /** Replace the agent's system prompt. See the README capability map for how each agent does it. */
  systemPrompt?: string | undefined
  /** Append to the agent's system prompt. See the README capability map for how each agent does it. */
  appendSystemPrompt?: string | undefined
  permissions?: PermissionSpec | undefined
  context?: ContextSpec | undefined
  output?: OutputSpec | undefined
  session?: SessionSpec | undefined
  /** Caps on how much work the agent may do in one call. */
  limits?:
    | {
        /**
         * Most agent turns for the call (claude `--max-turns`, qwen
         * `--max-session-turns`). The other built-in adapters have no turn
         * limit flag and record it as dropped.
         */
        maxTurns?: number | undefined
      }
    | undefined
  /** Hard dollar cap where supported (claude `--max-budget-usd`). */
  budgetUsd?: number | undefined
  /** Working directory for the agent process. */
  cwd?: string | undefined
  /** Extra environment variables for the agent process. */
  env?: Record<string, string> | undefined
  /**
   * Which of the parent's environment variables the agent process inherits.
   * `'all'` (the default) keeps every one. A list keeps only the named ones.
   * The list does not add the basics a CLI needs, so spread `BASELINE_ENV`
   * into it and add the agent's own key. An entry that ends in `*` keeps every
   * name that starts with what comes before it: `LC_*` keeps `LC_ALL` and
   * `LC_TIME`.
   *
   * The environment is built in this order, a later step winning: parent,
   * this filter, `unsetEnv`, `env`, then the variables the adapter sets for a
   * spec field, such as `OPENCODE_PERMISSION` for `permissions.mode` (copilot
   * adds its directory to a `COPILOT_CUSTOM_INSTRUCTIONS_DIRS` in `env`). A bare
   * binary name needs `PATH` in the result, or the call fails with
   * `spawn-failed`.
   */
  inheritEnv?: 'all' | readonly string[] | undefined
  /**
   * Names the agent process must not inherit, such as `GH_TOKEN` and
   * `GITHUB_TOKEN`. An entry that ends in `*` is a prefix, as in `inheritEnv`.
   * See `inheritEnv` for the order: an explicit `env` value can set a removed
   * name again.
   */
  unsetEnv?: readonly string[] | undefined
  /**
   * Kill the process after this long (SIGTERM, then SIGKILL after 5s). `0`, a
   * negative value, `NaN` and `Infinity` mean no timeout.
   */
  timeoutMs?: number | undefined
  /**
   * Cap each output stream, stdout and stderr, at this many bytes read. A
   * stream that passes it stops the process group as a timeout does (SIGTERM,
   * then SIGKILL after 5s), and the result is `ok: false` with reason
   * `output-limit`. The output read so far is kept in `raw`, cut to the cap on
   * a UTF-8 character boundary. The cap counts the bytes the agent wrote, not
   * the decoded text. Bytes that are not valid UTF-8 decode to U+FFFD, which
   * is 3 bytes, so a string can be longer than the cap in UTF-8. `Infinity`
   * means no cap, and a fraction rounds up. `0`, a negative value or `NaN`
   * makes `callAgent` reject with a `RangeError`, and a value that is not a
   * number with a `TypeError`.
   */
  maxOutputBytes?: number | undefined
  /** Appended verbatim to the end of the built argv. */
  extraArgs?: string[] | undefined
}
