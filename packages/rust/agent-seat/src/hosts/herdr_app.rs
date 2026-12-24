//! The Herdr desktop app: a terminal in herdr-core running a command, shown
//! as a tab in the app's window. The older terminal multiplexer is
//! [`herdr`](super::herdr); the two do not share terminals.
//!
//! Two CLIs. `hc` (herdr-core) runs the terminals and keeps them alive when
//! the window closes; every part finds its terminal through it. `herdr-app`
//! talks to the open window: it opens and names a tab, brings a terminal
//! forward, and lists the spaces and tabs whose names `find` and `list`
//! report. It is never run bare, which would open the window.
//!
//! Any `hc` command starts a core when none is running. `terminal` and
//! `session` let it; every other part first checks for the core's socket
//! ([`hc_core_state`]) and reports "nothing there" without running `hc` when
//! it finds none.
//!
//! A launch with a caller session id labels the terminal
//! [`HC_SESSION_LABEL`]`=<id>`, and later requests for that session target
//! the terminal carrying the label, so the host keeps no file of its own.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use command_seam::{CommandResult, RunOptions, failure_text, ran};
use detect_harness::Env;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::codex::Sleep;
use crate::contract::*;
use crate::harness::{command_argv, harness_or_null, session_via_terminal};
use crate::hosts::{
    FocusReader, HostRead, Probe, Runner, cut_short, focus_failure, opts, quiet_run,
    resolve_runner, run, stdout,
};
use crate::util::{
    current_uid, field, home_dir, non_empty, on_path, parse_json, read_text, real_resolve,
    same_path, short_hash, sleep_ms, str_of, tmpdir,
};

/// The label a terminal carries to name the caller session id it was opened for.
pub const HC_SESSION_LABEL: &str = "agent-seat.session";

/// The label that puts a terminal in the app's window, in the space with that id.
const HERDR_SPACE_LABEL: &str = "herdr.space";

/// Lines of history above the screen `capture` asks for.
const HC_READ_LINES: u32 = 200;

/// Seconds `hc interrupt` watches for an effect before it reports.
const HC_INTERRUPT_WATCH_SECS: u64 = 3;

/// Milliseconds a `send` may take: `hc send` holds the text while a person
/// has an unfinished draft, up to 60 seconds after their last key.
const HC_SEND_TIMEOUT_MS: u64 = 75_000;

/// How often, and how many times, a launch looks for its new tab.
const ADOPT_POLL_MS: u64 = 250;
const ADOPT_POLLS: u32 = 8;

/// Milliseconds one `herdr-app` call may take.
const WINDOW_TIMEOUT_MS: u64 = 5_000;

/// One terminal of the core's `terminal.list`, reduced to what the host reads.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HcTerminal {
    /// The terminal's address (`t7`), never reused by the core.
    pub address: String,
    /// The folder it was launched in, as given then.
    pub cwd: String,
    /// The current folder of its foreground process, or the launch folder.
    pub foreground_cwd: String,
    /// The process in its foreground, or `None` when the core reports none.
    pub pid: Option<u32>,
    /// The first word of its foreground process's argv.
    pub program: Option<String>,
    /// The app name its program reports with its status (`claude-code`).
    pub app: Option<String>,
    /// The status its program reports (`idle`, `working`, ...).
    pub status: Option<String>,
    /// Its labels.
    pub labels: BTreeMap<String, String>,
}

/// The space id for a folder the window has no space on: stable for the
/// folder, so every session opened there lands in one space. It resolves
/// `cwd` on disk (symlinks included), so it depends on this machine's folders.
pub fn hc_space_id(cwd: &str) -> String {
    format!("agent-seat-{}", short_hash(&real_resolve(cwd), 12))
}

