//! tmux: a detached session on the cwd running a command, found again by a
//! name bound to the caller's session id.
//!
//! tmux has no worktree registry, and a session name must be unique
//! server-wide. It is chosen here, once: the caller's own
//! ([`CommandRequest::name`]), made to fit, or else one derived from the
//! session id ([`tmux_id_session_name`]), so two sessions in one worktree get
//! two tmux sessions. The id is also stored on the session
//! ([`TMUX_SESSION_ID_OPTION`]), and later parts find the session by that
//! derived name or that stored id. A request without an id (or a session
//! opened before this binding existed) falls back to the name derived from
//! the cwd ([`tmux_session_name`]). `close`, `interrupt` and `retitle` with an
//! id never fall back.

use base64::Engine;
use command_seam::{failure_text, ran, shell_join};

use crate::codex::{Clock, Sleep};
use crate::contract::*;
use crate::harness::{command_argv, session_via_terminal};
use crate::hosts::{
    Probe, Runner, delivery, focus_failure, focus_move, never_exited, opts, quiet_run,
    resolve_runner, run, stderr, stdout, strs,
};
use crate::util::{
    now_ms, on_path, one_line, safe_name, session_id_slug, short_hash, sleep_ms, tmpdir,
};

/// The cwd-derived session name, `sd-<12 hex of sha256(cwd)>`: stable for a
/// cwd, and the name every session had before addressing by id. tmux names
/// must match `[A-Za-z0-9_-]`; hashing sidesteps its silent rewriting.
///
/// Experimental: an `attach` part is planned to replace the attach helpers.
pub fn tmux_session_name(cwd: &str) -> String {
    format!("sd-{}", short_hash(cwd, 12))
}

/// The session name bound to a caller session id: `sd-` and
/// [`session_id_slug`] with 8 hex digits. The single
/// source of the name: an attach must call this rather than rebuild it.
///
/// Experimental: an `attach` part is planned to replace the attach helpers.
pub fn tmux_id_session_name(session_id: &str) -> String {
    format!("sd-{}", session_id_slug(session_id, 8))
}

/// The name of a visible run's session: `sd-` and the run id (anything
/// outside `[A-Za-z0-9_-]` rewritten to `_`), then, with a caller session
/// id, `-` and the same id part as [`tmux_id_session_name`].
pub fn tmux_run_session_name(run_id: &str, session_id: Option<&str>) -> String {
    let id = session_id.map_or(String::new(), |s| format!("-{}", session_id_slug(s, 8)));
    format!("sd-{}{id}", safe_name(run_id))
}

/// The longest tmux session name made from a caller's, before a suffix for
/// one that is taken.
const MAX_NAME_LENGTH: usize = 64;

/// How many names are tried for a caller's name that is taken: it, then `-2`,
/// `-3` and so on.
const MAX_NAME_TRIES: u32 = 100;

/// A caller's name as a tmux session name: anything outside `[A-Za-z0-9_-]`
/// becomes `-` (tmux would silently rewrite `.` and `:`), cut to
/// [`MAX_NAME_LENGTH`]. `None` for no name or an empty one, which leaves the
/// name to [`requested_name`].
fn caller_name(name: Option<&str>) -> Option<String> {
    let safe = |c: char| match c {
        'A'..='Z' | 'a'..='z' | '0'..='9' | '_' | '-' => c,
        _ => '-',
    };
    name.filter(|n| !n.is_empty())
        .map(|n| n.chars().take(MAX_NAME_LENGTH).map(safe).collect())
}

/// The name a launch asks for: the caller's own, else a waiting run's, else
/// its session id's, else the cwd's.
fn requested_name(req: &CommandRequest) -> String {
    if let Some(named) = caller_name(req.name.as_deref()) {
        return named;
    }
    let session_id = req.session_id.as_deref();
    if let Some(run_id) = req.wait.as_ref().and_then(|w| w.run_id.as_deref()) {
        return tmux_run_session_name(run_id, session_id);
    }
    session_id.map_or_else(|| tmux_session_name(&req.cwd), tmux_id_session_name)
}

/// A `-t` target naming session `name` exactly (a bare name also matches a
/// session whose name starts with it).
fn session_target(name: &str) -> String {
    format!("={name}")
}

/// A `-t` target for the active pane of the session named exactly `name`.
fn pane_target(name: &str) -> String {
    format!("={name}:")
}

