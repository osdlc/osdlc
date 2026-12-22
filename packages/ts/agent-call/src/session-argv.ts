/**
 * `sessionIdFromArgv`: the session id on a CLI's command line, read back. The
 * adapters and `interactiveArgv` write these flags; this is their inverse, kept
 * in the same package so the writers and the reader cannot drift apart.
 */

/** How one CLI's command line names the session it opens. */
interface SessionArgv {
  /** Flags whose value is the session id, as `--flag <id>` or `--flag=<id>`. */
  flags: readonly string[]
  /** A subcommand whose next word is the session id (`codex resume <id>`). */
  subcommand?: string
  /** Flags that make the command start a new session from the one named. */
  fork?: readonly string[]
  /** What an id looks like, where the CLI takes other things in the same place (a name, a path). */
  id?: RegExp
}

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

const SESSION_ARGV: Readonly<Record<string, SessionArgv>> = {
  // `--resume` with no id opens a picker, and takes a session name too.
  claude: { flags: ['--session-id', '--resume', '-r'], fork: ['--fork-session'], id: UUID },
  // `resume` also takes a session name. `codex fork <id>` starts a new session, and is not read.
  codex: { flags: [], subcommand: 'resume', id: UUID },
  cursor: { flags: ['--resume', '--new-session-id'] },
  opencode: { flags: ['--session', '-s'], fork: ['--fork'] },
  // `--session` also takes a session file (`.jsonl`) and the start of an id, which reads the
  // same as a whole one. `--fork <id>` starts a new session, and is not read.
  pi: {
    flags: ['--session-id', '--session'],
    id: /^(?!.*\.jsonl$)[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/,
  },
}

/**
 * The session id the command line `argv` of `tool` opens or resumes, or `null`:
 * the value of a session flag (`claude --session-id <id>`, `--resume=<id>`,
 * `opencode --session <id>`, `pi --session-id <id>`) or the id after
 * `codex resume`. `argv[0]` is the program.
 *
 * `null` for a tool with no session flags, for a command line that names none,
 * for one that forks (`claude --resume <id> --fork-session`: the id is the
 * parent's), and where what follows the flag is not an id (a picker, a session
 * name, a file path). `pi --session` also takes the start of an id; what is on
 * the line is returned as written.
 *
 * It reads words, so on a command line rebuilt from a process table, where a
 * prompt is split into words, a prompt that holds a session flag can be taken
 * for one. The first id on the line wins, and flags come before the prompt.
 *
 * @experimental Part of the launch-argv helpers, which may change in a minor release.
 */
export function sessionIdFromArgv(tool: string, argv: readonly string[]): string | null {
  const known = Object.hasOwn(SESSION_ARGV, tool) ? SESSION_ARGV[tool] : undefined
  if (known === undefined) return null
  if (known.fork?.some((flag) => argv.includes(flag)) === true) return null
  for (const [i, arg] of argv.entries()) {
    if (i === 0) continue
    let value: string | undefined
    if (known.flags.includes(arg) || arg === known.subcommand) {
      value = argv[i + 1]
    } else {
      const eq = arg.indexOf('=')
      if (eq > 0 && known.flags.includes(arg.slice(0, eq))) value = arg.slice(eq + 1)
    }
    if (value === undefined || value === '' || value.startsWith('-')) continue
    if (known.id === undefined || known.id.test(value)) return value
  }
  return null
}