/// Argv for `hc run`; `space` defaults to [`hc_space_id`] of the cwd, which
/// reads the disk.
///
/// # Errors
/// The errors of [`command_argv`].
pub fn hc_run_argv(req: &CommandRequest, space: Option<&str>) -> Result<Vec<String>, HostError> {
    let mut argv: Vec<String> = [
        "run",
        "--bg",
        "--json",
        "--no-parent",
        "--no-notify",
        "--cwd",
    ]
    .iter()
    .map(|w| (*w).to_string())
    .collect();
    argv.push(req.cwd.clone());
    if let Some(id) = req.session_id.as_deref().filter(|s| !s.is_empty()) {
        argv.extend(["--label".into(), format!("{HC_SESSION_LABEL}={id}")]);
    }
    let space = space.map_or_else(|| hc_space_id(&req.cwd), String::from);
    argv.extend([
        "--label".into(),
        format!("{HERDR_SPACE_LABEL}={space}"),
        "--".into(),
    ]);
    argv.extend(command_argv(req, &Platform::current())?);
    Ok(argv)
}

/// Argv for `hc connect`: the core's API over stdin and stdout.
pub fn hc_connect_argv() -> Vec<String> {
    vec!["connect".into()]
}

/// The `terminal.list` request [`hc_connect_argv`] reads on stdin.
pub fn hc_list_request() -> String {
    let req = json!({"jsonrpc": "2.0", "id": 1, "method": "terminal.list", "params": {}});
    format!("{req}\n")
}

/// Argv for `hc send`, which pastes the text and presses Enter.
pub fn hc_send_argv(address: &str, text: &str) -> Vec<String> {
    vec![
        "send".into(),
        "--json".into(),
        "--".into(),
        address.into(),
        text.into(),
    ]
}

/// Argv for `hc read`.
pub fn hc_read_argv(address: &str) -> Vec<String> {
    vec![
        "read".into(),
        "--lines".into(),
        HC_READ_LINES.to_string(),
        "--".into(),
        address.into(),
    ]
}

/// Argv for `hc kill`: ends the terminal's program.
pub fn hc_kill_argv(address: &str) -> Vec<String> {
    vec!["kill".into(), "--json".into(), "--".into(), address.into()]
}

/// Argv for `hc rm`: removes a finished terminal's record.
pub fn hc_rm_argv(address: &str) -> Vec<String> {
    vec!["rm".into(), "--json".into(), "--".into(), address.into()]
}

/// Argv for `hc interrupt`: presses the program's stop key.
pub fn hc_interrupt_argv(address: &str) -> Vec<String> {
    vec![
        "interrupt".into(),
        "--json".into(),
        "--timeout".into(),
        HC_INTERRUPT_WATCH_SECS.to_string(),
        "--".into(),
        address.into(),
    ]
}

/// Argv for `herdr-app ls`.
pub fn herdr_app_ls_argv() -> Vec<String> {
    vec!["ls".into()]
}

/// Argv for `herdr-app do <command>` with its arguments as one JSON object,
/// in the order given, so a value starting with `-` is never read as a flag
/// and a string that parses as JSON (`123`, `true`) stays a string.
/// `space.new`, for one, takes `focus: false` and an `argv` array.
pub fn herdr_app_do_argv<'a>(
    command: &str,
    args: impl IntoIterator<Item = (&'a str, Value)>,
) -> Vec<String> {
    let obj: Map<String, Value> = args.into_iter().map(|(k, v)| (k.to_string(), v)).collect();
    vec!["do".into(), command.into(), Value::Object(obj).to_string()]
}

/// The new terminal's address in `hc run --bg --json` output.
pub fn parse_hc_run_address(stdout: &str) -> Option<String> {
    let parsed = parse_json(stdout);
    non_empty(field(parsed.as_ref(), "address")).map(String::from)
}