/// The command a session runs, as tmux arguments. tmux splits its command
/// line on an argument ending in `;`, and gives a command of one word to its
/// shell, which would split a path that holds a space. In both cases the
/// whole command goes as one shell string, `exec <quoted argv>`. A lone word
/// the shell reads as it stands goes as it is.
fn session_command(argv: Vec<String>) -> Vec<String> {
    let split = argv.iter().any(|a| a.ends_with(';'));
    if split || (argv.len() == 1 && shell_join(&argv) != argv[0]) {
        vec![format!("exec {}", shell_join(&argv))]
    } else {
        argv
    }
}

/// The tmux user option on a session that holds the caller's session id,
/// base64url-encoded.
pub const TMUX_SESSION_ID_OPTION: &str = "@agent-seat-session";

/// A session id as text tmux stores and prints unchanged.
fn encode_session_id(session_id: &str) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(session_id.as_bytes())
}

/// The session id in a [`TMUX_SESSION_ID_OPTION`] value, `None` when empty.
/// Lenient as Node's `base64url` decoding: either alphabet, padding and
/// anything after it ignored, a dangling sixth-bit group dropped.
fn decode_session_id(value: &str) -> Option<String> {
    if value.is_empty() {
        return None;
    }
    let mut bits: u32 = 0;
    let mut nbits = 0;
    let mut out = Vec::new();
    for c in value.chars() {
        let v = match c {
            'A'..='Z' => c as u32 - 'A' as u32,
            'a'..='z' => c as u32 - 'a' as u32 + 26,
            '0'..='9' => c as u32 - '0' as u32 + 52,
            '+' | '-' => 62,
            '/' | '_' => 63,
            '=' => break,
            c if c.is_whitespace() => continue,
            _ => break,
        };
        bits = (bits << 6) | v;
        nbits += 6;
        if nbits >= 8 {
            nbits -= 8;
            out.push(((bits >> nbits) & 0xff) as u8);
        }
    }
    Some(String::from_utf8_lossy(&out).into_owned())
}

/// Argv for `tmux new-session`: detached, named, in the cwd, `--` before the
/// command, with the options it needs set in the same invocation (a waiting
/// launch keeps the dead pane; a launch with a session id records the id).
///
/// # Errors
/// The errors of [`command_argv`].
pub fn tmux_create_argv(req: &CommandRequest) -> Result<Vec<String>, HostError> {
    create_argv(req, &requested_name(req))
}

/// [`tmux_create_argv`] with the session named `name`.
fn create_argv(req: &CommandRequest, name: &str) -> Result<Vec<String>, HostError> {
    let mut argv = strs(["new-session", "-d", "-s"]);
    argv.extend([name.into(), "-c".into(), req.cwd.clone(), "--".into()]);
    argv.extend(session_command(command_argv(req, &Platform::current())?));
    // A caller's name can be one tmux reads as something else (`1` is a
    // window's index), so it is given as an exact target. The names made here
    // cannot.
    let target = match caller_name(req.name.as_deref()) {
        Some(_) => pane_target(name),
        None => name.to_string(),
    };
    let option = |argv: &mut Vec<String>, key: &str, value: String| {
        argv.extend([
            ";".into(),
            "set-option".into(),
            "-t".into(),
            target.clone(),
            key.into(),
            value,
        ]);
    };
    if req.wait.is_some() {
        option(&mut argv, "remain-on-exit", "on".into());
    }
    if let Some(id) = &req.session_id {
        option(&mut argv, TMUX_SESSION_ID_OPTION, encode_session_id(id));
    }
    Ok(argv)
}

/// Argv for the wait poll: `<pane_dead> <pane_dead_status>` of the pane.
pub fn tmux_pane_status_argv(name: &str) -> Vec<String> {
    vec![
        "display-message".into(),
        "-p".into(),
        "-t".into(),
        pane_target(name),
        "#{pane_dead} #{pane_dead_status}".into(),
    ]
}

/// The buffer name a send to session `name` uses.
fn tmux_buffer_name(name: &str) -> String {
    format!("{name}-buf")
}

/// Argv for `load-buffer`, which reads the text from stdin.
pub fn tmux_load_buffer_argv(name: &str) -> Vec<String> {
    vec![
        "load-buffer".into(),
        "-b".into(),
        tmux_buffer_name(name),
        "-".into(),
    ]
}

/// Argv for `paste-buffer`: bracketed, deleting the buffer after.
pub fn tmux_paste_buffer_argv(name: &str) -> Vec<String> {
    vec![
        "paste-buffer".into(),
        "-p".into(),
        "-d".into(),
        "-b".into(),
        tmux_buffer_name(name),
        "-t".into(),
        pane_target(name),
    ]
}

/// Argv for the `send-keys … Enter` that submits the pasted text.
pub fn tmux_send_enter_argv(name: &str) -> Vec<String> {
    vec![
        "send-keys".into(),
        "-t".into(),
        pane_target(name),
        "Enter".into(),
    ]
}

