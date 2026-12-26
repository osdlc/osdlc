/**
 * Where each harness keeps its files: the location table, as data.
 *
 * Each harness has named base folders (`config`, `managed`, `data`, …), each
 * with an optional environment override, and a list of paths built on those
 * bases. The providers resolve their paths from this table, so the table is
 * what `detect()` actually reads. Session and transcript folders appear here as
 * paths only; nothing in this package reads them.
 *
 * Templates:
 *   - `~` is the home directory;
 *   - `{project}` is the project root;
 *   - `{system}` is the file-system root (`/`, or the system drive on Windows);
 *   - `{<base>}` is another base of the same harness.
 *
 * An override names an environment variable; the first one that holds an
 * absolute path wins, with its `suffix` joined on. An empty or relative value
 * counts as unset: resolved against the current folder, which can be the
 * project, it would read the project's files as the harness's own.
 *
 * Vendor facts here come from each harness's public documentation (see the
 * README). They change; a wrong entry is a bug in this table, not in a provider.
 *
 * Facts the harness knowledge file states at moderate strength or better are read
 * from it; the rest are constants here, asserted against it by the tests.
 * Runtime-agnostic: `node:path` only.
 */

import { fact } from '@osdlc/harness-knowledge'
import { join, posix, win32 } from 'node:path'

import type { BuiltinHarnessId } from './harnesses.ts'

/**
 * The settings scopes, in Claude Code's terms. Other harnesses use the subset they have.
 *
 * @experimental
 */
export const SCOPES = ['managed', 'user', 'project', 'local'] as const

/**
 * A settings scope.
 *
 * @experimental
 */
export type Scope = (typeof SCOPES)[number]

/**
 * What a location holds.
 *
 * @experimental
 */
export type LocationRole =
  | 'settings'
  | 'config'
  | 'mcp'
  | 'hooks'
  | 'skills'
  | 'commands'
  | 'agents'
  | 'instructions'
  | 'credentials'
  | 'global-state'
  | 'plugins'
  | 'plugin-registry'
  | 'marketplace-registry'
  | 'sessions'
  | 'transcripts'

/**
 * An environment variable that overrides a path.
 *
 * @experimental
 */
export interface EnvOverride {
  name: string
  /** Joined onto the variable's value (`XDG_CONFIG_HOME` + `opencode`). */
  suffix?: string
}

/**
 * A per-platform template, for system paths that differ by OS.
 *
 * @experimental
 */
export type PlatformTemplate = Readonly<Partial<Record<'darwin' | 'linux' | 'win32', string>>>

/**
 * A named base folder.
 *
 * @experimental
 */
export interface BaseDir {
  /** Overrides, in order. */
  env: readonly EnvOverride[]
  /** The template used when no override is set. Linux's applies to any platform not listed. */
  default: string | PlatformTemplate
}

/**
 * One file or folder a harness reads.
 *
 * @experimental
 */
export interface LocationPath {
  role: LocationRole
  scope: Scope
  kind: 'file' | 'dir'
  /** Template; see the module doc. */
  path: string
  /** Overrides for this path alone, tried before the template. */
  env?: readonly EnvOverride[]
}

/**
 * How a running harness shows in the machine's process table.
 *
 * @experimental
 */
export interface ProcessSigns {
  /** The basename of the process's first argument, one per command name the harness is started by. */
  names: readonly string[]
  /**
   * A part of an argument, the process's own path included, that must also be there, for a
   * name another program could carry (Cursor's `agent`).
   */
  marker?: string
  /**
   * First arguments, after the name, of processes that carry the name and are not a session:
   * a background server (`codex app-server`) or a subcommand that manages the installation
   * (`claude mcp`).
   */
  helperArgs?: readonly string[]
}

/**
 * A JSON file a harness keeps for each of its running processes, naming the session the
 * process has open. `processRecordPath` resolves it.
 *
 * @experimental
 */
export interface ProcessRecord {
  /** Template; see the module doc. `{pid}` stands for the process id. */
  path: string
  /** The key that holds the harness's own session id. */
  idField: string
  /** The key that holds the id of the process that wrote the file. */
  pidField: string
  /** The key that holds when the record began, in milliseconds since the epoch. */
  startedField: string
}

