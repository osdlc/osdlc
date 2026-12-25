//! [`list_harness_processes`]: the harness processes running on this machine,
//! whatever started them. A person's own `claude` in a plain terminal is
//! listed beside the sessions a host opened, so a supervisor does not open a
//! second session for work already in hand.
//!
//! It only reads: the process table (`ps`), each harness process's working
//! folder (`lsof` on macOS, `/proc` on Linux) and environment, and the file a
//! harness keeps per process. Nothing here can send to, focus or close a
//! process. What is a harness process, where its file is and which flag
//! carries a session id are `detect-harness`'s and `osdlc-agent-call`'s to
//! know.
//!
//! **Experimental**: placing a process in a host's pane has been run on macOS
//! only, and the file Claude Code keeps per process is not documented.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;

use command_seam::{CommandRunner, run_failed};
use detect_harness::{
    BuiltinHarness, LocationContext, harness_of_command, locations, process_record_path,
};
use indexmap::{IndexMap, IndexSet};
use osdlc_agent_call::session_id_from_argv;
use serde::Serialize;
use serde_json::Value;

use crate::contract::{
    FoundSession, HarnessProcess, Host, HostName, Platform, SESSION_ID_ENV, SessionListing,
};
use crate::hosts::{Runner, never_exited, opts as run_opts, resolve_runner, run, stdout};
use crate::util::{home_dir, non_empty, parse_json, read_text, tmpdir};

/// What [`list_harness_processes`] returns.
///
/// **Experimental**: placing a process in a host's pane has been run on macOS
/// only, and the file Claude Code keeps per process is not documented.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessProcessListing {
    /// Every harness process found, in process-table order.
    pub processes: Vec<HarnessProcess>,
    /// Whether the process table was read in full. False on Windows, and
    /// when `ps` failed: a harness may then be running and not listed. A
    /// working folder or an environment that could not be read leaves `cwd`
    /// `None` or the pane unmatched, and does not change this.
    pub complete: bool,
    /// The listing of each host asked, by host name: what its `list` part
    /// returned, with `processes` on every session whose pane could be
    /// matched.
    pub hosts: IndexMap<HostName, SessionListing>,
}

/// Reads a text file or a symbolic link: `None` when it cannot be read.
pub type ReadPath = Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;

/// Options for [`list_harness_processes`]. Every field but `env_keys` and
/// `timeout_ms` is for tests; the default reads this machine.
///
/// **Experimental**: placing a process in a host's pane has been run on macOS
/// only, and the file Claude Code keeps per process is not documented.
#[derive(Clone, Default)]
pub struct ListHarnessProcessesOptions {
    /// Names of environment variables to return for each process, in
    /// [`HarnessProcess::env`]. They come from the read that gives
    /// `session_id`, so asking for them reads nothing more. Default `None`,
    /// and no `env` on the processes.
    pub env_keys: Option<Vec<String>>,
    /// How long one `ps` or `lsof` call may take, in milliseconds. Default
    /// 15 seconds.
    pub timeout_ms: Option<u64>,
    /// Default [`Platform::current`].
    pub platform: Option<Platform>,
    /// Runs `ps`.
    pub ps: Option<Runner>,
    /// Runs `lsof` (macOS: the working folder of each process).
    pub lsof: Option<Runner>,
    /// Reads a text file. Default `std::fs::read`, with U+FFFD for what is
    /// not UTF-8.
    pub read_text: Option<ReadPath>,
    /// Reads a symbolic link (Linux: `/proc/<pid>/cwd`). Default
    /// `std::fs::read_link`.
    pub read_link: Option<ReadPath>,
    /// The home of a process whose environment could not be read. Default
    /// the caller's.
    pub home: Option<String>,
    /// The environment of a process whose own could not be read. Default the
    /// caller's.
    pub env: Option<BTreeMap<String, String>>,
}

/// One line of the process table.
struct ProcessRow {
    pid: u32,
    ppid: u32,
    /// The command line as `ps` prints it: the arguments joined by spaces.
    command: String,
    /// The terminal device, where the table call reads it (Linux).
    tty: Option<String>,
}

/// The process table, in its order.
type Table = IndexMap<u32, ProcessRow>;

/// What is read about one process beyond its table row.
struct Details {
    /// Its terminal device, such as `/dev/ttys012`, or `None` for none.
    tty: Option<String>,
    /// When it started, in milliseconds since the epoch, when read.
    started_ms: Option<f64>,
    /// Its environment, or `None` when that could not be read (another
    /// user's process).
    env: Option<HashMap<String, String>>,
}

impl Details {
    fn var(&self, name: &str) -> Option<&str> {
        self.env.as_ref()?.get(name).map(String::as_str)
    }
}

/// What is known exactly about a command line that the table shows joined
/// into one string.
struct Exact {
    /// The first argument, whole.
    first: String,
    /// Every argument, where the platform keeps them apart (Linux).
    argv: Option<Vec<String>>,
    tty: Option<String>,
}

/// A harness process picked out of the table.
struct Found {
    pid: u32,
    harness: BuiltinHarness,
    argv: Vec<String>,
}

/// A listed pane a process can be placed in.
#[derive(Clone)]
struct Pane {
    host: HostName,
    handle: String,
    tty: Option<String>,
}

/// Argv for `ps`: every process with its parent and full command line, and
/// on Linux its terminal. macOS resolves a terminal's name slowly for a whole
/// table, so there it is read for the harness processes alone
/// ([`ps_details_argv`]).
pub fn ps_process_table_argv(platform: &Platform) -> Vec<String> {
    let format = if *platform == Platform::Darwin {
        "pid=,ppid=,args="
    } else {
        "pid=,ppid=,tty=,args="
    };
    vec!["-A".into(), "-ww".into(), "-o".into(), format.into()]
}