/// Parses the reply to [`hc_list_request`]: the live terminals on this
/// machine, or `None` when the output holds no result.
pub fn parse_hc_terminals(stdout: &str) -> Option<Vec<HcTerminal>> {
    let mut terminals: Option<Value> = None;
    for line in stdout.split('\n') {
        let reply = parse_json(line);
        let is_one = field(reply.as_ref(), "id").and_then(Value::as_f64) == Some(1.0);
        if !is_one {
            continue;
        }
        terminals = field(field(reply.as_ref(), "result"), "terminals").cloned();
    }
    let terminals = terminals?;
    let list = terminals.as_array()?;
    let mut out = Vec::new();
    for t in list {
        let Some(obj) = t.as_object() else { continue };
        if obj.get("state").and_then(Value::as_str) != Some("live") {
            continue;
        }
        let (Some(address), Some(cwd)) = (str_of(obj.get("address")), str_of(obj.get("cwd")))
        else {
            continue;
        };
        if address.contains('/') {
            continue;
        }
        let foreground = obj.get("foreground");
        let argv = field(foreground, "argv").and_then(Value::as_array);
        let labels = obj
            .get("labels")
            .and_then(Value::as_object)
            .map(|l| {
                l.iter()
                    .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                    .collect()
            })
            .unwrap_or_default();
        out.push(HcTerminal {
            address: address.to_string(),
            cwd: cwd.to_string(),
            foreground_cwd: str_of(field(foreground, "cwd")).unwrap_or(cwd).to_string(),
            pid: field(foreground, "pid")
                .and_then(Value::as_u64)
                .and_then(|p| u32::try_from(p).ok()),
            program: argv.and_then(|a| str_of(a.first())).map(String::from),
            app: str_of(field(obj.get("status"), "app")).map(String::from),
            status: str_of(field(obj.get("status"), "state")).map(String::from),
            labels,
        });
    }
    Some(out)
}

/// An `hc send` result as a receipt. Exit 0 with `started: true` is acked;
/// exit 0 without it, or a call that was stopped before it exited, is
/// uncertain; any other failure typed nothing.
pub fn hc_send_receipt(res: &CommandResult) -> SendReceipt {
    if ran(res) {
        let parsed = parse_json(&stdout(res));
        return if field(parsed.as_ref(), "started") == Some(&Value::Bool(true)) {
            SendReceipt::ACKED
        } else {
            SendReceipt::UNCERTAIN
        };
    }
    if cut_short(res) {
        return SendReceipt::UNCERTAIN;
    }
    SendReceipt::REFUSED
}

/// One tab of a window space.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WindowTab {
    /// The tab id.
    pub id: String,
    /// The tab's name, the title the window shows, or `None`.
    pub name: Option<String>,
    /// Its terminals' addresses.
    pub terminals: Vec<String>,
}

/// One space of `herdr-app ls`, reduced to what the host reads.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WindowSpace {
    /// The space id.
    pub id: String,
    /// The folder its terminals start in.
    pub folder: Option<String>,
    /// True for a space on another machine.
    pub remote: bool,
    /// Its tabs.
    pub tabs: Vec<WindowTab>,
}