/// Argv for `tmux has-session`: exit 0 when the session exists.
pub fn tmux_has_session_argv(name: &str) -> Vec<String> {
    vec!["has-session".into(), "-t".into(), session_target(name)]
}

/// Argv for `tmux attach-session`, from outside any tmux client.
///
/// Experimental: an `attach` part is planned to replace the attach helpers.
pub fn tmux_attach_argv(name: &str) -> Vec<String> {
    vec!["attach-session".into(), "-t".into(), session_target(name)]
}

/// Argv for `tmux switch-client`, from inside a tmux client (`$TMUX` set).
///
/// Experimental: an `attach` part is planned to replace the attach helpers.
pub fn tmux_switch_client_argv(name: &str) -> Vec<String> {
    vec!["switch-client".into(), "-t".into(), session_target(name)]
}

/// Argv for `tmux list-sessions`, one name per line.
pub fn tmux_list_sessions_argv() -> Vec<String> {
    strs(["list-sessions", "-F", "#{session_name}"])
}

/// Argv for the lookup by session id: per session, its name and its
/// [`TMUX_SESSION_ID_OPTION`], separated by a tab, in UTF-8 whatever the
/// locale (`-u`).
fn session_ids_argv() -> Vec<String> {
    let mut argv = strs(["-u", "list-sessions", "-F"]);
    argv.push(format!("#{{session_name}}\t#{{{TMUX_SESSION_ID_OPTION}}}"));
    argv
}

/// What is read about a session's current pane: the process tmux started in
/// it, its terminal device, and the window's name (last, as the only field a
/// person writes). tmux names a window after the program in it until a
/// person renames it.
const TMUX_PANE_FORMAT: &str = "#{pane_pid}\t#{pane_tty}\t#{window_name}";

/// Argv that prints, tab-separated, the process tmux started in a session's
/// current pane, the pane's terminal device and the name of its window (the
/// title tmux shows). For a session that does not exist it prints an empty
/// line and exits 0.
pub fn tmux_pane_argv(name: &str) -> Vec<String> {
    vec![
        "-u".into(),
        "display-message".into(),
        "-p".into(),
        "-t".into(),
        pane_target(name),
        TMUX_PANE_FORMAT.into(),
    ]
}

/// [`tmux_has_session_argv`] and [`tmux_pane_argv`] in one tmux call: it
/// fails when the session does not exist, and prints the pane's line when it
/// does.
pub fn tmux_live_pane_argv(name: &str) -> Vec<String> {
    let mut argv = vec![
        "-u".into(),
        "has-session".into(),
        "-t".into(),
        session_target(name),
        ";".into(),
    ];
    argv.extend(tmux_pane_argv(name).into_iter().skip(1));
    argv
}

/// `argv` (of [`tmux_pane_argv`] or [`tmux_live_pane_argv`]) with a second
/// line printed after the pane's: `1` when the pane is dead.
fn with_pane_dead(mut argv: Vec<String>, name: &str) -> Vec<String> {
    argv.extend(strs([";", "display-message", "-p", "-t"]));
    argv.extend([pane_target(name), "#{pane_dead}".into()]);
    argv
}

/// The `pid`, `tty` and `title` of a pane, from the three fields tmux
/// printed for it.
struct PaneFields {
    pid: Option<u32>,
    tty: Option<String>,
    title: Option<String>,
}

impl PaneFields {
    fn of(pid: &str, tty: &str, title: &str) -> Self {
        let non_empty = |s: &str| (!s.is_empty()).then(|| s.to_string());
        Self {
            pid: (!pid.is_empty() && pid.bytes().all(|b| b.is_ascii_digit()))
                .then(|| pid.parse().ok())
                .flatten(),
            tty: non_empty(tty),
            title: non_empty(title),
        }
    }

    /// The fields of the first line of [`tmux_pane_argv`]'s output; all
    /// `None` for no line.
    fn of_line(line: &str) -> Self {
        let mut parts = line.splitn(3, '\t');
        let pid = parts.next().unwrap_or_default();
        let tty = parts.next().unwrap_or_default();
        Self::of(pid, tty, parts.next().unwrap_or_default())
    }

    fn apply(self, found: &mut FoundSession) {
        found.pid = Some(self.pid);
        found.tty = Some(self.tty);
        found.title = Some(self.title);
    }
}