fn pid_list(pids: &[u32]) -> String {
    pids.iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",")
}

/// Argv for `ps` on macOS: the terminal, the start time and the command line
/// of each process, followed by its environment (`-E`; only the caller's own
/// processes show one). `-x` saves `ps` a pass over the whole table.
pub fn ps_details_argv(pids: &[u32]) -> Vec<String> {
    ["-x", "-E", "-ww", "-o", "pid=,tty=,lstart=,args=", "-p"]
        .into_iter()
        .map(String::from)
        .chain([pid_list(pids)])
        .collect()
}

/// Argv for `ps` on macOS: the terminal of each process and its first
/// argument, whole even when it holds a space.
pub fn ps_first_arg_argv(pids: &[u32]) -> Vec<String> {
    ["-x", "-ww", "-o", "pid=,tty=,comm=", "-p"]
        .into_iter()
        .map(String::from)
        .chain([pid_list(pids)])
        .collect()
}

/// Argv for `lsof` on macOS: the working folder of each process, one field
/// per line.
pub fn lsof_cwd_argv(pids: &[u32]) -> Vec<String> {
    vec![
        "-a".into(),
        "-d".into(),
        "cwd".into(),
        "-p".into(),
        pid_list(pids),
        "-Fpn".into(),
    ]
}

/// `s` after the spaces it starts with, or `None` when it starts with none.
/// `ps` puts spaces, and no other whitespace, between its columns.
fn after_spaces(s: &str) -> Option<&str> {
    s.starts_with(' ').then(|| s.trim_start_matches(' '))
}

/// `s` split at its first run of spaces into the word before it and the rest
/// after it, whatever that holds. `None` when there is no word or no space
/// after it.
fn word_and_rest(s: &str) -> Option<(&str, &str)> {
    let end = s.find(' ').filter(|&end| end > 0)?;
    Some((&s[..end], after_spaces(&s[end..])?))
}

/// The leading digits of `s` and what follows them.
fn digits(s: &str) -> Option<(&str, &str)> {
    let end = s.find(|c: char| !c.is_ascii_digit()).unwrap_or(s.len());
    (end > 0).then(|| s.split_at(end))
}

/// A terminal as `ps` names it (`ttys012`, `pts/3`) as a device path; none
/// is `??` or `?`.
fn tty_path(name: &str) -> Option<String> {
    (name.is_empty() || !name.chars().all(|c| c == '?' || c == '-')).then(|| format!("/dev/{name}"))
}

/// Parses [`ps_process_table_argv`]'s output. A line that is not in the
/// format is left out.
fn parse_process_table(stdout: &str, platform: &Platform) -> Table {
    let mut rows = Table::new();
    for line in stdout.split('\n') {
        let Some((pid, rest)) = digits(line.trim_start_matches(' ')) else {
            continue;
        };
        let Some((ppid, rest)) = after_spaces(rest).and_then(digits) else {
            continue;
        };
        let Some(command) = after_spaces(rest) else {
            continue;
        };
        let (Ok(pid), Ok(ppid)) = (pid.parse::<u32>(), ppid.parse::<u32>()) else {
            continue;
        };
        if *platform == Platform::Darwin {
            rows.insert(
                pid,
                ProcessRow {
                    pid,
                    ppid,
                    command: command.to_string(),
                    tty: None,
                },
            );
            continue;
        }
        if let Some((tty, command)) = word_and_rest(command) {
            rows.insert(
                pid,
                ProcessRow {
                    pid,
                    ppid,
                    command: command.to_string(),
                    tty: tty_path(tty),
                },
            );
        }
    }
    rows
}

/// A whole-number JavaScript `Number(text)` for a pid: `None` past `u32`.
fn pid_of(text: &str) -> Option<u32> {
    if text.is_empty() {
        return Some(0);
    }
    text.parse().ok()
}

/// Parses [`lsof_cwd_argv`]'s output: `p<pid>` then `n<path>` for each
/// process.
fn parse_lsof_cwd(stdout: &str) -> HashMap<u32, String> {
    let mut cwds = HashMap::new();
    let mut pid: Option<u32> = None;
    for line in stdout.split('\n') {
        if let Some(p) = line.strip_prefix('p') {
            pid = pid_of(p);
        } else if let (Some(n), Some(p)) = (line.strip_prefix('n'), pid) {
            cwds.insert(p, n.to_string());
        }
    }
    cwds
}

/// Where a `NAME=` that starts at byte `at` of `text` ends: after its `=`.
fn assignment_end(text: &str, at: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let first = *bytes.get(at)?;
    if !(first.is_ascii_alphabetic() || first == b'_') {
        return None;
    }
    let mut end = at + 1;
    while bytes
        .get(end)
        .is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_')
    {
        end += 1;
    }
    (bytes.get(end) == Some(&b'=')).then_some(end + 1)
}

/// An environment `ps -E` printed as `NAME=value` joined by spaces. A value
/// runs to the next ` NAME=`, so one that holds a space is read whole unless
/// it also holds something shaped like an assignment. The first of two values
/// for a name is kept.
fn parse_ps_environment(text: &str) -> HashMap<String, String> {
    let mut env = HashMap::new();
    let mut open: Option<(String, usize)> = None;
    let close = |open: &Option<(String, usize)>, to: usize, env: &mut HashMap<String, String>| {
        if let Some((name, from)) = open {
            env.entry(name.clone())
                .or_insert_with(|| text[*from..to].to_string());
        }
    };
    let mut at = 0;
    while at <= text.len() {
        // A name at the very start, or after a space.
        let found = if at == 0 {
            assignment_end(text, 0).map(|end| (0, 0, end))
        } else {
            None
        }
        .or_else(|| {
            let name = at + 1;
            (text.as_bytes().get(at) == Some(&b' '))
                .then(|| assignment_end(text, name))?
                .map(|end| (at, name, end))
        });
        match found {
            Some((index, name, end)) => {
                close(&open, index, &mut env);
                open = Some((text[name..end - 1].to_string(), end));
                at = end;
            }
            None => match text[at..].chars().next() {
                Some(c) => at += c.len_utf8(),
                None => break,
            },
        }
    }
    close(&open, text.trim_end_matches(' ').len(), &mut env);
    env
}