fn as_array(v: Option<&Value>) -> &[Value] {
    v.and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

/// Parses `herdr-app ls`: `spaces[]`, each with its tabs and their
/// terminals' addresses.
pub fn parse_herdr_app_spaces(stdout: &str) -> Option<Vec<WindowSpace>> {
    let parsed = parse_json(stdout);
    let spaces = field(parsed.as_ref(), "spaces")?.as_array()?;
    let mut out = Vec::new();
    for space in spaces {
        let Some(id) = str_of(field(Some(space), "id")) else {
            continue;
        };
        let mut tabs = Vec::new();
        for tab in as_array(field(Some(space), "tabs")) {
            let Some(tab_id) = str_of(field(Some(tab), "id")) else {
                continue;
            };
            let terminals = as_array(field(Some(tab), "terminals"))
                .iter()
                .filter_map(|t| str_of(field(Some(t), "terminal")).map(String::from))
                .collect();
            tabs.push(WindowTab {
                id: tab_id.to_string(),
                name: non_empty(field(Some(tab), "name")).map(String::from),
                terminals,
            });
        }
        let machine = field(Some(space), "machine");
        out.push(WindowSpace {
            id: id.to_string(),
            folder: str_of(field(Some(space), "folder")).map(String::from),
            remote: !matches!(machine, None | Some(Value::Null))
                && machine != Some(&Value::String(String::new())),
            tabs,
        });
    }
    Some(out)
}

/// What `config.toml` says about the socket.
enum ConfiguredSocket {
    /// The file sets none (or cannot be read).
    Unset,
    /// It sets one in a form not read here.
    Unreadable,
    /// It sets this path.
    Path(String),
}

/// One `socket = "..."` (or `'...'`) line's value, with an optional
/// trailing comment; `None` for any other form.
fn socket_line_value(line: &str) -> Option<String> {
    let rest = line.trim_start().strip_prefix("socket")?;
    let rest = rest.trim_start().strip_prefix('=')?.trim_start();
    let (value, after) = if let Some(body) = rest.strip_prefix('"') {
        let end = body.find(['"', '\\'])?;
        if !body[end..].starts_with('"') {
            return None;
        }
        (&body[..end], &body[end + 1..])
    } else {
        let body = rest.strip_prefix('\'')?;
        let end = body.find('\'')?;
        (&body[..end], &body[end + 1..])
    };
    let after = after.trim();
    (after.is_empty() || after.starts_with('#')).then(|| value.to_string())
}

/// The top-level `socket` of herdr-core's `config.toml` under `config_home`.
fn configured_socket(config_home: &Path) -> ConfiguredSocket {
    let Some(text) = read_text(&config_home.join("herdr-core").join("config.toml")) else {
        return ConfiguredSocket::Unset;
    };
    // Top-level keys come before the first table header.
    let top: Vec<&str> = text
        .split('\n')
        .take_while(|l| !l.trim_start().starts_with('['))
        .collect();
    let sets = top.iter().any(|l| {
        l.trim_start()
            .strip_prefix("socket")
            .is_some_and(|r| r.trim_start().starts_with('='))
    });
    if !sets {
        return ConfiguredSocket::Unset;
    }
    top.iter()
        .find_map(|l| socket_line_value(l))
        .map_or(ConfiguredSocket::Unreadable, ConfiguredSocket::Path)
}

/// Where the core's socket can be, most specific first: `HC_SOCKET`, else
/// the `socket` setting of `config.toml`, else the session's socket under
/// the runtime directory and under the state directory. `None` when it
/// cannot be told (a relative explicit path, or a setting this reader
/// cannot follow).
pub fn hc_socket_candidates(session: Option<&str>, env: &Env) -> Option<Vec<PathBuf>> {
    let set = |name: &str| env.get(name).filter(|v| !v.is_empty()).cloned();
    let home = set("HOME").map_or_else(home_dir, PathBuf::from);
    let explicit = match set("HC_SOCKET") {
        Some(s) => ConfiguredSocket::Path(s),
        None => configured_socket(
            &set("XDG_CONFIG_HOME").map_or_else(|| home.join(".config"), PathBuf::from),
        ),
    };
    match explicit {
        ConfiguredSocket::Path(p) => {
            return Path::new(&p).is_absolute().then(|| vec![PathBuf::from(p)]);
        }
        ConfiguredSocket::Unreadable => return None,
        ConfiguredSocket::Unset => {}
    }
    let name = session
        .map(String::from)
        .or_else(|| set("HC_SESSION"))
        .unwrap_or_else(|| "default".into());
    let sock = format!("{name}.sock");
    let mut out = Vec::new();
    if let Some(runtime) = set("XDG_RUNTIME_DIR") {
        out.push(Path::new(&runtime).join("herdr-core").join(&sock));
    }
    if let Some(uid) = current_uid() {
        out.push(
            Path::new("/run/user")
                .join(uid.to_string())
                .join("herdr-core")
                .join(&sock),
        );
    }
    let state =
        set("XDG_STATE_HOME").map_or_else(|| home.join(".local").join("state"), PathBuf::from);
    out.push(state.join("herdr-core").join(&name).join(&sock));
    Some(out)
}

/// Whether a herdr-core runs: it does, it does not, or this host cannot tell.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HcCoreState {
    /// One of the socket candidates exists.
    Running,
    /// None does, on macOS, where the paths were observed.
    Stopped,
    /// None does, and a core may run somewhere this did not look.
    Unknown,
}

/// Whether a herdr-core is running, read from its socket file without
/// running `hc` (which would start one). A crashed core can leave its socket;
/// that reads as running.
pub fn hc_core_state(session: Option<&str>, env: &Env, platform: &Platform) -> HcCoreState {
    let candidates = hc_socket_candidates(session, env);
    if candidates
        .as_ref()
        .is_some_and(|c| c.iter().any(|p| p.exists()))
    {
        return HcCoreState::Running;
    }
    if candidates.is_some() && *platform == Platform::Darwin {
        HcCoreState::Stopped
    } else {
        HcCoreState::Unknown
    }
}