/**
 * Everything this package knows about where one harness lives.
 *
 * @experimental
 */
export interface HarnessLocations {
  label: string
  /** The CLI binary looked for on `PATH`. */
  binary: string
  /**
   * How its running process is recognised, or `null` when no running process of this
   * harness has been looked at. `harnessOfCommand` reads it.
   */
  process: ProcessSigns | null
  /** The file it keeps per running process, when it keeps one. */
  processRecord?: ProcessRecord
  /** App bundles whose presence counts as an install (macOS). Templates. */
  appBundles: readonly string[]
  /** Environment variables whose presence says a process runs inside this harness. */
  currentEnv: readonly string[]
  /**
   * Variables that suggest this harness but may also be set outside it (an
   * editor terminal). `current()` reads them only after every `currentEnv` and
   * `AI_AGENT`.
   */
  weakEnv: readonly string[]
  bases: Readonly<Record<string, BaseDir>>
  paths: readonly LocationPath[]
}

const p = (
  role: LocationRole,
  scope: Scope,
  kind: 'file' | 'dir',
  path: string,
  env?: readonly EnvOverride[],
): LocationPath => (env ? { role, scope, kind, path, env } : { role, scope, kind, path })

/**
 * A user-scope skills folder the knowledge file states for `harness`, as a `~/` template, or
 * `fallback` when the file has no moderate-strength value listing one under `~/.agents/`.
 */
function knownAgentsSkillsDir(harness: string, fallback: string): string {
  const dirs = fact(harness, 'skills/user-dirs')?.['dirs']
  const found = Array.isArray(dirs)
    ? dirs.find((d): d is string => typeof d === 'string' && d.startsWith('~/.agents/'))
    : undefined
  return found ?? fallback
}

// knowledge: codex's `~/.agents/skills` is read from skills/user-dirs. Every other constant
// below (binary, process signs, detection variables, config folder variables, skills folders) is asserted
// against the file in tests/knowledge-facts.test.ts, which also pins the stated folders the
// table leaves out (cursor and pi `~/.agents/skills`, antigravity `~/.gemini/skills`) and
// the values the file holds only weakly or disputed.

/**
 * The location table. Entries are added as harnesses change.
 * For opencode, pi, Antigravity and Grok Build, `detect()` reads only the base folders and
 * sign-in files; their other paths are listed here but not read yet.
 *
 * @experimental
 */