/// An environment as Linux keeps it, `NAME=value` entries with a NUL after
/// each, so a value is exact whatever it holds. The first of two values for a
/// name is kept, as `getenv` does.
fn parse_environ(text: &str) -> HashMap<String, String> {
    let mut env = HashMap::new();
    for entry in text.split('\0') {
        if let Some((name, value)) = entry.split_once('=')
            && !name.is_empty()
        {
            env.entry(name.to_string())
                .or_insert_with(|| value.to_string());
        }
    }
    env
}

/// The words of a command line. An argument that held a space is split:
/// `ps` does not mark it. One that held whitespace outside ASCII, such as the
/// no-break space in the name of a macOS screenshot, is not.
fn words(command: &str) -> Vec<String> {
    command
        .split([' ', '\t', '\n', '\u{b}', '\u{c}', '\r'])
        .filter(|w| !w.is_empty())
        .map(String::from)
        .collect()
}

/// The lines `<pid> <rest>` of a `ps -p` listing.
fn pid_lines(stdout: &str) -> Vec<(u32, &str)> {
    stdout
        .split('\n')
        .filter_map(|line| {
            let (pid, rest) = digits(line.trim_start_matches(' '))?;
            Some((pid.parse().ok()?, rest.strip_prefix(' ')?))
        })
        .collect()
}

const MONTHS: [&str; 12] = [
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];

/// Days from 1970-01-01 to a proleptic Gregorian date.
fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let mp = i64::from((m + 9) % 12);
    let doy = (153 * mp + 2) / 5 + i64::from(d) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// `ps`'s `lstart` (`Thu Dec  4 10:00:00 2026`), read as UTC, in
/// milliseconds since the epoch.
fn lstart_ms(words: &[&str]) -> Option<f64> {
    let [_, month, day, time, year] = words else {
        return None;
    };
    let month = MONTHS.iter().position(|m| m.eq_ignore_ascii_case(month))?;
    let day: u32 = day.parse().ok()?;
    let year: i64 = year.parse().ok()?;
    let hms: Vec<u32> = time
        .split(':')
        .map(str::parse)
        .collect::<Result<_, _>>()
        .ok()?;
    let [h, mi, s] = hms[..] else {
        return None;
    };
    if !(1..=31).contains(&day) || h > 23 || mi > 59 || s > 59 {
        return None;
    }
    let month = u32::try_from(month).ok()? + 1;
    let days = days_from_civil(year, month, day);
    let secs = days * 86_400 + i64::from(h * 3600 + mi * 60 + s);
    Some(secs as f64 * 1000.0)
}

/// One line of [`ps_details_argv`]'s output after its pid: the terminal, the
/// five words of `lstart`, and the command line with the environment.
fn details_line(rest: &str) -> Option<(&str, Vec<&str>, &str)> {
    let (tty, mut rest) = word_and_rest(rest.trim_start_matches(' '))?;
    let mut start = Vec::new();
    for shape in ["w3", "w3", "digits", "time", "year"] {
        let (word, after) = word_and_rest(rest)?;
        let ok = match shape {
            "w3" => {
                word.chars().count() == 3
                    && word.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
            }
            "digits" => word.chars().all(|c| c.is_ascii_digit()),
            "time" => word.chars().all(|c| c.is_ascii_digit() || c == ':'),
            _ => word.len() == 4 && word.chars().all(|c| c.is_ascii_digit()),
        };
        if !ok {
            return None;
        }
        start.push(word);
        rest = after;
    }
    Some((tty, start, rest))
}

/// The reads of the process table and of single processes, for one
/// platform.
struct ProcessReader<'a> {
    platform: Platform,
    ps: Runner,
    opts: &'a ListHarnessProcessesOptions,
    run: command_seam::RunOptions,
}

fn read_link_or_none(path: &str) -> Option<String> {
    std::fs::read_link(path)
        .ok()
        .map(|p| p.to_string_lossy().into_owned())
}

impl<'a> ProcessReader<'a> {
    fn new(platform: Platform, opts: &'a ListHarnessProcessesOptions) -> Self {
        // In the C locale (cron, launchd, `LANG=C`) macOS `ps` writes each
        // non-ASCII byte as `M-x` and `lsof` as `\xNN`, so a session id or a
        // folder with one would not be read back. `TZ` makes `lstart` a UTC
        // time.
        let locale = if platform == Platform::Darwin {
            "en_US.UTF-8"
        } else {
            "C.UTF-8"
        };
        ProcessReader {
            ps: resolve_runner("ps", opts.ps.as_ref()),
            run: run_opts(tmpdir(), opts.timeout_ms.unwrap_or(15_000))
                .env("LC_ALL", locale)
                .env("TZ", "UTC"),
            platform,
            opts,
        }
    }

    fn read_text(&self, path: &str) -> Option<String> {
        match &self.opts.read_text {
            Some(read) => read(path),
            None => read_text(Path::new(path)),
        }
    }

    fn read_link(&self, path: &str) -> Option<String> {
        match &self.opts.read_link {
            Some(read) => read(path),
            None => read_link_or_none(path),
        }
    }