/// Argv for the `list` part: per session, tab-separated, its name, whether
/// its active pane is dead, its [`TMUX_SESSION_ID_OPTION`], the process tmux
/// started in that pane and the pane's terminal device, the name of its
/// current window and the folder the session was opened in (last, since only
/// a path may hold a tab), in UTF-8 whatever the locale (`-u`).
pub fn tmux_list_all_argv() -> Vec<String> {
    vec![
        "-u".into(),
        "list-sessions".into(),
        "-F".into(),
        format!(
            "#{{session_name}}\t#{{pane_dead}}\t#{{{TMUX_SESSION_ID_OPTION}}}\t{TMUX_PANE_FORMAT}\t#{{session_path}}"
        ),
    ]
}

/// Parses [`tmux_list_all_argv`]'s output. A line not in the format is left out.
pub fn parse_tmux_sessions(stdout: &str) -> Vec<FoundSession> {
    read_tmux_sessions(stdout).sessions
}

fn read_tmux_sessions(stdout: &str) -> SessionListing {
    let mut sessions = Vec::new();
    let mut complete = true;
    for line in stdout.split('\n') {
        if line.is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split('\t').collect();
        if parts.len() < 7 || parts[0].is_empty() {
            complete = false;
            continue;
        }
        // The window name, then the path. The path is absolute, so it starts
        // at the first tab followed by `/`: a name that held a tab (an older
        // tmux) would not shift it.
        let tail = parts[5..].join("\t");
        let cut = tail
            .find("\t/")
            .or_else(|| tail.find('\t'))
            .unwrap_or_default();
        let mut found = FoundSession {
            cwd: tail[cut + 1..].to_string(),
            harness: None,
            alive: parts[1] != "1",
            last_output_at: None,
            handle: Some(Some(parts[0].to_string())),
            session_id: Some(decode_session_id(parts[2])),
            ..Default::default()
        };
        PaneFields::of(parts[3], parts[4], &tail[..cut]).apply(&mut found);
        sessions.push(found);
    }
    SessionListing { sessions, complete }
}

/// Whether a failed tmux call says there is no server at all.
fn no_tmux_server(stderr: &str) -> bool {
    if stderr.contains("no server running on ") {
        return true;
    }
    stderr.lines().any(|l| {
        l.find("error connecting to ")
            .is_some_and(|at| l[at..].contains("(No such file or directory)"))
    })
}

/// Argv for `tmux capture-pane -p`: the pane's visible text.
pub fn tmux_capture_pane_argv(name: &str) -> Vec<String> {
    vec![
        "capture-pane".into(),
        "-p".into(),
        "-t".into(),
        pane_target(name),
    ]
}

/// Argv for `tmux kill-session`.
pub fn tmux_kill_session_argv(name: &str) -> Vec<String> {
    vec!["kill-session".into(), "-t".into(), session_target(name)]
}

/// Argv for `tmux send-keys … Escape`: stops what the agent is doing.
pub fn tmux_interrupt_argv(name: &str) -> Vec<String> {
    vec![
        "send-keys".into(),
        "-t".into(),
        pane_target(name),
        "Escape".into(),
    ]
}

/// Argv for `tmux rename-window`: the title of the session's current window,
/// which the program in it no longer changes. tmux expands a format in the
/// title, and a `#(command)` in one runs that command, so each `#` is
/// doubled, which stands for a plain `#`. Before a `[` tmux stores both and
/// its status line draws them as one, where a single `#[` would be read as a
/// style and not be shown. A last `;` would end the tmux command, so it is
/// escaped.
pub fn tmux_rename_window_argv(name: &str, title: &str) -> Vec<String> {
    let mut literal = title.replace('#', "##");
    if literal.ends_with(';') {
        literal.pop();
        literal.push_str("\\;");
    }
    vec![
        "rename-window".into(),
        "-t".into(),
        pane_target(name),
        "--".into(),
        literal,
    ]
}

/// The sessions of a [`session_ids_argv`] listing, each with the id it stores,
/// or an empty one.
fn id_rows(stdout: &str) -> Vec<(&str, &str)> {
    stdout
        .split('\n')
        .map(|line| {
            let mut cells = line.trim().split('\t');
            let name = cells.next().unwrap_or_default();
            (name, cells.next().unwrap_or_default())
        })
        .filter(|(name, _)| !name.is_empty())
        .collect()
}

/// Those of `rows` opened for `session_id`: see [`TmuxHost::listed_name`].
/// None for an empty id, which would otherwise match every session that stores
/// none, the person's own among them.
fn rows_of<'a>(rows: &[(&'a str, &'a str)], session_id: &str) -> Vec<&'a str> {
    if session_id.is_empty() {
        return Vec::new();
    }
    let stored = encode_session_id(session_id);
    let suffix = format!("-{}", session_id_slug(session_id, 8));
    let derived = tmux_id_session_name(session_id);
    let names = |keep: &dyn Fn(&str, &str) -> bool| -> Vec<&'a str> {
        rows.iter()
            .filter(|(n, id)| keep(n, id))
            .map(|(n, _)| *n)
            .collect()
    };
    let found = names(&|_, id| id == stored);
    if !found.is_empty() {
        return found;
    }
    names(&|n, id| id.is_empty() && n != derived && n.starts_with("sd-") && n.ends_with(&suffix))
}