/// Replaces the socket check.
pub type CoreStateProbe = Arc<dyn Fn() -> HcCoreState + Send + Sync>;

/// What [`make_herdr_app_host`] takes.
#[derive(Clone, Default)]
pub struct HerdrAppOptions {
    /// Runs `hc`.
    pub runner: Option<Runner>,
    /// Runs `herdr-app`.
    pub app_runner: Option<Runner>,
    /// Replaces the availability check.
    pub available: Option<Probe>,
    /// Whether the window can be driven; default `herdr-app` is on `PATH`.
    pub app_available: Option<Probe>,
    /// A named core (`HC_SESSION`); default hc's own choice.
    pub session: Option<String>,
    /// Replaces the socket check ([`hc_core_state`]).
    pub core_state: Option<CoreStateProbe>,
    /// The pause between looks for a new tab.
    pub sleep: Option<Sleep>,
}

/// The Herdr desktop app host; see the module doc.
pub struct HerdrAppHost {
    opts: HerdrAppOptions,
}

/// The Herdr desktop app host: runs terminals in herdr-core through `hc` on
/// `PATH`, and drives the open window through `herdr-app` when that is on
/// `PATH` too. macOS and Linux. Keeps no state of its own.
pub fn make_herdr_app_host(opts: HerdrAppOptions) -> HerdrAppHost {
    HerdrAppHost { opts }
}

impl HerdrAppHost {
    fn hc(&self) -> Runner {
        resolve_runner("hc", self.opts.runner.as_ref())
    }

    fn app(&self) -> Runner {
        resolve_runner("herdr-app", self.opts.app_runner.as_ref())
    }

    fn core_state(&self) -> HcCoreState {
        match &self.opts.core_state {
            Some(f) => f(),
            None => hc_core_state(
                self.opts.session.as_deref(),
                &detect_harness::process_env(),
                &Platform::current(),
            ),
        }
    }

    fn app_available(&self) -> bool {
        self.opts
            .app_available
            .as_ref()
            .map_or_else(|| on_path("herdr-app"), |f| f())
    }

    fn sleep(&self, ms: u64) {
        match &self.opts.sleep {
            Some(f) => f(ms),
            None => sleep_ms(ms),
        }
    }

    /// Run options for `hc`, from the temp directory, selecting the named
    /// core when one is configured.
    fn hc_run(&self, timeout_ms: u64, input: Option<String>) -> RunOptions {
        let mut o = opts(tmpdir(), timeout_ms);
        if let Some(i) = input {
            o = o.input(i);
        }
        if let Some(s) = &self.opts.session {
            o = o.env("HC_SESSION", s);
        }
        o
    }

    fn window_spaces(&self) -> Option<Vec<WindowSpace>> {
        let app = self.app();
        self.window_spaces_by(&HostRead::Quiet(&*app))
    }

    /// The window's spaces through `read`, or `None` when no window answers.
    fn window_spaces_by(&self, read: &HostRead<'_>) -> Option<Vec<WindowSpace>> {
        let out = read.read(&herdr_app_ls_argv(), &opts(tmpdir(), WINDOW_TIMEOUT_MS))?;
        parse_herdr_app_spaces(&out)
    }