    /// Stdout of a command that may exit nonzero and still print (one pid
    /// of several has gone). Output that was cut short is not read: its
    /// last line is part of a line.
    fn lenient(&self, runner: &dyn CommandRunner, argv: &[String]) -> String {
        let res = run(runner, argv, &self.run);
        if never_exited(&res) || res.output_incomplete {
            String::new()
        } else {
            stdout(&res)
        }
    }

    /// Every process, or `None` when the table could not be read.
    fn table(&self) -> Option<Table> {
        let res = run(&*self.ps, &ps_process_table_argv(&self.platform), &self.run);
        // A table cut short at the runner's cap is not the table.
        if run_failed(&res, |_| false) {
            return None;
        }
        Some(parse_process_table(&stdout(&res), &self.platform))
    }

    /// What is known exactly about the command line of each process. One
    /// that has gone, or is no longer the program its row shows, is left
    /// out.
    fn exact(&self, pids: &[u32], table: &Table) -> HashMap<u32, Exact> {
        let mut exact = HashMap::new();
        if self.platform == Platform::Linux {
            for &pid in pids {
                // NUL-separated arguments, with a NUL after the last.
                let Some(text) = self.read_text(&format!("/proc/{pid}/cmdline")) else {
                    continue;
                };
                let text = text.strip_suffix('\0').unwrap_or(&text);
                let argv: Vec<String> = text.split('\0').map(String::from).collect();
                let first = argv[0].clone();
                if first.is_empty() || !same_program(table, pid, &first) {
                    continue;
                }
                let tty = table.get(&pid).and_then(|r| r.tty.clone());
                exact.insert(
                    pid,
                    Exact {
                        first,
                        argv: Some(argv),
                        tty,
                    },
                );
            }
            return exact;
        }
        let out = self.lenient(&*self.ps, &ps_first_arg_argv(pids));
        for (pid, rest) in pid_lines(&out) {
            if let Some((tty, first)) = word_and_rest(rest.trim_start_matches(' '))
                && same_program(table, pid, first)
            {
                exact.insert(
                    pid,
                    Exact {
                        first: first.to_string(),
                        argv: None,
                        tty: tty_path(tty),
                    },
                );
            }
        }
        exact
    }

    /// The working folder of each process: `/proc/<pid>/cwd` on Linux,
    /// `lsof` on macOS.
    fn cwds(&self, pids: &[u32]) -> HashMap<u32, String> {
        if self.platform != Platform::Linux {
            let lsof = resolve_runner("lsof", self.opts.lsof.as_ref());
            return parse_lsof_cwd(&self.lenient(&*lsof, &lsof_cwd_argv(pids)));
        }
        pids.iter()
            .filter_map(|&pid| Some((pid, self.read_link(&format!("/proc/{pid}/cwd"))?)))
            .collect()
    }

    /// The terminal, start time and environment of each process.
    fn details(&self, pids: &[u32], table: &Table) -> HashMap<u32, Details> {
        let mut details = HashMap::new();
        if self.platform == Platform::Linux {
            // Seconds since the epoch at boot. A process's start is counted
            // from it.
            let boot = self.read_text("/proc/stat").and_then(|stat| {
                stat.lines().find_map(|line| {
                    let rest = line.strip_prefix("btime")?;
                    let n = rest.trim_ascii_start();
                    (n.len() < rest.len() && !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()))
                        .then(|| n.parse::<f64>().ok())
                        .flatten()
                })
            });
            for &pid in pids {
                // The 22nd field is the start, in clock ticks (a hundredth of
                // a second) since boot. The second is the program's name in
                // brackets, and can hold a space or a bracket.
                // Any user can read it while the process is there.
                let Some(stat) = self.read_text(&format!("/proc/{pid}/stat")) else {
                    continue;
                };
                // A program that is not the row's is another process: nothing
                // on it is trusted.
                let cmdline = self.read_text(&format!("/proc/{pid}/cmdline"));
                let first = cmdline
                    .as_deref()
                    .and_then(|text| text.split('\0').next())
                    .unwrap_or("");
                if !same_program(table, pid, first) {
                    continue;
                }
                // Nor on one with no command line at all, unless its row
                // shows that, in brackets: it has exited, and its parent has
                // not collected it yet.
                if cmdline.as_deref() == Some("")
                    && !table.get(&pid).is_some_and(|r| r.command.starts_with('['))
                {
                    continue;
                }
                let after = stat.rfind(')').map_or(0, |i| i + 1);
                let ticks = stat[after..]
                    .split(' ')
                    .nth(20)
                    .filter(|t| !t.is_empty() && t.chars().all(|c| c.is_ascii_digit()));
                let started_ms = match (boot, ticks) {
                    (Some(boot), Some(ticks)) => ticks
                        .parse::<f64>()
                        .ok()
                        .map(|ticks| boot * 1000.0 + ticks * 10.0),
                    _ => None,
                };
                let env = self
                    .read_text(&format!("/proc/{pid}/environ"))
                    .map(|text| parse_environ(&text));
                details.insert(
                    pid,
                    Details {
                        tty: table.get(&pid).and_then(|r| r.tty.clone()),
                        started_ms,
                        env,
                    },
                );
            }
            return details;
        }
        let out = self.lenient(&*self.ps, &ps_details_argv(pids));
        for (pid, rest) in pid_lines(&out) {
            let Some((tty, start, line)) = details_line(rest) else {
                continue;
            };
            // The environment follows the command line. A line that no
            // longer starts with it is a process that replaced itself
            // between the two reads: nothing on it is trusted.
            let Some(command) = table.get(&pid).map(|r| r.command.as_str()) else {
                continue;
            };
            if !starts_with_whole(line, command) {
                continue;
            }
            let env = parse_ps_environment(&line[command.len()..]);
            details.insert(
                pid,
                Details {
                    tty: tty_path(tty),
                    started_ms: lstart_ms(&start),
                    // `ps` prints no environment for another user's process.
                    env: (!env.is_empty()).then_some(env),
                },
            );
        }
        details
    }
}