const POLL_MS: u64 = 500;
const MAX_FAILED_POLLS: u32 = 3;

/// Whether this process runs inside a tmux client (`TMUX` is set).
///
/// Experimental: an `attach` part is planned to replace the attach helpers.
pub fn inside_tmux() -> bool {
    std::env::var_os("TMUX").is_some()
}

/// What [`make_tmux_host`] takes; every field has a default.
#[derive(Clone, Default)]
pub struct TmuxOptions {
    /// Runs `tmux`.
    pub runner: Option<Runner>,
    /// Replaces the availability check.
    pub available: Option<Probe>,
    /// Replaces [`inside_tmux`].
    pub inside: Option<Probe>,
    /// The wait poll's pause.
    pub sleep: Option<Sleep>,
    /// The wait poll's clock, ms.
    pub now: Option<Clock>,
}

/// The tmux host; see the module doc.
pub struct TmuxHost {
    opts: TmuxOptions,
}

/// The tmux host: a detached tmux session per launch through the `tmux`
/// binary. darwin and linux (on Windows, inside WSL). Keeps no state.
pub fn make_tmux_host(opts: TmuxOptions) -> TmuxHost {
    TmuxHost { opts }
}

impl TmuxHost {
    fn runner(&self) -> Runner {
        resolve_runner("tmux", self.opts.runner.as_ref())
    }

    fn now(&self) -> i64 {
        self.opts.now.as_ref().map_or_else(now_ms, |f| f())
    }

    fn sleep(&self, ms: u64) {
        match &self.opts.sleep {
            Some(f) => f(ms),
            None => sleep_ms(ms),
        }
    }

    fn has_session(&self, name: &str, cwd: &str) -> bool {
        ran(&run(
            &*self.runner(),
            &tmux_has_session_argv(name),
            &opts(cwd, 10_000),
        ))
    }

    fn inside(&self) -> bool {
        self.opts.inside.as_ref().map_or_else(inside_tmux, |f| f())
    }

    /// The live session opened for `session_id` under another name than
    /// [`tmux_id_session_name`]: the one listed session that stores the id (a
    /// caller's name, or a waited run's), else the one named `sd-<run>-<id>`
    /// that stores none, which was opened before ids were stored. `None` when
    /// there is none, or more than one.
    fn listed_name(&self, session_id: &str, cwd: &str) -> Option<String> {
        let out =
            quiet_run(&*self.runner(), &session_ids_argv(), &opts(cwd, 10_000)).unwrap_or_default();
        let found = rows_of(&id_rows(&out), session_id);
        (found.len() == 1).then(|| found[0].to_string())
    }

    /// Fails when a session is open for `session_id` under another name than
    /// `name`, or when tmux cannot say. With the name itself, tmux refuses the
    /// launch.
    fn refuse_open(&self, session_id: &str, name: &str, cwd: &str) -> Result<(), HostError> {
        let res = run(&*self.runner(), &session_ids_argv(), &opts(cwd, 10_000));
        if !ran(&res) && !no_tmux_server(&stderr(&res)) {
            return Err(HostError::launch(format!(
                "tmux list-sessions failed: {}",
                failure_text(&res)
            )));
        }
        let out = if ran(&res) {
            stdout(&res)
        } else {
            String::new()
        };
        let rows = id_rows(&out);
        let derived = tmux_id_session_name(session_id);
        let mut open = rows_of(&rows, session_id);
        open.extend(rows.iter().map(|(n, _)| *n).filter(|n| *n == derived));
        match open.into_iter().find(|n| *n != name) {
            Some(other) => Err(HostError::launch(format!(
                "tmux new-session failed: session '{session_id}' is open as {other}"
            ))),
            None => Ok(()),
        }
    }

