//! Shell quoting, for showing a command line to a person, for fake runner
//! keys, and for a line another program hands to a shell. Nothing here runs a
//! shell.

/// Quotes one word for a POSIX shell. A non-empty word of only inert
/// characters stays bare; any other is single-quoted, with `'` written as
/// `'\''` and `\` as `'\\'`, outside the quotes, so that a shell that reads
/// backslash escapes inside single quotes, such as fish, sees a backslash.
pub fn shell_quote(word: &str) -> String {
    if !word.is_empty() && word.chars().all(is_inert) {
        word.to_string()
    } else {
        quoted(word)
    }
}

/// Joins `words` into one command line, quoting each. A first word holding
/// `=` is always quoted so a shell does not read it as an environment
/// assignment.
pub fn shell_join<S: AsRef<str>>(words: &[S]) -> String {
    words
        .iter()
        .enumerate()
        .map(|(i, w)| {
            let w = w.as_ref();
            if i == 0 && w.contains('=') {
                quoted(w)
            } else {
                shell_quote(w)
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// The shell a [`command_string`] line is written for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum CommandShell {
    /// A POSIX shell: each word through [`shell_join`].
    Posix,
    /// PowerShell (Windows PowerShell 5.1 and PowerShell 7): `& <words>`.
    PowerShell,
}

impl CommandShell {
    /// The shell a command line is typed into on this platform: PowerShell on
    /// Windows, a POSIX shell elsewhere.
    pub fn native() -> Self {
        if cfg!(windows) {
            Self::PowerShell
        } else {
            Self::Posix
        }
    }
}

/// [`command_string`] was given no program.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("argv must not be empty")]
pub struct EmptyArgv;

/// `argv` as one command line for `shell`, optionally run from `cwd`.
///
/// - [`CommandShell::Posix`]: [`shell_join`]. With `cwd`: `cd <dir> && <line>`;
///   a `cwd` starting with `-` is written after `--`, and `-` itself as `./-`,
///   since `cd -` goes to `$OLDPWD`.
/// - [`CommandShell::PowerShell`]: `& <words>`. The call operator is always
///   written, so a quoted program path runs. A word is bare when it starts
///   with a letter or one of `_-./\` and holds only letters, digits and
///   `_-./\:=`, unless it has one leading `-` and a `.` after its second
///   character, where PowerShell would split it; any other is single-quoted,
///   each single quote (the typographic ones too) doubled. With `cwd`:
///   `if (Set-Location -LiteralPath <dir> -PassThru) { <line> }`, which runs
///   the command only when the location changed. Windows PowerShell 5.1 and
///   PowerShell before 7.3 drop an empty argument and mangle one holding `"`
///   when they call a program.
///
/// The TypeScript twin's `commandString` (its `cmd` shell is not ported).
///
/// # Errors
/// [`EmptyArgv`] when `argv` is empty.
///
/// # Examples
/// ```
/// use command_seam::{CommandShell, command_string};
/// let argv = ["git", "commit", "-m", "it's done"];
/// assert_eq!(
///     command_string(&argv, CommandShell::Posix, Some("/repo")).unwrap(),
///     "cd /repo && git commit -m 'it'\\''s done'"
/// );
/// assert_eq!(
///     command_string(&argv, CommandShell::PowerShell, None).unwrap(),
///     "& git commit -m 'it''s done'"
/// );
/// ```
pub fn command_string<S: AsRef<str>>(
    argv: &[S],
    shell: CommandShell,
    cwd: Option<&str>,
) -> Result<String, EmptyArgv> {
    if argv.is_empty() {
        return Err(EmptyArgv);
    }
    Ok(match shell {
        CommandShell::Posix => {
            let line = shell_join(argv);
            match cwd {
                None => line,
                Some("-") => format!("cd ./- && {line}"),
                Some(dir) => {
                    let guard = if dir.starts_with('-') { "-- " } else { "" };
                    format!("cd {guard}{} && {line}", shell_quote(dir))
                }
            }
        }
        CommandShell::PowerShell => {
            let words: Vec<String> = argv.iter().map(|w| ps_word(w.as_ref())).collect();
            let line = format!("& {}", words.join(" "));
            match cwd {
                None => line,
                Some(dir) => format!(
                    "if (Set-Location -LiteralPath {} -PassThru) {{ {line} }}",
                    ps_word(dir)
                ),
            }
        }
    })
}

/// `word` for PowerShell: bare when inert, else single-quoted.
fn ps_word(word: &str) -> String {
    let mut chars = word.chars();
    let inert = chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || "_-./\\".contains(c))
        && chars.all(|c| c.is_ascii_alphanumeric() || "_-./\\:=".contains(c));
    // PowerShell reads such a word as a parameter name and splits it at its
    // first `.`: a bare `-Da.b=c` reaches the program as `-Da` and `.b=c`.
    let split = word
        .strip_prefix('-')
        .is_some_and(|rest| !rest.starts_with('-') && rest.chars().skip(1).any(|c| c == '.'));
    if inert && !split {
        return word.to_string();
    }
    let mut out = String::with_capacity(word.len() + 2);
    out.push('\'');
    for c in word.chars() {
        if matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{201a}' | '\u{201b}') {
            out.push(c);
        }
        out.push(c);
    }
    out.push('\'');
    out
}

fn is_inert(c: char) -> bool {
    c.is_ascii_alphanumeric() || "_@%+=:,./-".contains(c)
}

fn quoted(word: &str) -> String {
    let mut out = String::with_capacity(word.len() + 2);
    out.push('\'');
    for c in word.chars() {
        match c {
            '\'' => out.push_str("'\\''"),
            '\\' => out.push_str("'\\\\'"),
            _ => out.push(c),
        }
    }
    out.push('\'');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leaves_an_inert_word_bare() {
        assert_eq!(shell_quote("refs/heads/feat/x"), "refs/heads/feat/x");
        assert_eq!(
            shell_quote("--force-with-lease=refs/heads/a:0123"),
            "--force-with-lease=refs/heads/a:0123"
        );
    }

    #[test]
    fn quotes_spaces_quotes_and_the_empty_word() {
        assert_eq!(shell_quote("a b"), "'a b'");
        assert_eq!(shell_quote("it's"), "'it'\\''s'");
        assert_eq!(shell_quote(""), "''");
        assert_eq!(shell_quote("$HOME"), "'$HOME'");
        assert_eq!(shell_quote("a\nb"), "'a\nb'");
        assert_eq!(shell_quote("é"), "'é'");
    }

    #[test]
    fn writes_a_backslash_outside_the_quotes() {
        assert_eq!(shell_quote("a\\b"), "'a'\\\\'b'");
        assert_eq!(shell_quote("hello\\"), "'hello'\\\\''");
    }

    #[test]
    fn command_string_writes_each_shell() {
        assert_eq!(
            command_string::<&str>(&[], CommandShell::Posix, None),
            Err(EmptyArgv)
        );
        assert_eq!(
            command_string(&["a=b", "x y"], CommandShell::Posix, Some("-d")).unwrap(),
            "cd -- -d && 'a=b' 'x y'"
        );
        assert_eq!(
            command_string(&["a"], CommandShell::Posix, Some("-")).unwrap(),
            "cd ./- && a"
        );
        assert_eq!(
            command_string(
                &["C:\\x y\\p.exe", "--", "-n.v", "\u{2019}"],
                CommandShell::PowerShell,
                Some("C:\\w")
            )
            .unwrap(),
            "if (Set-Location -LiteralPath C:\\w -PassThru) { & 'C:\\x y\\p.exe' -- '-n.v' '\u{2019}\u{2019}' }"
        );
        assert_eq!(ps_word(""), "''");
        assert_eq!(ps_word("1a"), "'1a'");
        assert_eq!(ps_word("-Da.b=c"), "'-Da.b=c'");
        for bare in ["-Da=c", "--a.b=c", "-", "-.a", "a-b.c"] {
            assert_eq!(ps_word(bare), bare);
        }
    }

    #[test]
    fn join_quotes_an_assignment_looking_first_word() {
        assert_eq!(shell_join(&["a=b", "c=d"]), "'a=b' c=d");
        assert_eq!(shell_join::<&str>(&[]), "");
    }
}