export const LOCATIONS: Readonly<Record<BuiltinHarnessId, HarnessLocations>> = {
  claude: {
    label: 'Claude Code',
    binary: 'claude',
    // Every subcommand `claude --help` lists: none opens a session of its own.
    process: {
      names: ['claude'],
      helperArgs: [
        'agents',
        'attach',
        'auth',
        'auto-mode',
        'doctor',
        'gateway',
        'import',
        'install',
        'logs',
        'mcp',
        'plugin',
        'plugins',
        'purge',
        'respawn',
        'rm',
        'setup-token',
        'stop',
        'kill',
        'ultrareview',
        'update',
        'upgrade',
      ],
    },
    processRecord: {
      path: '{config}/sessions/{pid}.json',
      idField: 'sessionId',
      pidField: 'pid',
      startedField: 'startedAt',
    },
    appBundles: [],
    currentEnv: ['CLAUDECODE'],
    weakEnv: [],
    bases: {
      config: { env: [{ name: 'CLAUDE_CONFIG_DIR' }], default: '~/.claude' },
      managed: {
        env: [],
        default: {
          darwin: '{system}/Library/Application Support/ClaudeCode',
          linux: '{system}/etc/claude-code',
          win32: '{system}/Program Files/ClaudeCode',
        },
      },
    },
    paths: [
      p('settings', 'managed', 'file', '{managed}/managed-settings.json'),
      p('settings', 'user', 'file', '{config}/settings.json'),
      p('settings', 'project', 'file', '{project}/.claude/settings.json'),
      p('settings', 'local', 'file', '{project}/.claude/settings.local.json'),
      // `~/.claude.json` moves into the config folder when CLAUDE_CONFIG_DIR is set.
      p('global-state', 'user', 'file', '~/.claude.json', [
        { name: 'CLAUDE_CONFIG_DIR', suffix: '.claude.json' },
      ]),
      p('mcp', 'managed', 'file', '{managed}/managed-mcp.json'),
      // User-scope servers are the top-level `mcpServers` of the global state file.
      p('mcp', 'user', 'file', '~/.claude.json', [
        { name: 'CLAUDE_CONFIG_DIR', suffix: '.claude.json' },
      ]),
      p('mcp', 'project', 'file', '{project}/.mcp.json'),
      // Local-scope servers are `projects[<root>].mcpServers` of the same file.
      p('mcp', 'local', 'file', '~/.claude.json', [
        { name: 'CLAUDE_CONFIG_DIR', suffix: '.claude.json' },
      ]),
      p('skills', 'user', 'dir', '{config}/skills'),
      p('skills', 'project', 'dir', '{project}/.claude/skills'),
      p('commands', 'user', 'dir', '{config}/commands'),
      p('commands', 'project', 'dir', '{project}/.claude/commands'),
      p('agents', 'user', 'dir', '{config}/agents'),
      p('agents', 'project', 'dir', '{project}/.claude/agents'),
      p('instructions', 'managed', 'file', '{managed}/CLAUDE.md'),
      p('instructions', 'user', 'file', '{config}/CLAUDE.md'),
      p('instructions', 'user', 'dir', '{config}/rules'),
      p('instructions', 'project', 'file', '{project}/CLAUDE.md'),
      p('instructions', 'project', 'file', '{project}/.claude/CLAUDE.md'),
      p('instructions', 'project', 'dir', '{project}/.claude/rules'),
      p('instructions', 'local', 'file', '{project}/CLAUDE.local.md'),
      p('credentials', 'user', 'file', '{config}/.credentials.json'),
      p('plugins', 'user', 'dir', '{config}/plugins'),
      p('plugin-registry', 'user', 'file', '{config}/plugins/installed_plugins.json'),
      p('marketplace-registry', 'user', 'file', '{config}/plugins/known_marketplaces.json'),
      p('sessions', 'user', 'dir', '{config}/sessions'),
      p('transcripts', 'user', 'dir', '{config}/projects'),
    ],
  },
  codex: {
    label: 'Codex',
    binary: 'codex',
    // The subcommands that run no session. `exec`, `review`, `resume` and `fork` do run one.
    process: {
      names: ['codex'],
      helperArgs: [
        'app-server',
        'login',
        'logout',
        'mcp',
        'plugin',
        'remote-control',
        'app',
        'completion',
        'update',
        'doctor',
        'sandbox',
        'debug',
        'apply',
        'a',
        'queue',
        'archive',
        'delete',
        'migrate-rollouts',
        'migrate-nfs-db',
        'unarchive',
        'cloud',
        'exec-server',
        'features',
        'help',
      ],
    },
    appBundles: [],
    currentEnv: ['CODEX_THREAD_ID', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED'],
    weakEnv: [],
    bases: {
      config: { env: [{ name: 'CODEX_HOME' }], default: '~/.codex' },
    },
    paths: [
      p('config', 'user', 'file', '{config}/config.toml'),
      p('config', 'project', 'file', '{project}/.codex/config.toml'),
      p('mcp', 'user', 'file', '{config}/config.toml'),
      p('mcp', 'project', 'file', '{project}/.codex/config.toml'),
      p('hooks', 'user', 'file', '{config}/hooks.json'),
      p('hooks', 'project', 'file', '{project}/.codex/hooks.json'),
      // `~/.codex/skills` is the older folder; `~/.agents/skills` replaced it.
      p('skills', 'user', 'dir', '{config}/skills'),
      p('skills', 'user', 'dir', knownAgentsSkillsDir('codex', '~/.agents/skills')),
      p('skills', 'project', 'dir', '{project}/.agents/skills'),
      p('skills', 'project', 'dir', '{project}/.codex/skills'),
      p('instructions', 'user', 'file', '{config}/AGENTS.md'),
      p('instructions', 'user', 'file', '{config}/AGENTS.override.md'),
      p('instructions', 'project', 'file', '{project}/AGENTS.md'),
      p('instructions', 'project', 'file', '{project}/AGENTS.override.md'),
      p('credentials', 'user', 'file', '{config}/auth.json'),
      p('sessions', 'user', 'dir', '{config}/sessions'),
    ],
  },
  cursor: {
    label: 'Cursor',
    binary: 'cursor-agent',
    // Started as `agent` or `cursor-agent`; a node process whose last argument is the
    // installed version's index.js.
    process: { names: ['agent', 'cursor-agent'], marker: '/cursor-agent/versions/' },
    appBundles: ['{system}/Applications/Cursor.app', '~/Applications/Cursor.app'],
    currentEnv: ['CURSOR_AGENT'],
    // Also set in Cursor's editor terminal, where no agent may be running.
    weakEnv: ['CURSOR_TRACE_ID'],
    bases: {
      config: { env: [], default: '~/.cursor' },
    },
    paths: [
      p('config', 'user', 'file', '{config}/cli-config.json'),
      p('mcp', 'user', 'file', '{config}/mcp.json'),
      p('mcp', 'project', 'file', '{project}/.cursor/mcp.json'),
      p('hooks', 'user', 'file', '{config}/hooks.json'),
      p('hooks', 'project', 'file', '{project}/.cursor/hooks.json'),
      p('skills', 'user', 'dir', '{config}/skills'),
      p('skills', 'project', 'dir', '{project}/.cursor/skills'),
      p('instructions', 'project', 'file', '{project}/AGENTS.md'),
      p('instructions', 'project', 'file', '{project}/.cursorrules'),
      p('instructions', 'project', 'dir', '{project}/.cursor/rules'),
    ],
  },
  opencode: {
    label: 'OpenCode',
    binary: 'opencode',
    // The default, `attach`, `run` and `pr` open a session; these do not.
    process: {
      names: ['opencode'],
      helperArgs: [
        'completion',
        'acp',
        'mcp',
        'debug',
        'providers',
        'auth',
        'agent',
        'upgrade',
        'uninstall',
        'serve',
        'web',
        'models',
        'stats',
        'export',
        'import',
        'github',
        'session',
        'plugin',
        'plug',
        'db',
      ],
    },
    appBundles: [],
    currentEnv: ['OPENCODE'],
    weakEnv: [],
    bases: {
      config: {
        env: [{ name: 'XDG_CONFIG_HOME', suffix: 'opencode' }],
        default: '~/.config/opencode',
      },
      data: {
        env: [{ name: 'XDG_DATA_HOME', suffix: 'opencode' }],
        default: '~/.local/share/opencode',
      },
    },
    paths: [
      p('config', 'user', 'file', '{config}/opencode.json'),
      p('config', 'project', 'file', '{project}/opencode.json'),
      p('instructions', 'user', 'file', '{config}/AGENTS.md'),
      p('instructions', 'project', 'file', '{project}/AGENTS.md'),
      p('credentials', 'user', 'file', '{data}/auth.json'),
      p('sessions', 'user', 'dir', '{data}/storage'),
    ],
  },
  pi: {
    label: 'pi',
    binary: 'pi',
    process: {
      names: ['pi'],
      helperArgs: ['install', 'remove', 'uninstall', 'update', 'list', 'config', 'auth', 'mcp'],
    },
    appBundles: [],
    currentEnv: ['PI_CODING_AGENT'],
    weakEnv: [],
    bases: {
      config: { env: [{ name: 'PI_CODING_AGENT_DIR' }], default: '~/.pi/agent' },
    },
    paths: [
      p('settings', 'user', 'file', '{config}/settings.json'),
      p('settings', 'project', 'file', '{project}/.pi/settings.json'),
      p('skills', 'user', 'dir', '{config}/skills'),
      p('skills', 'project', 'dir', '{project}/.pi/skills'),
      p('instructions', 'project', 'file', '{project}/AGENTS.md'),
      p('credentials', 'user', 'file', '{config}/auth.json'),
      p('sessions', 'user', 'dir', '{config}/sessions', [{ name: 'PI_CODING_AGENT_SESSION_DIR' }]),
    ],
  },
  antigravity: {
    label: 'Antigravity',
    binary: 'agy',
    process: null,
    appBundles: ['{system}/Applications/Antigravity.app', '~/Applications/Antigravity.app'],
    currentEnv: [],
    weakEnv: [],
    bases: {
      config: { env: [], default: '~/.gemini/antigravity-cli' },
    },
    paths: [
      p('skills', 'user', 'dir', '{config}/skills'),
      p('skills', 'project', 'dir', '{project}/.agents/skills'),
      p('mcp', 'user', 'file', '~/.gemini/config/mcp_config.json'),
      p('mcp', 'project', 'file', '{project}/.agents/mcp_config.json'),
    ],
  },
  grok: {
    label: 'Grok Build',
    binary: 'grok',
    // Every subcommand `grok help` lists but `dashboard`, which opens the interactive screen.
    process: {
      names: ['grok'],
      helperArgs: [
        'agent',
        'clone',
        'completions',
        'doctor',
        'du',
        'disk-usage',
        'export',
        'help',
        'inspect',
        'leader',
        'login',
        'logout',
        'mcp',
        'memory',
        'models',
        'plugin',
        'sessions',
        'setup',
        'trace',
        'update',
        'usage',
        'version',
        'v',
        'worker',
        'worktree',
        'wrap',
      ],
    },
    appBundles: [],
    currentEnv: ['GROK_SESSION_ID'],
    weakEnv: [],
    bases: {
      config: { env: [{ name: 'GROK_HOME' }], default: '~/.grok' },
    },
    paths: [
      p('config', 'user', 'file', '{config}/config.toml'),
      p('config', 'project', 'file', '{project}/.grok/config.toml'),
      p('mcp', 'user', 'file', '{config}/config.toml'),
      p('mcp', 'project', 'file', '{project}/.grok/config.toml'),
      p('hooks', 'project', 'dir', '{project}/.grok/hooks'),
      p('skills', 'user', 'dir', '{config}/skills'),
      p('skills', 'user', 'dir', '~/.claude/skills'),
      p('skills', 'project', 'dir', '{project}/.grok/skills'),
      p('skills', 'project', 'dir', '{project}/.agents/skills'),
      p('skills', 'project', 'dir', '{project}/.claude/skills'),
      p('instructions', 'user', 'dir', '{config}/rules'),
      p('instructions', 'project', 'file', '{project}/AGENTS.md'),
      p('instructions', 'project', 'file', '{project}/CLAUDE.md'),
      p('instructions', 'project', 'dir', '{project}/.grok/rules'),
      p('credentials', 'user', 'file', '{config}/auth.json'),
      p('sessions', 'user', 'dir', '{config}/sessions'),
    ],
  },
}

/**
 * What a template is resolved against.
 *
 * @experimental
 */
export interface LocationContext {
  /** Home directory; `null` makes every home-based path unresolvable. */
  home: string | null
  env: Readonly<Record<string, string | undefined>>
  /** Default `process.platform`. */
  platform?: NodeJS.Platform | undefined
  /** The file-system root for `{system}`. Default `/`, or the system drive on Windows. */
  systemRoot?: string | undefined
  /** The project root for `{project}`; `null` or absent makes project paths unresolvable. */
  projectRoot?: string | null | undefined
}

/**
 * A base folder, resolved.
 *
 * @experimental
 */
export interface ResolvedDir {
  name: string
  /** Absolute path, or `null` when it rests on something unknown (a `null` home). */
  path: string | null
  /** The variable that set it, or `null` for the default. */
  envVar: string | null
}

/**
 * A location, resolved.
 *
 * @experimental
 */
export interface ResolvedLocation extends LocationPath {
  resolved: string | null
  envVar: string | null
}

/**
 * The default `{system}` root for `platform`.
 *
 * @experimental
 */
export function defaultSystemRoot(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
): string {
  return platform === 'win32' ? `${env['SystemDrive'] ?? 'C:'}\\` : '/'
}

function fromEnv(
  overrides: readonly EnvOverride[],
  ctx: LocationContext,
): { path: string; envVar: string } | null {
  const platform = ctx.platform ?? process.platform
  const isAbsolute = platform === 'win32' ? win32.isAbsolute : posix.isAbsolute
  for (const o of overrides) {
    const value = ctx.env[o.name]
    if (value === undefined || !isAbsolute(value)) continue
    return { path: o.suffix ? join(value, o.suffix) : value, envVar: o.name }
  }
  return null
}

function expand(
  harness: BuiltinHarnessId | null,
  template: string,
  ctx: LocationContext,
  seen: ReadonlySet<string>,
): string | null {
  const m = /^(~|\{([a-z-]+)\})(\/.*)?$/.exec(template)
  if (!m) return template
  const rest = (m[3] ?? '').replace(/^\//, '')
  let root: string | null
  if (m[1] === '~') root = ctx.home
  else if (m[2] === 'project') root = ctx.projectRoot ?? null
  else if (m[2] === 'system') {
    const platform = ctx.platform ?? process.platform
    root = ctx.systemRoot ?? defaultSystemRoot(platform, ctx.env)
  } else {
    const name = m[2]!
    if (harness === null) throw new Error(`template base {${name}} needs a built-in harness`)
    if (seen.has(name)) throw new Error(`location base cycle at ${harness}.${name}`)
    root = baseOf(harness, name, ctx, new Set([...seen, name])).path
  }
  if (root === null) return null
  return rest === '' ? root : join(root, ...rest.split('/'))
}

function baseOf(
  harness: BuiltinHarnessId,
  name: string,
  ctx: LocationContext,
  seen: ReadonlySet<string>,
): ResolvedDir {
  const base = LOCATIONS[harness].bases[name]
  if (base === undefined) throw new Error(`unknown location base: ${harness}.${name}`)
  const over = fromEnv(base.env, ctx)
  if (over) return { name, path: over.path, envVar: over.envVar }
  const platform = ctx.platform ?? process.platform
  const template =
    typeof base.default === 'string'
      ? base.default
      : (base.default[platform as 'darwin' | 'linux' | 'win32'] ?? base.default.linux)
  if (template === undefined) return { name, path: null, envVar: null }
  return { name, path: expand(harness, template, ctx, seen), envVar: null }
}

/**
 * One base folder of `harness`, resolved.
 *
 * @throws {Error} For a base the table does not name, and for a base that refers to itself.
 *
 * @experimental
 */
export function resolveBase(
  harness: BuiltinHarnessId,
  name: string,
  ctx: LocationContext,
): ResolvedDir {
  return baseOf(harness, name, ctx, new Set([name]))
}

/**
 * Every base folder of `harness`, resolved, in table order.
 *
 * @experimental
 */
export function resolveBases(harness: BuiltinHarnessId, ctx: LocationContext): ResolvedDir[] {
  return Object.keys(LOCATIONS[harness].bases).map((name) => resolveBase(harness, name, ctx))
}

/**
 * The `config` base of `harness`: its main folder, with the environment override applied.
 *
 * @experimental
 */
export function resolveConfigDir(harness: BuiltinHarnessId, ctx: LocationContext): string | null {
  return resolveBase(harness, 'config', ctx).path
}

/**
 * Resolve a template (`{config}/x`, `~/x`, `{project}/x`, `{system}/x`). With
 * `harness` `null`, only `~`, `{project}` and `{system}` resolve.
 *
 * @throws {Error} For a `{<base>}` template when `harness` is `null`, for a base
 * the table does not name, and for a cycle of bases.
 *
 * @experimental
 */
export function resolveTemplate(
  harness: BuiltinHarnessId | null,
  template: string,
  ctx: LocationContext,
): string | null {
  return expand(harness, template, ctx, new Set())
}

/**
 * Every location of `harness`, resolved, in table order.
 *
 * @experimental
 */
export function resolveLocations(
  harness: BuiltinHarnessId,
  ctx: LocationContext,
): ResolvedLocation[] {
  return LOCATIONS[harness].paths.map((loc) => {
    const over = loc.env ? fromEnv(loc.env, ctx) : null
    if (over) return { ...loc, resolved: over.path, envVar: over.envVar }
    return { ...loc, resolved: expand(harness, loc.path, ctx, new Set()), envVar: null }
  })
}