/// Whether a process whose first argument is now `first` can still be the
/// one the table showed for `pid`. A row that does not start with the
/// program is a process that replaced itself, or another one that got the
/// pid.
fn same_program(table: &Table, pid: u32, first: &str) -> bool {
    table
        .get(&pid)
        .is_some_and(|row| starts_with_whole(&row.command, first))
}

/// Whether `text` starts with `start` and goes on, if at all, with a space:
/// `node` does not start `nodemon x.js`. An empty `start` starts anything.
fn starts_with_whole(text: &str, start: &str) -> bool {
    text.strip_prefix(start)
        .is_some_and(|rest| start.is_empty() || rest.is_empty() || rest.starts_with(' '))
}

/// The most words of a command line tried as a program path that holds
/// spaces.
const MAX_PATH_WORDS: usize = 8;

/// Whether a command line whose first argument is `first` could be a
/// harness's, session or not.
fn names_harness(first: &str, rest: &[String]) -> bool {
    let mut argv = vec![first];
    argv.extend(rest.iter().map(String::as_str));
    harness_of_command(&argv).is_some() || harness_of_command(&[first]).is_some()
}

/// The harness processes in the table. `ps` joins the arguments with spaces,
/// which hides two things: where a program path that holds a space ends
/// (`…/Application Support/…/claude`), and whether the word after the program
/// is a subcommand or the start of a prompt (`claude update` and `claude
/// "update the changelog"`). A row either could change is settled by what is
/// known exactly about it ([`settled`]).
fn harness_rows(table: &Table, reader: &ProcessReader<'_>) -> Vec<Found> {
    let mut found: HashMap<u32, Found> = HashMap::new();
    let mut unsure: Vec<&ProcessRow> = Vec::new();
    for row in table.values() {
        let argv = words(&row.command);
        let Some((first, rest)) = argv.split_first() else {
            continue;
        };
        let spaced = row.command.starts_with('/') && !rest.is_empty();
        if let Some(harness) = harness_of_command(&argv)
            && !spaced
        {
            found.insert(
                row.pid,
                Found {
                    pid: row.pid,
                    harness,
                    argv,
                },
            );
            continue;
        }
        let could_be = names_harness(first, rest)
            || (spaced
                && (1..argv.len().min(MAX_PATH_WORDS))
                    .any(|n| names_harness(&argv[..=n].join(" "), &argv[n + 1..])));
        if could_be {
            unsure.push(row);
        }
    }
    if !unsure.is_empty() {
        let pids: Vec<u32> = unsure.iter().map(|r| r.pid).collect();
        let exact = reader.exact(&pids, table);
        for row in unsure {
            if let Some(hit) = exact.get(&row.pid).and_then(|known| settled(row, known)) {
                found.insert(row.pid, hit);
            }
        }
    }
    // Table order.
    table.keys().filter_map(|pid| found.remove(pid)).collect()
}

/// Which harness session a row is, or `None`, from what is known exactly
/// about its command line. With every argument known (Linux) that is
/// [`harness_of_command`]'s answer. With the first argument alone (macOS)
/// the rest is still words, and a row that names a subcommand which runs no
/// session is taken for a session started with a prompt when it
/// [`reads_as_prompt`].
fn settled(row: &ProcessRow, known: &Exact) -> Option<Found> {
    if let Some(argv) = &known.argv {
        return harness_of_command(argv).map(|harness| Found {
            pid: row.pid,
            harness,
            argv: argv.clone(),
        });
    }
    let after = row.command.strip_prefix(known.first.as_str())?;
    let mut argv = vec![known.first.clone()];
    argv.extend(words(after));
    let harness = harness_of_command(&argv).or_else(|| {
        reads_as_prompt(&argv, known.tty.as_deref())
            .then(|| harness_of_command(&[known.first.as_str()]))
            .flatten()
    })?;
    Some(Found {
        pid: row.pid,
        harness,
        argv,
    })
}

/// Whether a command line whose second word is a subcommand's name reads as
/// a prompt that starts with that word: the process is on a terminal, at
/// least two more words follow, and none of them is a flag. `claude update
/// the changelog` does; `claude mcp serve`, `opencode serve --port 4096` and
/// a background `codex app-server daemon run` do not.
fn reads_as_prompt(argv: &[String], tty: Option<&str>) -> bool {
    tty.is_some() && argv.len() >= 4 && !argv[2..].iter().any(|w| w.starts_with('-'))
}

/// `pids` and every process above them, the first process of the machine
/// left out.
fn with_ancestors(pids: &[u32], table: &Table) -> Vec<u32> {
    let mut all = IndexSet::new();
    for &pid in pids {
        let mut at = Some(pid);
        while let Some(p) = at {
            if p <= 1 || !all.insert(p) {
                break;
            }
            at = table.get(&p).map(|r| r.ppid);
        }
    }
    all.into_iter().collect()
}

/// The listed panes by terminal, by process id, and by host and handle.
#[derive(Default)]
struct PaneIndex {
    by_tty: HashMap<String, Pane>,
    by_pid: HashMap<u32, Pane>,
    by_handle: HashMap<(HostName, String), Pane>,
}