    /// Opens the session and returns its name. A caller's name that is taken
    /// is tried again with `-2`, `-3` and so on: tmux itself refuses a
    /// duplicate, so two launches at once cannot get one name. The derived
    /// names stay as they are, since a duplicate there means the session for
    /// that id or folder is open. A caller's name hides that, so before each
    /// try the sessions are asked for the id. Only two launches at once, with
    /// one id and two names, can both pass. A waiting run with no name of its
    /// own is not asked: its name is its run's, and it may share the id.
    fn create(&self, req: &CommandRequest) -> Result<String, HostError> {
        let wanted = requested_name(req);
        let named = caller_name(req.name.as_deref()).is_some();
        let is_run = req.wait.as_ref().is_some_and(|w| w.run_id.is_some());
        let one_of_id = req.session_id.as_ref().filter(|_| named || !is_run);
        let mut n = 1;
        loop {
            let name = match n {
                1 => wanted.clone(),
                _ => format!("{wanted}-{n}"),
            };
            let argv = create_argv(req, &name)?;
            if let Some(id) = one_of_id {
                self.refuse_open(id, &name, &req.cwd)?;
            }
            let res = run(&*self.runner(), &argv, &opts(&req.cwd, 60_000));
            if ran(&res) {
                return Ok(name);
            }
            let taken = stderr(&res).contains("duplicate session: ");
            if !named || n >= MAX_NAME_TRIES || !taken {
                return Err(HostError::launch(format!(
                    "tmux new-session failed: {}",
                    failure_text(&res)
                )));
            }
            n += 1;
        }
    }

    /// The live session for a request, with the session id it is bound to.
    /// Without `cwd_fallback`, a request with an id never falls back to the
    /// cwd's name.
    fn live_session(
        &self,
        target: &FindQuery,
        cwd_fallback: bool,
    ) -> Option<(String, Option<String>)> {
        self.live_session_by(target, cwd_fallback, &mut |name, cwd| {
            self.has_session(name, cwd)
        })
    }

    /// [`TmuxHost::live_session`], asking `exists` whether a session with
    /// exactly a candidate name exists.
    fn live_session_by(
        &self,
        target: &FindQuery,
        cwd_fallback: bool,
        exists: &mut dyn FnMut(&str, &str) -> bool,
    ) -> Option<(String, Option<String>)> {
        if let Some(id) = &target.session_id {
            let id_name = tmux_id_session_name(id);
            if exists(&id_name, &target.cwd) {
                return Some((id_name, Some(id.clone())));
            }
            if let Some(name) = self.listed_name(id, &target.cwd) {
                return Some((name, Some(id.clone())));
            }
            if !cwd_fallback {
                return None;
            }
        }
        let cwd_name = tmux_session_name(&target.cwd);
        exists(&cwd_name, &target.cwd).then_some((cwd_name, None))
    }

    fn live_name(&self, target: &FindQuery, cwd_fallback: bool) -> Option<String> {
        self.live_session(target, cwd_fallback).map(|(n, _)| n)
    }

    /// Holds until the session's process exits and returns its status; kills
    /// it at the deadline.
    fn wait_for_exit(&self, name: &str, req: &CommandRequest) -> i32 {
        let wait = req.wait.as_ref();
        let deadline = wait
            .and_then(|w| w.timeout_ms)
            .map(|t| self.now().saturating_add_unsigned(t));
        let kill = || {
            run(
                &*self.runner(),
                &tmux_kill_session_argv(name),
                &opts(&req.cwd, 10_000),
            );
        };
        let mut failed = 0;
        loop {
            let res = run(
                &*self.runner(),
                &tmux_pane_status_argv(name),
                &opts(&req.cwd, 10_000),
            );
            if !ran(&res) {
                if !ran(&run(
                    &*self.runner(),
                    &tmux_has_session_argv(name),
                    &opts(&req.cwd, 10_000),
                )) {
                    return 1;
                }
                failed += 1;
                if failed >= MAX_FAILED_POLLS {
                    kill();
                    return 1;
                }
                self.sleep(POLL_MS);
                continue;
            }
            failed = 0;
            let out = stdout(&res);
            let mut words = out.split_whitespace();
            let dead = words.next();
            let status = words.next();
            if dead == Some("1") {
                kill();
                return status.and_then(js_exit_code).unwrap_or(1);
            }
            if let Some(deadline) = deadline
                && self.now() >= deadline
            {
                kill();
                if let Some(f) = wait.and_then(|w| w.on_deadline.as_ref()) {
                    f();
                }
                return WAIT_TIMEOUT_EXIT;
            }
            self.sleep(POLL_MS);
        }
    }
}

/// An exit status as JavaScript's `Number` reads it, when finite.
fn js_exit_code(text: &str) -> Option<i32> {
    if let Ok(n) = text.parse::<i32>() {
        return Some(n);
    }
    text.parse::<f64>()
        .ok()
        .filter(|f| f.is_finite())
        .map(|f| f as i32)
}