    /// The tab of the window that holds the terminal at `address`.
    fn tab_of<'s>(spaces: &'s [WindowSpace], address: &str) -> Option<&'s WindowTab> {
        spaces
            .iter()
            .flat_map(|s| &s.tabs)
            .find(|t| t.terminals.iter().any(|a| a == address))
    }

    /// The name of the tab each terminal is in, by address: the title the
    /// window shows. Empty when there is no terminal to name, no window
    /// answers or `herdr-app` is not installed.
    fn tab_names(&self, count: usize) -> BTreeMap<String, String> {
        let mut names = BTreeMap::new();
        if count == 0 || !self.app_available() {
            return names;
        }
        for space in self.window_spaces().unwrap_or_default() {
            for tab in space.tabs {
                if let Some(name) = tab.name {
                    for address in tab.terminals {
                        names.insert(address, name.clone());
                    }
                }
            }
        }
        names
    }

    fn window_do<const N: usize>(&self, command: &str, args: [(&str, Value); N]) -> bool {
        quiet_run(
            &*self.app(),
            &herdr_app_do_argv(command, args),
            &opts(tmpdir(), WINDOW_TIMEOUT_MS),
        )
        .is_some()
    }

    /// Every live terminal on this machine, newest first.
    fn read_terminals(&self) -> Option<Vec<HcTerminal>> {
        let hc = self.hc();
        self.read_terminals_by(&HostRead::Quiet(&*hc))
    }

    /// [`HerdrAppHost::read_terminals`] through `read`.
    fn read_terminals_by(&self, read: &HostRead<'_>) -> Option<Vec<HcTerminal>> {
        let out = read.read(
            &hc_connect_argv(),
            &self.hc_run(10_000, Some(hc_list_request())),
        )?;
        let mut list = parse_hc_terminals(&out)?;
        list.reverse();
        Some(list)
    }

    fn terminals(&self) -> Vec<HcTerminal> {
        if self.core_state() == HcCoreState::Running {
            self.read_terminals().unwrap_or_default()
        } else {
            Vec::new()
        }
    }

    fn session_of(t: &HcTerminal) -> Option<&str> {
        t.labels.get(HC_SESSION_LABEL).map(String::as_str)
    }

    fn reports(t: &HcTerminal) -> bool {
        t.status.is_some()
    }

    fn harness_of(t: &HcTerminal) -> Option<Harness> {
        harness_or_null(t.app.as_deref())
            .or_else(|| harness_or_null(t.program.as_deref().map(basename)))
    }

    /// The terminals a request addresses, newest first, and whether they
    /// were found by the session id's label.
    fn targets(&self, target: &FindQuery) -> (Vec<HcTerminal>, bool) {
        self.targets_in(target, self.terminals())
    }

    /// [`HerdrAppHost::targets`] among terminals already read.
    fn targets_in(&self, target: &FindQuery, all: Vec<HcTerminal>) -> (Vec<HcTerminal>, bool) {
        if let Some(id) = &target.session_id {
            let own: Vec<HcTerminal> = all
                .iter()
                .filter(|t| Self::session_of(t) == Some(id))
                .cloned()
                .collect();
            if !own.is_empty() {
                return (own, true);
            }
        }
        let here: Vec<&HcTerminal> = all
            .iter()
            .filter(|t| {
                (target.session_id.is_none() || Self::session_of(t).is_none())
                    && (same_path(&t.cwd, &target.cwd) || same_path(&t.foreground_cwd, &target.cwd))
            })
            .collect();
        let found = here
            .iter()
            .filter(|t| Self::reports(t))
            .chain(here.iter().filter(|t| !Self::reports(t)))
            .map(|t| (*t).clone())
            .collect();
        (found, false)
    }

    /// The one terminal a destructive part may act on.
    fn own_terminal(&self, query: &FindQuery) -> Option<HcTerminal> {
        let (found, bound) = self.targets(query);
        if query.session_id.is_some() {
            return if bound {
                found.into_iter().next()
            } else {
                None
            };
        }
        let agents: Vec<HcTerminal> = found.into_iter().filter(Self::reports).collect();
        match <[HcTerminal; 1]>::try_from(agents) {
            Ok([one]) => Some(one),
            Err(_) => None,
        }
    }

    fn to_found(t: &HcTerminal, cwd: &str, names: &BTreeMap<String, String>) -> FoundSession {
        let harness = Self::harness_of(t);
        FoundSession {
            cwd: cwd.to_string(),
            alive: Self::reports(t) || harness.is_some(),
            harness,
            last_output_at: None,
            handle: Some(Some(t.address.clone())),
            session_id: Some(Self::session_of(t).map(String::from)),
            title: Some(names.get(&t.address).cloned()),
            pid: Some(t.pid),
            ..Default::default()
        }
    }
}

/// The last segment of a path, as Node's `path.basename` gives it.
fn basename(p: &str) -> &str {
    let seps: &[char] = if cfg!(windows) { &['/', '\\'] } else { &['/'] };
    let trimmed = p.trim_end_matches(seps);
    trimmed.rsplit(seps).next().unwrap_or("")
}