/// The listed panes. A pane without a handle cannot be named, so it is left
/// out. A session that is not alive is a dead tmux pane, or a pane whose app
/// recognises no agent in it. Nothing runs in a dead pane, and the terminal
/// and the process id it had may by now be another's, so it is found by
/// neither. tmux is the host that has one, and it reports the terminal.
fn pane_index(hosts: &IndexMap<HostName, SessionListing>) -> PaneIndex {
    let mut index = PaneIndex::default();
    for (&host, listing) in hosts {
        for s in &listing.sessions {
            let Some(handle) = s.handle.clone().flatten() else {
                continue;
            };
            let pane = Pane {
                host,
                handle: handle.clone(),
                tty: s.tty.clone().flatten(),
            };
            if !s.alive && pane.tty.is_some() {
                continue;
            }
            index.by_handle.insert((host, handle), pane.clone());
            if let Some(tty) = &pane.tty {
                index
                    .by_tty
                    .entry(tty.clone())
                    .or_insert_with(|| pane.clone());
            }
            if let Some(Some(pid)) = s.pid {
                index.by_pid.entry(pid).or_insert(pane);
            }
        }
    }
    index
}

/// A host that marks its panes in the environment: the host and the
/// variable.
struct Mark {
    host: HostName,
    env: String,
}

/// The pane a host's mark places the process in. Everything started from a
/// pane inherits its mark, a multiplexer's server and the panes of that
/// server included, and those are not the host's pane. So the mark is
/// followed up to the topmost process that carries it, the pane's own, and
/// the process is in the pane when it is on that process's terminal or has
/// none.
fn pane_of_mark<'p>(
    pid: u32,
    tty: Option<&str>,
    marks: &[Mark],
    details: &HashMap<u32, Details>,
    table: &Table,
    by_handle: &'p HashMap<(HostName, String), Pane>,
) -> Option<&'p Pane> {
    for mark in marks {
        let Some(value) = details.get(&pid).and_then(|d| d.var(&mark.env)) else {
            continue;
        };
        let Some(pane) = by_handle.get(&(mark.host, value.to_string())) else {
            continue;
        };
        let mut top = pid;
        let mut seen = HashSet::from([pid]);
        while let Some(up) = table.get(&top).map(|r| r.ppid) {
            if seen.contains(&up) || details.get(&up).and_then(|d| d.var(&mark.env)) != Some(value)
            {
                break;
            }
            seen.insert(up);
            top = up;
        }
        let pane_tty = details.get(&top).and_then(|d| d.tty.as_deref());
        if let Some(pane_tty) = pane_tty
            && tty.is_none_or(|t| t == pane_tty)
        {
            return Some(pane);
        }
    }
    None
}

/// The pane whose process is `pid` or the nearest one above it. A pane on
/// another terminal than the process is passed over: an app started from a
/// pane is above every process in the app's own terminals.
fn pane_of_ancestor<'p>(
    pid: u32,
    tty: Option<&str>,
    table: &Table,
    by_pid: &'p HashMap<u32, Pane>,
) -> Option<&'p Pane> {
    let mut seen = HashSet::new();
    let mut at = Some(pid);
    while let Some(p) = at {
        if p == 0 || seen.contains(&p) {
            break;
        }
        if let Some(pane) = by_pid.get(&p)
            && (pane.tty.is_none() || tty.is_none() || pane.tty.as_deref() == tty)
        {
            return Some(pane);
        }
        seen.insert(p);
        at = table.get(&p).map(|r| r.ppid);
    }
    None
}

/// Each host's listing with `processes` on the sessions whose pane can be
/// matched: one with a `pid` or a `tty`, and every pane of a host in
/// `marked`. The rest are returned as they came.
fn with_processes(
    hosts: IndexMap<HostName, SessionListing>,
    marked: &HashSet<HostName>,
    processes: &[HarnessProcess],
) -> IndexMap<HostName, SessionListing> {
    hosts
        .into_iter()
        .map(|(host, listing)| {
            let sessions = listing
                .sessions
                .into_iter()
                .map(|s| {
                    let Some(handle) = s.handle.clone().flatten() else {
                        return s;
                    };
                    let matchable = matches!(s.pid, Some(Some(_)))
                        || matches!(s.tty, Some(Some(_)))
                        || marked.contains(&host);
                    if !matchable {
                        return s;
                    }
                    let mine = processes
                        .iter()
                        .filter(|p| p.host == Some(host) && p.handle.as_deref() == Some(&handle))
                        .cloned()
                        .collect();
                    FoundSession {
                        processes: Some(mine),
                        ..s
                    }
                })
                .collect();
            (
                host,
                SessionListing {
                    sessions,
                    complete: listing.complete,
                },
            )
        })
        .collect()
}

/// How long before its process started a record may say it began and still
/// be that process's.
const RECORD_START_SLACK_MS: f64 = 5_000.0;

/// The conversation id in the file the harness keeps for the process, or
/// `None`: the harness keeps none, the file is not there yet (Claude Code
/// writes it once the folder is trusted), or it was left by an earlier
/// process with the same pid. The file is looked for under the process's own
/// home and environment, which can move it (`CLAUDE_CONFIG_DIR`).
fn recorded_conversation_id(
    harness: BuiltinHarness,
    pid: u32,
    own: Option<&Details>,
    reader: &ProcessReader<'_>,
) -> Option<String> {
    let keys = locations(harness).process_record.as_ref()?;
    let env = own.and_then(|d| d.env.as_ref());
    let opts = reader.opts;
    let ctx = LocationContext {
        home: Some(
            env.and_then(|e| e.get("HOME").cloned())
                .or_else(|| opts.home.clone())
                .unwrap_or_else(|| home_dir().to_string_lossy().into_owned()),
        ),
        env: match env {
            Some(e) => e.iter().map(|(k, v)| (k.clone(), v.clone())).collect(),
            None => opts.env.clone().unwrap_or_else(|| {
                std::env::vars_os()
                    .filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)))
                    .collect()
            }),
        },
        ..LocationContext::default()
    };
    let path = process_record_path(harness, pid, &ctx)?;
    let record = parse_json(&reader.read_text(&path)?)?;
    let record = record.as_object()?;
    if let Some(wrote) = record.get(&keys.pid_field).and_then(Value::as_f64)
        && wrote != f64::from(pid)
    {
        return None;
    }
    // A record began once its process had started. One from before is an
    // earlier process's.
    let began = record.get(&keys.started_field).and_then(Value::as_f64);
    if let (Some(began), Some(started)) = (began, own.and_then(|d| d.started_ms))
        && began < started - RECORD_START_SLACK_MS
    {
        return None;
    }
    non_empty(record.get(&keys.id_field)).map(String::from)
}