impl Host for TmuxHost {
    fn name(&self) -> HostName {
        HostName::Tmux
    }
    fn platforms(&self) -> Platforms {
        Platforms::Only(vec![Platform::Darwin, Platform::Linux])
    }
    fn platform_hint(&self, platform: &Platform) -> Option<&str> {
        platform.is_windows().then_some("run inside WSL")
    }
    fn available(&self) -> bool {
        if let Some(f) = &self.opts.available {
            return f();
        }
        supports_platform(self, &Platform::current()) && on_path("tmux")
    }
    fn session_part(&self) -> Option<&dyn SessionPart> {
        Some(self)
    }
    fn terminal_part(&self) -> Option<&dyn TerminalPart> {
        Some(self)
    }
    fn send_part(&self) -> Option<&dyn SendPart> {
        Some(self)
    }
    fn find_part(&self) -> Option<&dyn FindPart> {
        Some(self)
    }
    fn list_part(&self) -> Option<&dyn ListPart> {
        Some(self)
    }
    fn focus_part(&self) -> Option<&dyn FocusPart> {
        Some(self)
    }
    fn focus_result_part(&self) -> Option<&dyn FocusResultPart> {
        Some(self)
    }
    fn can_focus_part(&self) -> Option<&dyn CanFocusPart> {
        Some(self)
    }
    fn capture_part(&self) -> Option<&dyn CapturePart> {
        Some(self)
    }
    fn close_part(&self) -> Option<&dyn ClosePart> {
        Some(self)
    }
    fn interrupt_part(&self) -> Option<&dyn InterruptPart> {
        Some(self)
    }
    fn retitle_part(&self) -> Option<&dyn RetitlePart> {
        Some(self)
    }
}

impl TerminalPart for TmuxHost {
    fn terminal(&self, req: &CommandRequest) -> Result<i32, HostError> {
        let name = self.create(req)?;
        if req.wait.is_none() {
            return Ok(0);
        }
        Ok(self.wait_for_exit(&name, req))
    }
}

impl SessionPart for TmuxHost {
    fn session(&self, req: &SessionRequest) -> Result<SessionLaunch, HostError> {
        session_via_terminal(self, HostName::Tmux, req)
    }
}

impl SendPart for TmuxHost {
    fn send(&self, req: &SendRequest) -> SendReceipt {
        // tmux has no delivery confirmation, so `ack` is always false.
        let Some(name) = self.live_name(&req.query(), true) else {
            return SendReceipt::REFUSED;
        };
        let runner = self.runner();
        let load = run(
            &*runner,
            &tmux_load_buffer_argv(&name),
            &opts(&req.cwd, 15_000).input(req.text.as_bytes()),
        );
        if !ran(&load) {
            return SendReceipt::REFUSED;
        }
        let paste = run(
            &*runner,
            &tmux_paste_buffer_argv(&name),
            &opts(&req.cwd, 15_000),
        );
        if !ran(&paste) {
            // `paste-buffer -d` deletes only on success.
            run(
                &*runner,
                &["delete-buffer".into(), "-b".into(), tmux_buffer_name(&name)],
                &opts(&req.cwd, 15_000),
            );
            return delivery(&paste);
        }
        let enter = run(
            &*runner,
            &tmux_send_enter_argv(&name),
            &opts(&req.cwd, 15_000),
        );
        // The text is in the pane even if Enter failed; do not paste it again.
        if ran(&enter) {
            SendReceipt::SENT
        } else {
            SendReceipt::UNCERTAIN
        }
    }
}

impl FindPart for TmuxHost {
    fn find(&self, query: &FindQuery) -> Vec<FoundSession> {
        // The call that says a session exists also prints its pane's process,
        // terminal and window name, so they cost no call of their own. A
        // named or a waited run's session is found by listing instead, and
        // they are then read separately.
        let runner = self.runner();
        let mut panes: Vec<(String, String)> = Vec::new();
        let live = self.live_session_by(query, true, &mut |name, cwd| {
            let argv = with_pane_dead(tmux_live_pane_argv(name), name);
            let out = quiet_run(&*runner, &argv, &opts(cwd, 10_000));
            if let Some(out) = &out {
                panes.push((name.to_string(), out.clone()));
            }
            out.is_some()
        });
        let Some((name, session_id)) = live else {
            return Vec::new();
        };
        let out = match panes.into_iter().find(|(n, _)| *n == name) {
            Some((_, out)) => out,
            None => {
                let argv = with_pane_dead(tmux_pane_argv(&name), &name);
                quiet_run(&*runner, &argv, &opts(&query.cwd, 10_000)).unwrap_or_default()
            }
        };
        let mut lines = out.split('\n');
        let pane = PaneFields::of_line(lines.next().unwrap_or_default());
        // tmux cannot tell which harness runs in the pane, and has no
        // output-recency signal.
        let mut found = FoundSession {
            cwd: query.cwd.clone(),
            harness: None,
            // A dead pane is kept on the screen by `remain-on-exit`.
            alive: lines.next() != Some("1"),
            last_output_at: None,
            handle: Some(Some(name)),
            session_id: Some(session_id),
            ..Default::default()
        };
        pane.apply(&mut found);
        vec![found]
    }
}