impl Host for HerdrAppHost {
    fn name(&self) -> HostName {
        HostName::HerdrApp
    }
    fn platforms(&self) -> Platforms {
        Platforms::Only(vec![Platform::Darwin, Platform::Linux])
    }
    fn acks_send(&self) -> bool {
        true
    }
    fn available(&self) -> bool {
        if let Some(f) = &self.opts.available {
            return f();
        }
        supports_platform(self, &Platform::current()) && on_path("hc")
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
}

impl TerminalPart for HerdrAppHost {
    fn terminal(&self, req: &CommandRequest) -> Result<i32, HostError> {
        // The space the window already has on this folder, else one of this
        // host's, which the window makes on demand.
        let spaces = if self.app_available() {
            self.window_spaces()
        } else {
            None
        };
        let space = spaces
            .as_ref()
            .and_then(|all| {
                all.iter().find(|s| {
                    !s.remote && s.folder.as_deref().is_some_and(|f| same_path(f, &req.cwd))
                })
            })
            .map_or_else(|| hc_space_id(&req.cwd), |s| s.id.clone());
        let res = run(
            &*self.hc(),
            &hc_run_argv(req, Some(&space))?,
            &self.hc_run(60_000, None),
        );
        if !ran(&res) {
            return Err(HostError::launch(format!(
                "hc run failed: {}",
                failure_text(&res)
            )));
        }
        let out = stdout(&res);
        let Some(address) = parse_hc_run_address(&out) else {
            return Err(HostError::new(
                HostErrorKind::UnexpectedReply,
                format!("hc run returned no address: {}", out.trim()),
            ));
        };
        // Without an open window the terminal shows when the window opens.
        if spaces.is_none() {
            return Ok(0);
        }
        // Naming and showing the tab are best effort.
        for look in 1..=ADOPT_POLLS {
            let Some(now) = self.window_spaces() else {
                break;
            };
            if let Some(tab) = Self::tab_of(&now, &address) {
                self.window_do(
                    "tab.rename",
                    [
                        ("id", tab.id.as_str().into()),
                        ("name", req.title.as_str().into()),
                    ],
                );
                if req.focus != Some(false) {
                    self.window_do("agent.focus", [("terminal", address.as_str().into())]);
                }
                break;
            }
            if look < ADOPT_POLLS {
                self.sleep(ADOPT_POLL_MS);
            }
        }
        Ok(0)
    }
}

impl SessionPart for HerdrAppHost {
    fn session(&self, req: &SessionRequest) -> Result<SessionLaunch, HostError> {
        session_via_terminal(self, HostName::HerdrApp, req)
    }
}

impl SendPart for HerdrAppHost {
    fn send(&self, req: &SendRequest) -> SendReceipt {
        // Only a terminal whose program reports a status receives text; by
        // cwd, with a harness, only that harness's, and only when exactly one
        // is left.
        let (found, bound) = self.targets(&req.query());
        let agents: Vec<&HcTerminal> = found
            .iter()
            .filter(|t| {
                Self::reports(t)
                    && (bound || req.harness.is_none() || Self::harness_of(t) == req.harness)
            })
            .collect();
        let target = if bound || agents.len() == 1 {
            agents.first()
        } else {
            None
        };
        let Some(target) = target else {
            return SendReceipt::REFUSED;
        };
        hc_send_receipt(&run(
            &*self.hc(),
            &hc_send_argv(&target.address, &req.text),
            &self.hc_run(HC_SEND_TIMEOUT_MS, None),
        ))
    }
}

impl FindPart for HerdrAppHost {
    fn find(&self, query: &FindQuery) -> Vec<FoundSession> {
        let (found, _) = self.targets(query);
        let names = self.tab_names(found.len());
        found
            .iter()
            .map(|t| Self::to_found(t, &query.cwd, &names))
            .collect()
    }
}

impl ListPart for HerdrAppHost {
    fn list(&self) -> SessionListing {
        let state = self.core_state();
        if state != HcCoreState::Running {
            return SessionListing::empty(state == HcCoreState::Stopped);
        }
        let Some(all) = self.read_terminals() else {
            return SessionListing::empty(false);
        };
        let names = self.tab_names(all.len());
        SessionListing {
            sessions: all
                .iter()
                .map(|t| Self::to_found(t, &t.cwd, &names))
                .collect(),
            complete: true,
        }
    }
}

impl FocusAttempt for HerdrAppHost {
    fn attempt_focus(&self, query: &FindQuery, act: bool) -> FocusResult {
        if !self.app_available() {
            return Err(FocusFailure::new(
                FocusFailureKind::HostUnavailable,
                "The herdr-app command was not found.",
            ));
        }
        // A stopped core holds no terminal: the first session starts it, so
        // the answer is the same as for a session that is not open.
        match self.core_state() {
            HcCoreState::Stopped => return Err(FocusFailure::no_session(query, None)),
            HcCoreState::Unknown => {
                return Err(FocusFailure::new(
                    FocusFailureKind::HostUnavailable,
                    "No herdr-core socket was found.",
                ));
            }
            HcCoreState::Running => {}
        }
        let core = FocusReader::new("hc", self.hc());
        let Some(all) = self.read_terminals_by(&HostRead::Focus(&core)) else {
            return Err(core.failure_or("herdr-core answered with a list that could not be read."));
        };
        let Some(target) = self.targets_in(query, all).0.into_iter().next() else {
            return Err(FocusFailure::no_session(query, None));
        };
        if !act {
            // The window shows a terminal that has a pane or a `herdr.space`
            // label. One started outside this host with neither is unknown to
            // it: `agent.focus` then fails, and so does this check, without
            // trying.
            let window = FocusReader::new("herdr-app", self.app());
            let Some(spaces) = self.window_spaces_by(&HostRead::Focus(&window)) else {
                return Err(window
                    .failure_or("The Herdr window answered with a list that could not be read."));
            };
            return match Self::tab_of(&spaces, &target.address) {
                Some(_) => Ok(()),
                None => Err(FocusFailure::new(
                    FocusFailureKind::Failed,
                    format!(
                        "The Herdr window does not show terminal {}.",
                        target.address
                    ),
                )),
            };
        }
        let argv = herdr_app_do_argv(
            "agent.focus",
            [("terminal", target.address.as_str().into())],
        );
        let res = run(&*self.app(), &argv, &opts(tmpdir(), WINDOW_TIMEOUT_MS));
        // Exit 2 is "no Herdr window"; the listing above exits the same way,
        // so both parts give the same reason.
        let on_exit = if res.exit_code() == Some(2) {
            FocusFailureKind::HostUnavailable
        } else {
            FocusFailureKind::Failed
        };
        focus_failure("herdr-app", &argv, &res, on_exit).map_or(Ok(()), Err)
    }
}

impl CapturePart for HerdrAppHost {
    fn capture(&self, query: &FindQuery) -> Option<String> {
        let target = self.targets(query).0.into_iter().next()?;
        quiet_run(
            &*self.hc(),
            &hc_read_argv(&target.address),
            &self.hc_run(10_000, None),
        )
    }
}

impl ClosePart for HerdrAppHost {
    fn close(&self, query: &FindQuery) -> bool {
        let Some(target) = self.own_terminal(query) else {
            return false;
        };
        if quiet_run(
            &*self.hc(),
            &hc_kill_argv(&target.address),
            &self.hc_run(30_000, None),
        )
        .is_none()
        {
            return false;
        }
        // A killed terminal stays listed as finished until removed.
        let _ = quiet_run(
            &*self.hc(),
            &hc_rm_argv(&target.address),
            &self.hc_run(10_000, None),
        );
        true
    }
}

impl InterruptPart for HerdrAppHost {
    fn interrupt(&self, query: &FindQuery) -> bool {
        // For a program that reports no status the stop key is Ctrl+C,
        // which would end it.
        let Some(target) = self.own_terminal(query) else {
            return false;
        };
        if !Self::reports(&target) {
            return false;
        }
        quiet_run(
            &*self.hc(),
            &hc_interrupt_argv(&target.address),
            &self.hc_run((HC_INTERRUPT_WATCH_SECS + 10) * 1_000, None),
        )
        .is_some()
    }
}