/// The listing of each host that is available and has the `list` part, by
/// host name.
fn list_hosts(hosts: &[&dyn Host]) -> IndexMap<HostName, SessionListing> {
    let mut listings = IndexMap::new();
    for host in hosts {
        let Some(list) = host.list_part() else {
            continue;
        };
        if !host.available() {
            continue;
        }
        listings.insert(host.name(), list.list());
    }
    listings
}

/// The harness processes running on this machine, read-only. Each has its
/// harness, pid, working folder, terminal, the harness's own conversation id
/// where it can be read, and the session id it was opened for when this
/// package opened it. A process that runs in a pane one of `hosts` lists
/// also has that host's name and the pane's handle, and each listed session
/// has the `processes` in its pane, so the two listings can be merged without
/// counting a session twice. Each host that is available and has the `list`
/// part is asked once.
///
/// macOS and Linux. On Windows, and when `ps` fails, `complete` is false and
/// no process is listed. Never panics on what it reads.
///
/// ```no_run
/// use agent_seat::{ListHarnessProcessesOptions, list_harness_processes};
///
/// let listing = list_harness_processes(&[], &ListHarnessProcessesOptions::default());
/// for p in &listing.processes {
///     println!("{} {} {:?}", p.harness, p.pid, p.cwd);
/// }
/// ```
///
/// **Experimental**: placing a process in a host's pane has been run on macOS
/// only, and the file Claude Code keeps per process is not documented.
pub fn list_harness_processes(
    hosts: &[&dyn Host],
    opts: &ListHarnessProcessesOptions,
) -> HarnessProcessListing {
    let platform = opts.platform.clone().unwrap_or_else(Platform::current);
    let listings = list_hosts(hosts);
    // A host that marks its panes in the environment, and was listed.
    let marks: Vec<Mark> = hosts
        .iter()
        .filter(|h| listings.contains_key(&h.name()))
        .filter_map(|h| {
            Some(Mark {
                host: h.name(),
                env: h.pane_env()?.to_string(),
            })
        })
        .collect();
    if platform != Platform::Darwin && platform != Platform::Linux {
        return HarnessProcessListing {
            processes: Vec::new(),
            complete: false,
            hosts: listings,
        };
    }
    let reader = ProcessReader::new(platform, opts);
    let Some(table) = reader.table() else {
        return HarnessProcessListing {
            processes: Vec::new(),
            complete: false,
            hosts: listings,
        };
    };
    let found = harness_rows(&table, &reader);
    let marking: HashSet<HostName> = marks.iter().map(|m| m.host).collect();
    if found.is_empty() {
        return HarnessProcessListing {
            processes: Vec::new(),
            complete: true,
            hosts: with_processes(listings, &marking, &[]),
        };
    }

    // The environment of an ancestor is read only to follow a host's mark up
    // to its pane.
    let pids: Vec<u32> = found.iter().map(|f| f.pid).collect();
    let asked = if marks.is_empty() {
        pids.clone()
    } else {
        with_ancestors(&pids, &table)
    };
    let details = reader.details(&asked, &table);
    let cwds = reader.cwds(&pids);
    let panes = pane_index(&listings);

    let processes: Vec<HarnessProcess> = found
        .iter()
        .map(|f| {
            let row = &table[&f.pid];
            let own = details.get(&f.pid);
            let tty = own.and_then(|d| d.tty.clone());
            let pane = tty
                .as_ref()
                .and_then(|t| panes.by_tty.get(t))
                .or_else(|| {
                    pane_of_mark(
                        f.pid,
                        tty.as_deref(),
                        &marks,
                        &details,
                        &table,
                        &panes.by_handle,
                    )
                })
                .or_else(|| pane_of_ancestor(f.pid, tty.as_deref(), &table, &panes.by_pid));
            HarnessProcess {
                harness: f.harness.as_str().to_string(),
                pid: f.pid,
                ppid: row.ppid,
                cwd: cwds.get(&f.pid).cloned(),
                tty,
                conversation_id: recorded_conversation_id(f.harness, f.pid, own, &reader).or_else(
                    || session_id_from_argv(f.harness.as_str(), &f.argv).map(String::from),
                ),
                session_id: own
                    .and_then(|d| d.var(SESSION_ID_ENV))
                    .filter(|s| !s.is_empty())
                    .map(String::from),
                env: opts.env_keys.as_ref().map(|keys| {
                    keys.iter()
                        .filter_map(|key| Some((key.clone(), own?.var(key)?.to_string())))
                        .collect()
                }),
                host: pane.map(|p| p.host),
                handle: pane.map(|p| p.handle.clone()),
            }
        })
        .collect();
    // A mark is in the environment. With one process's unread, "no harness in
    // this pane" is not known.
    let every_env_read = pids
        .iter()
        .all(|pid| details.get(pid).is_some_and(|d| d.env.is_some()));
    let marked = if every_env_read {
        marking
    } else {
        HashSet::new()
    };
    HarnessProcessListing {
        complete: true,
        hosts: with_processes(listings, &marked, &processes),
        processes,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_environment_runs_each_value_to_the_next_name() {
        let env = parse_ps_environment(" HOME=/Users/me A B=x y PATH=/bin HOME=/other  ");
        assert_eq!(env["HOME"], "/Users/me A");
        assert_eq!(env["B"], "x y");
        assert_eq!(env["PATH"], "/bin");
        assert_eq!(
            parse_ps_environment("X=1").get("X").map(String::as_str),
            Some("1")
        );
        assert!(parse_ps_environment("no names here").is_empty());
    }

    #[test]
    fn lstart_is_read_as_utc() {
        let words = ["Thu", "Jan", "1", "00:00:10", "1970"];
        assert_eq!(lstart_ms(&words), Some(10_000.0));
        let words = ["Sun", "Dec", "6", "12:30:00", "2026"];
        assert_eq!(lstart_ms(&words), Some(1_796_560_200_000.0));
    }

    #[test]
    fn a_terminal_name_of_question_marks_is_none() {
        assert_eq!(tty_path("??"), None);
        assert_eq!(tty_path("ttys012").as_deref(), Some("/dev/ttys012"));
    }

    #[test]
    fn the_table_keeps_the_command_line_whole() {
        let t = parse_process_table(
            "  10     1 /bin/claude --resume x\nbad\n",
            &Platform::Darwin,
        );
        assert_eq!(t[&10].command, "/bin/claude --resume x");
        let t = parse_process_table("  10 1 pts/3 claude\n11 1 ?  codex\n", &Platform::Linux);
        assert_eq!(t[&10].tty.as_deref(), Some("/dev/pts/3"));
        assert_eq!(t[&11].tty, None);
        assert_eq!(t[&11].command, "codex");
    }

    #[test]
    fn only_spaces_part_the_columns_and_a_command_line_may_hold_anything() {
        let t = parse_process_table(
            "10 1 \u{a0}odd one\n11 1 pi a\u{2028}b\r\n",
            &Platform::Darwin,
        );
        assert_eq!(t[&10].command, "\u{a0}odd one");
        assert_eq!(t[&11].command, "pi a\u{2028}b\r");
        assert_eq!(pid_lines("7 a\u{2029}b\n"), [(7, "a\u{2029}b")]);
        assert_eq!(word_and_rest("??  \u{a0}x"), Some(("??", "\u{a0}x")));
    }

    #[test]
    fn words_part_at_ascii_whitespace_alone() {
        assert_eq!(
            words("pi  4.05\u{202f}PM.png\ta\u{a0}b "),
            ["pi", "4.05\u{202f}PM.png", "a\u{a0}b"]
        );
        let env = parse_ps_environment(" A=x\u{a0}B=y C=z\u{202f} ");
        assert_eq!(env["A"], "x\u{a0}B=y");
        assert_eq!(env["C"], "z\u{202f}");
        assert_eq!(env.len(), 2);
    }

    #[test]
    fn the_first_of_two_values_for_a_name_is_kept() {
        let env = parse_environ("X=first\0X=second\0E=\0=bad\0bare\0");
        assert_eq!(env["X"], "first");
        assert_eq!(env["E"], "");
        assert_eq!(env.len(), 2);
    }

    #[test]
    fn a_program_whose_name_starts_with_another_is_another_program() {
        assert!(starts_with_whole("node x.js", "node"));
        assert!(starts_with_whole("node", "node"));
        assert!(starts_with_whole("node", ""));
        assert!(!starts_with_whole("nodemon x.js", "node"));
        assert!(!starts_with_whole("node", "nodemon"));
    }

    /// What `details` reads of pid 7 on Linux, with this row and command line.
    fn linux_details(command: &str, cmdline: Option<&'static str>) -> Option<Details> {
        let table = parse_process_table(&format!("7 1 pts/1 {command}\n"), &Platform::Linux);
        let opts = ListHarnessProcessesOptions {
            read_text: Some(Arc::new(move |path: &str| match path {
                "/proc/7/stat" => Some("7 (x) S 1".to_string()),
                "/proc/7/cmdline" => cmdline.map(String::from),
                _ => None,
            })),
            ..Default::default()
        };
        ProcessReader::new(Platform::Linux, &opts)
            .details(&[7], &table)
            .remove(&7)
    }

    #[test]
    fn a_process_that_has_exited_or_replaced_itself_has_no_details() {
        assert!(linux_details("node x.js", Some("node\0x.js\0")).is_some());
        assert!(linux_details("nodemon x.js", Some("node\0y.js\0")).is_none());
        // Exited, and not collected by its parent yet.
        assert!(linux_details("node x.js", Some("")).is_none());
        // A row in brackets had no command line when the table was read.
        assert!(linux_details("[node] <defunct>", Some("")).is_some());
        // Unread is not empty.
        assert!(linux_details("node x.js", None).is_some());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_process_with_bytes_that_are_not_utf8_is_read() {
        use std::ffi::OsStr;
        use std::os::unix::ffi::OsStrExt as _;
        let mut child = std::process::Command::new("sleep")
            .arg("30")
            .env("AGENT_SEAT_SESSION_ID", "s-1")
            .env("NOT_UTF8", OsStr::from_bytes(b"a\xffb"))
            .spawn()
            .expect("sleep runs");
        let pid = child.id();
        let opts = ListHarnessProcessesOptions::default();
        let table = parse_process_table(&format!("{pid} 1 ? sleep 30\n"), &Platform::Linux);
        // The child is `sleep` once it has replaced the test's own program.
        let details = (0..200).find_map(|_| {
            crate::util::sleep_ms(10);
            ProcessReader::new(Platform::Linux, &opts)
                .details(&[pid], &table)
                .remove(&pid)
        });
        child.kill().expect("the child ends");
        child.wait().expect("the child is collected");
        let details = details.expect("the process is read");
        assert_eq!(details.var("AGENT_SEAT_SESSION_ID"), Some("s-1"));
        assert_eq!(details.var("NOT_UTF8"), Some("a\u{fffd}b"));
    }
}