impl ListPart for TmuxHost {
    fn list(&self) -> SessionListing {
        let res = run(
            &*self.runner(),
            &tmux_list_all_argv(),
            &opts(tmpdir(), 10_000),
        );
        if ran(&res) {
            return read_tmux_sessions(&stdout(&res));
        }
        SessionListing::empty(no_tmux_server(&stderr(&res)))
    }
}

impl CapturePart for TmuxHost {
    fn capture(&self, query: &FindQuery) -> Option<String> {
        let name = self.live_name(query, true)?;
        quiet_run(
            &*self.runner(),
            &tmux_capture_pane_argv(&name),
            &opts(&query.cwd, 10_000),
        )
    }
}

impl FocusAttempt for TmuxHost {
    fn attempt_focus(&self, query: &FindQuery, act: bool) -> FocusResult {
        // switch-client needs an attached client, which exists only inside tmux.
        if !self.inside() {
            return Err(FocusFailure::new(
                FocusFailureKind::Unsupported,
                "Only a program inside tmux can switch to a session.",
            ));
        }
        let runner = self.runner();
        let run_opts = opts(&query.cwd, 10_000);
        // A has-session that exits nonzero means "no such session" (or no
        // server, which starts with the first session). One that did not run
        // to an exit is tmux itself not answering.
        let mut trouble: Option<FocusFailure> = None;
        let live = self.live_session_by(query, true, &mut |name, _| {
            let argv = tmux_has_session_argv(name);
            let res = run(&*runner, &argv, &run_opts);
            if never_exited(&res) && trouble.is_none() {
                trouble = focus_failure("tmux", &argv, &res, FocusFailureKind::HostUnavailable);
            }
            ran(&res)
        });
        let Some((name, _)) = live else {
            return Err(trouble.unwrap_or_else(|| FocusFailure::no_session(query, None)));
        };
        if !act {
            return Ok(());
        }
        focus_move("tmux", &*runner, &tmux_switch_client_argv(&name), &run_opts)
    }
}

impl ClosePart for TmuxHost {
    fn close(&self, query: &FindQuery) -> bool {
        let Some(name) = self.live_name(query, false) else {
            return false;
        };
        ran(&run(
            &*self.runner(),
            &tmux_kill_session_argv(&name),
            &opts(&query.cwd, 10_000),
        ))
    }
}

impl InterruptPart for TmuxHost {
    fn interrupt(&self, query: &FindQuery) -> bool {
        let Some(name) = self.live_name(query, false) else {
            return false;
        };
        ran(&run(
            &*self.runner(),
            &tmux_interrupt_argv(&name),
            &opts(&query.cwd, 10_000),
        ))
    }
}

impl RetitlePart for TmuxHost {
    fn retitle(&self, query: &FindQuery, title: &str) -> bool {
        let line = one_line(title);
        if line.is_empty() {
            return false;
        }
        let Some(name) = self.live_name(query, false) else {
            return false;
        };
        ran(&run(
            &*self.runner(),
            &tmux_rename_window_argv(&name, &line),
            &opts(&query.cwd, 10_000),
        ))
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use command_seam::CommandResult;
    use command_seam::testing::FakeRunner;

    use super::*;

    #[test]
    fn the_longest_wait_holds_until_the_pane_is_dead() {
        let polls = AtomicUsize::new(0);
        let runner = FakeRunner::from_fn(move |args, _| {
            let poll = args[0] == "display-message";
            let seen = if poll {
                polls.fetch_add(1, Ordering::Relaxed)
            } else {
                0
            };
            assert!(seen <= 2, "the wait goes on after the pane is dead");
            let dead = seen == 2;
            Some(CommandResult::exited(0).stdout(if dead { "1 3\n" } else { "0 \n" }))
        });
        let host = make_tmux_host(TmuxOptions {
            runner: Some(Arc::new(runner)),
            sleep: Some(Arc::new(|_| {})),
            now: Some(Arc::new(|| 1_796_560_200_000)),
            ..Default::default()
        });
        let code = host.terminal(&CommandRequest {
            cwd: "/work/app".into(),
            argv: vec!["claude".into()],
            title: "t".into(),
            wait: Some(WaitRequest {
                timeout_ms: Some(u64::MAX),
                ..Default::default()
            }),
            ..Default::default()
        });
        assert_eq!(code.ok(), Some(3));
    }
}
