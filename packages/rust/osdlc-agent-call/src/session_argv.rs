//! [`session_id_from_argv`]: the session id on a CLI's command line, read
//! back. The adapters and [`crate::interactive_argv`] write these flags; this
//! is their inverse, kept in the same crate so the writers and the reader
//! cannot drift apart.

/// What an id looks like, where the CLI takes other things in the same place
/// (a name, a path).
#[derive(Clone, Copy)]
enum IdShape {
    /// Anything that does not start with `-`.
    Any,
    /// A UUID, in either case.
    Uuid,
    /// pi's: letters, digits, `.`, `_` and `-`, starting and ending with a
    /// letter or digit, and not a session file (`.jsonl`).
    Pi,
}

/// How one CLI's command line names the session it opens.
struct SessionArgv {
    /// Flags whose value is the session id, as `--flag <id>` or `--flag=<id>`.
    flags: &'static [&'static str],
    /// A subcommand whose next word is the session id (`codex resume <id>`).
    subcommand: Option<&'static str>,
    /// Flags that make the command start a new session from the one named.
    fork: &'static [&'static str],
    /// What an id looks like.
    id: IdShape,
}

fn session_argv(tool: &str) -> Option<SessionArgv> {
    Some(match tool {
        // `--resume` with no id opens a picker, and takes a session name too.
        "claude" => SessionArgv {
            flags: &["--session-id", "--resume", "-r"],
            subcommand: None,
            fork: &["--fork-session"],
            id: IdShape::Uuid,
        },
        // `resume` also takes a session name. `codex fork <id>` starts a new
        // session, and is not read.
        "codex" => SessionArgv {
            flags: &[],
            subcommand: Some("resume"),
            fork: &[],
            id: IdShape::Uuid,
        },
        "cursor" => SessionArgv {
            flags: &["--resume", "--new-session-id"],
            subcommand: None,
            fork: &[],
            id: IdShape::Any,
        },
        "opencode" => SessionArgv {
            flags: &["--session", "-s"],
            subcommand: None,
            fork: &["--fork"],
            id: IdShape::Any,
        },
        // `--session` also takes a session file (`.jsonl`) and the start of an
        // id, which reads the same as a whole one. `--fork <id>` starts a new
        // session, and is not read.
        "pi" => SessionArgv {
            flags: &["--session-id", "--session"],
            subcommand: None,
            fork: &[],
            id: IdShape::Pi,
        },
        _ => return None,
    })
}

fn is_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => *b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

fn is_pi_id(value: &str) -> bool {
    let bytes = value.as_bytes();
    let (Some(first), Some(last)) = (bytes.first(), bytes.last()) else {
        return false;
    };
    first.is_ascii_alphanumeric()
        && last.is_ascii_alphanumeric()
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        && !value.ends_with(".jsonl")
}

impl IdShape {
    fn accepts(self, value: &str) -> bool {
        match self {
            IdShape::Any => true,
            IdShape::Uuid => is_uuid(value),
            IdShape::Pi => is_pi_id(value),
        }
    }
}

/// The session id the command line `argv` of `tool` opens or resumes, or
/// `None`: the value of a session flag (`claude --session-id <id>`,
/// `--resume=<id>`, `opencode --session <id>`, `pi --session-id <id>`) or the
/// id after `codex resume`. `argv[0]` is the program.
///
/// `None` for a tool with no session flags, for a command line that names
/// none, for one that forks (`claude --resume <id> --fork-session`: the id is
/// the parent's), and where what follows the flag is not an id (a picker, a
/// session name, a file path). `pi --session` also takes the start of an id;
/// what is on the line is returned as written.
///
/// It reads words, so on a command line rebuilt from a process table, where a
/// prompt is split into words, a prompt that holds a session flag can be
/// taken for one. The first id on the line wins, and flags come before the
/// prompt.
///
/// ```
/// use osdlc_agent_call::session_id_from_argv;
///
/// let id = "0b9f6c1e-2a4d-4c8e-9f3a-7d5e1b2c3a4f";
/// assert_eq!(session_id_from_argv("claude", &["claude", "--resume", id]), Some(id));
/// assert_eq!(session_id_from_argv("codex", &["codex", "resume", "--last"]), None);
/// ```
///
/// Experimental: part of the launch-argv helpers, which may change in a
/// minor release.
pub fn session_id_from_argv<'a, S: AsRef<str>>(tool: &str, argv: &'a [S]) -> Option<&'a str> {
    let known = session_argv(tool)?;
    if argv.iter().any(|arg| known.fork.contains(&arg.as_ref())) {
        return None;
    }
    for (i, arg) in argv.iter().enumerate().skip(1) {
        let arg = arg.as_ref();
        let value = if known.flags.contains(&arg) || known.subcommand == Some(arg) {
            argv.get(i + 1).map(AsRef::as_ref)
        } else {
            match arg.find('=') {
                Some(eq) if eq > 0 && known.flags.contains(&&arg[..eq]) => Some(&arg[eq + 1..]),
                _ => None,
            }
        };
        let Some(value) = value else { continue };
        if value.is_empty() || value.starts_with('-') {
            continue;
        }
        if known.id.accepts(value) {
            return Some(value);
        }
    }
    None
}
