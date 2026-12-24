//! WezTerm: panes driven through `wezterm cli`, which talks to a running GUI
//! or mux server. Panes are addressed by their numeric id. A session launched
//! with a session id has its pane id remembered, and every part resolves that
//! pane first; otherwise a part maps the cwd to panes through `cli list`.
//! With no GUI or mux running the cli fails: that reads as "no session",
//! except for `terminal`/`session`, which fail because they cannot open one.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use command_seam::{failure_text, ran};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::contract::*;
use crate::harness::{command_argv, session_via_terminal};
use crate::hosts::registry::{HostStateOptions, registry_dir_of};
use crate::hosts::session_panes::{bound_pane, recall_session_pane, remember_session_pane};
use crate::hosts::{
    FocusReader, HostRead, Probe, Runner, delivery, focus_move, opts, quiet_run, resolve_runner,
    run, stdout, strs,
};
use crate::util::{
    hostname, js_num_str, js_to_number, non_empty, now_ms, on_path, parse_json, read_json, tmpdir,
    write_json_atomic,
};

/// Argv for `wezterm cli spawn`: a new tab running the request in its cwd,
/// `--` before the program.
///
/// # Errors
/// The errors of [`command_argv`].
pub fn wezterm_spawn_argv(
    req: &CommandRequest,
    new_window: bool,
) -> Result<Vec<String>, HostError> {
    let mut argv = strs(["cli", "spawn", "--cwd"]);
    argv.push(req.cwd.clone());
    if new_window {
        argv.push("--new-window".into());
    }
    argv.push("--".into());
    argv.extend(command_argv(req, &Platform::current())?);
    Ok(argv)
}

/// Argv for `wezterm cli list --format json`.
pub fn wezterm_list_argv() -> Vec<String> {
    strs(["cli", "list", "--format", "json"])
}

/// `send-text` argv. With `no_paste` the bytes go as typed (the Enter);
/// without it the text is a bracketed paste. Omitted text is read from stdin.
pub fn wezterm_send_text_argv(pane_id: f64, no_paste: bool, text: Option<&str>) -> Vec<String> {
    let mut argv = strs(["cli", "send-text", "--pane-id"]);
    argv.push(js_num_str(pane_id));
    if no_paste {
        argv.push("--no-paste".into());
    }
    if let Some(t) = text {
        argv.push(t.into());
    }
    argv
}

/// The pane id `cli spawn` prints, or `None`.
pub fn parse_spawned_pane(stdout: &str) -> Option<f64> {
    let t = stdout.trim();
    let id = js_to_number(t);
    (!t.is_empty() && id.fract() == 0.0 && id.is_finite() && id >= 0.0).then_some(id)
}

/// Argv for `wezterm cli activate-pane`.
pub fn wezterm_activate_argv(pane_id: f64) -> Vec<String> {
    let mut argv = strs(["cli", "activate-pane", "--pane-id"]);
    argv.push(js_num_str(pane_id));
    argv
}

/// Argv for `wezterm cli get-text`.
pub fn wezterm_get_text_argv(pane_id: f64) -> Vec<String> {
    let mut argv = strs(["cli", "get-text", "--pane-id"]);
    argv.push(js_num_str(pane_id));
    argv
}

/// Argv for `wezterm cli kill-pane`: kills the pane without asking.
pub fn wezterm_kill_pane_argv(pane_id: f64) -> Vec<String> {
    let mut argv = strs(["cli", "kill-pane", "--pane-id"]);
    argv.push(js_num_str(pane_id));
    argv
}

/// A path in comparable form: forward slashes, no trailing slash, and
/// lower-cased on Windows.
pub fn normalize_path(p: &str, platform: &Platform) -> String {
    let out = without_trailing_slash(&p.replace('\\', "/"));
    if platform.is_windows() {
        out.to_lowercase()
    } else {
        out
    }
}

fn without_trailing_slash(p: &str) -> String {
    if p.len() > 1 {
        let t = p.trim_end_matches('/');
        t.to_string()
    } else {
        p.to_string()
    }
}

/// `%XX` escapes decoded as UTF-8, as `decodeURIComponent` does; `None` for
/// a malformed escape or bytes that are not UTF-8.
fn decode_uri_component(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            // `from_str_radix` also takes a sign.
            let hex = s.get(i + 1..i + 3).filter(|h| !h.starts_with('+'))?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// A `file:` URL's host and path, as the WHATWG URL parser gives them
/// (`localhost` is no host; `.` and `..` folded), or `None` when `url` is
/// not a file URL.
fn file_url_parts(url: &str) -> Option<(String, String)> {
    let colon = url.find(':')?;
    let scheme = &url[..colon];
    if !scheme.eq_ignore_ascii_case("file") {
        return None;
    }
    let rest = url[colon + 1..].replace('\\', "/");
    let rest = rest.split(['?', '#']).next().unwrap_or("");
    let (host, path) = match rest.strip_prefix("//") {
        Some(after) => match after.find('/') {
            Some(at) => (after[..at].to_string(), after[at..].to_string()),
            None => (after.to_string(), "/".to_string()),
        },
        None => (String::new(), rest.to_string()),
    };
    if host.contains(['@', ':', ' ']) {
        return None;
    }
    let host = host.to_lowercase();
    let host = if host == "localhost" {
        String::new()
    } else {
        host
    };
    let mut segments: Vec<&str> = Vec::new();
    let parts: Vec<&str> = path.trim_start_matches('/').split('/').collect();
    let last = parts.len().saturating_sub(1);
    let mut trailing = false;
    for (i, seg) in parts.iter().enumerate() {
        match *seg {
            "." => trailing = i == last,
            ".." => {
                segments.pop();
                trailing = i == last;
            }
            s => {
                segments.push(s);
                trailing = false;
            }
        }
    }
    let mut path = format!("/{}", segments.join("/"));
    if trailing && !path.ends_with('/') {
        path.push('/');
    }
    Some((host, path))
}

/// The local path inside a pane's `cwd` field, a `file://` URL. On POSIX
/// the host must be empty, `localhost` or this machine's (else `None`, a
/// remote pane). Percent-escapes are decoded (a malformed one gives `None`);
/// on Windows `file:///C:/x` is `C:/x` and `file://server/share/x` a UNC path.
pub fn wezterm_cwd_path(url: &str, platform: &Platform, local_host: &str) -> Option<String> {
    let (host, raw_path) = file_url_parts(url)?;
    let mut path = decode_uri_component(&raw_path)?;
    if !platform.is_windows() {
        let local = local_host.to_lowercase();
        let short = local.split('.').next().unwrap_or("");
        if !host.is_empty() && host != "localhost" && host != local && host != short {
            return None;
        }
    } else {
        let b = path.as_bytes();
        if b.len() >= 3 && b[0] == b'/' && b[1].is_ascii_alphabetic() && b[2] == b':' {
            path = path[1..].to_string();
        } else if !host.is_empty() && host != "localhost" {
            path = format!("//{host}{path}");
        }
    }
    Some(path)
}

/// One pane of `cli list`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeztermRow {
    /// The pane id.
    pub pane_id: f64,
    /// The local path of the pane's cwd URL; `None` for a remote or unreadable one.
    pub path: Option<String>,
    /// The pane's `tty_name`, when reported.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tty_name: Option<String>,
    /// What the pane's tab shows: the tab's own title when one was set, else
    /// the pane's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

/// One pane at a queried cwd.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeztermPane {
    /// The pane id.
    pub pane_id: f64,
    /// The queried cwd.
    pub cwd: String,
    /// The pane's tty, when reported.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tty_name: Option<String>,
}

/// Every pane in `cli list --format json`; unparseable output yields none.
pub fn parse_wezterm_rows(stdout: &str, platform: &Platform, local_host: &str) -> Vec<WeztermRow> {
    wezterm_rows_or_none(stdout, platform, local_host).unwrap_or_default()
}

fn wezterm_rows_or_none(
    stdout: &str,
    platform: &Platform,
    local_host: &str,
) -> Option<Vec<WeztermRow>> {
    let data = parse_json(stdout)?;
    let rows = data.as_array()?;
    let mut out = Vec::new();
    for row in rows {
        let Some(obj) = row.as_object() else { continue };
        let (Some(pane_id), Some(url)) = (
            obj.get("pane_id").and_then(Value::as_f64),
            obj.get("cwd").and_then(Value::as_str),
        ) else {
            continue;
        };
        out.push(WeztermRow {
            pane_id,
            path: wezterm_cwd_path(url, platform, local_host),
            tty_name: obj
                .get("tty_name")
                .and_then(Value::as_str)
                .filter(|t| !t.is_empty())
                .map(String::from),
            // A tab has no title of its own until one is set; it then shows
            // its active pane's.
            title: non_empty(obj.get("tab_title"))
                .or_else(|| non_empty(obj.get("title")))
                .map(String::from),
        });
    }
    Some(out)
}

fn panes_in(rows: &[WeztermRow], cwd: &str, platform: &Platform) -> Vec<WeztermPane> {
    let want = normalize_path(cwd, platform);
    rows.iter()
        .filter(|r| {
            r.path
                .as_deref()
                .is_some_and(|p| normalize_path(p, platform) == want)
        })
        .map(|r| WeztermPane {
            pane_id: r.pane_id,
            cwd: cwd.to_string(),
            tty_name: r.tty_name.clone(),
        })
        .collect()
}

/// The panes in `cli list --format json` whose cwd is `cwd`.
pub fn parse_wezterm_list(
    stdout: &str,
    cwd: &str,
    platform: &Platform,
    local_host: &str,
) -> Vec<WeztermPane> {
    panes_in(
        &parse_wezterm_rows(stdout, platform, local_host),
        cwd,
        platform,
    )
}

/// A pane this host spawned, with the tty `cli list` showed for it then.
#[derive(Debug, Clone, PartialEq)]
struct SpawnedPane {
    pane_id: f64,
    tty_name: String,
    session_id: Option<String>,
}

struct SpawnedFile {
    pane: Option<SpawnedPane>,
    path: PathBuf,
    mtime: SystemTime,
}

fn spawned_dir(dir: &Path) -> PathBuf {
    dir.join("spawned")
}

fn read_spawned_files(dir: &Path) -> Vec<SpawnedFile> {
    let Ok(read) = fs::read_dir(spawned_dir(dir)) else {
        return Vec::new();
    };
    let mut names: Vec<String> = read
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".json"))
        .collect();
    names.sort();
    let mut out = Vec::new();
    for name in names {
        let path = spawned_dir(dir).join(name);
        let Ok(mtime) = fs::metadata(&path).and_then(|m| m.modified()) else {
            continue;
        };
        let data = read_json(&path);
        let obj = data.as_ref().and_then(Value::as_object);
        let get = |k: &str| obj.and_then(|o| o.get(k));
        let pane_id = get("paneId")
            .and_then(Value::as_f64)
            .filter(|n| n.fract() == 0.0 && n.is_finite());
        let tty = get("ttyName")
            .and_then(Value::as_str)
            .filter(|t| !t.is_empty());
        let pane = match (pane_id, tty) {
            (Some(pane_id), Some(tty)) => Some(SpawnedPane {
                pane_id,
                tty_name: tty.to_string(),
                session_id: get("sessionId").and_then(Value::as_str).map(String::from),
            }),
            _ => None,
        };
        out.push(SpawnedFile { pane, path, mtime });
    }
    out
}

fn remember_spawned(dir: &Path, pane: &SpawnedPane) {
    let mut obj = Map::new();
    obj.insert("paneId".into(), num(pane.pane_id));
    obj.insert("ttyName".into(), Value::String(pane.tty_name.clone()));
    if let Some(id) = &pane.session_id {
        obj.insert("sessionId".into(), Value::String(id.clone()));
    }
    let _ = fs::create_dir_all(spawned_dir(dir)).map(|()| {
        write_json_atomic(
            &spawned_dir(dir).join(format!("{}.json", js_num_str(pane.pane_id))),
            &Value::Object(obj),
        )
    });
}

/// A pane id as a JSON number: an integer when it is one.
fn num(n: f64) -> Value {
    if n.fract() == 0.0 && n.abs() < 9.0e15 {
        Value::from(n as i64)
    } else {
        serde_json::Number::from_f64(n).map_or(Value::Null, Value::Number)
    }
}

/// How long a file written before a listing is spared from pruning by it.
const PRUNE_GRACE_MS: i64 = 5_000;

/// The spawned panes `rows` (a listing taken at `listed_at`) still shows on
/// their recorded tty; every other file older than the listing (less the
/// grace) is deleted.
fn live_spawned(dir: &Path, rows: &[WeztermRow], listed_at: i64) -> Vec<SpawnedPane> {
    let cutoff = SystemTime::UNIX_EPOCH
        + Duration::from_millis(u64::try_from(listed_at - PRUNE_GRACE_MS).unwrap_or(0));
    let mut kept = Vec::new();
    for f in read_spawned_files(dir) {
        match f.pane {
            Some(p)
                if rows.iter().any(|r| {
                    r.pane_id == p.pane_id && r.tty_name.as_deref() == Some(&p.tty_name)
                }) =>
            {
                kept.push(p);
            }
            _ if f.mtime < cutoff => {
                let _ = fs::remove_file(&f.path);
            }
            _ => {}
        }
    }
    kept
}

/// A `cli list` and when it was asked for.
struct Listing {
    rows: Vec<WeztermRow>,
    at: i64,
}

/// What [`make_wezterm_host`] takes.
#[derive(Clone, Default)]
pub struct WeztermOptions {
    /// Runs `wezterm`.
    pub runner: Option<Runner>,
    /// Replaces the availability check.
    pub available: Option<Probe>,
    /// Decides cwd-URL handling and the binary name; default this OS.
    pub platform: Option<Platform>,
    /// This machine's host name for file-URL cwds; default the real one.
    pub local_host: Option<String>,
    /// Where the host keeps its files.
    pub state: HostStateOptions,
}

/// The WezTerm host; see the module doc.
pub struct WeztermHost {
    opts: WeztermOptions,
    platform: Platform,
    registry_dir: PathBuf,
}

/// The WezTerm host: drives panes through `wezterm cli` (`wezterm.exe` on
/// Windows) with a running GUI or mux server. All platforms. Remembers each
/// session's pane id under its state directory.
pub fn make_wezterm_host(opts: WeztermOptions) -> WeztermHost {
    WeztermHost {
        platform: opts.platform.clone().unwrap_or_else(Platform::current),
        registry_dir: registry_dir_of("wezterm", &opts.state),
        opts,
    }
}

impl WeztermHost {
    fn runner(&self) -> Runner {
        let bin = if self.platform.is_windows() {
            "wezterm.exe"
        } else {
            "wezterm"
        };
        resolve_runner(bin, self.opts.runner.as_ref())
    }

    fn listing(&self, cwd: &Path) -> Option<Listing> {
        let runner = self.runner();
        self.listing_by(cwd, &HostRead::Quiet(&*runner))
    }

    /// [`WeztermHost::listing`] through `read`.
    fn listing_by(&self, cwd: &Path, read: &HostRead<'_>) -> Option<Listing> {
        let at = now_ms();
        let out = read.read(&wezterm_list_argv(), &opts(cwd, 10_000))?;
        let local = self.opts.local_host.clone().unwrap_or_else(hostname);
        let rows = wezterm_rows_or_none(&out, &self.platform, &local)?;
        Some(Listing { rows, at })
    }

    fn spawned_in(&self, list: &Listing) -> Vec<f64> {
        live_spawned(&self.registry_dir, &list.rows, list.at)
            .into_iter()
            .map(|p| p.pane_id)
            .collect()
    }

    fn sessions_of(&self, list: &Listing, panes: &[(f64, String)]) -> Vec<FoundSession> {
        if panes.is_empty() {
            return Vec::new();
        }
        let spawned = live_spawned(&self.registry_dir, &list.rows, list.at);
        panes
            .iter()
            .map(|(id, cwd)| {
                let row = list.rows.iter().find(|r| r.pane_id == *id);
                FoundSession {
                    cwd: cwd.clone(),
                    // The harness is not discoverable and `cli list` has no
                    // output-recency field.
                    harness: None,
                    alive: true,
                    last_output_at: None,
                    handle: Some(Some(js_num_str(*id))),
                    session_id: Some(
                        spawned
                            .iter()
                            .find(|e| e.pane_id == *id)
                            .and_then(|e| e.session_id.clone()),
                    ),
                    title: Some(row.and_then(|r| r.title.clone())),
                    tty: Some(row.and_then(|r| r.tty_name.clone())),
                    ..Default::default()
                }
            })
            .collect()
    }

    fn spawned_and_live(&self, list: &Listing, id: f64) -> bool {
        self.spawned_in(list).contains(&id)
    }

    /// The pane for `target`: the remembered one while it is still this
    /// host's (and nothing otherwise), else the pane this host spawned at the
    /// cwd, or with `any` the first pane there.
    fn pane_for(&self, target: &FindQuery, any: bool) -> Option<f64> {
        let list = self.listing(Path::new(&target.cwd))?;
        self.pane_in(&list, target, any)
    }

    /// [`WeztermHost::pane_for`] within a listing already read.
    fn pane_in(&self, list: &Listing, target: &FindQuery, any: bool) -> Option<f64> {
        if let Some(remembered) = bound_pane(&self.registry_dir, target.session_id.as_deref()) {
            let id = js_to_number(&remembered);
            return self.spawned_and_live(list, id).then_some(id);
        }
        let panes = panes_in(&list.rows, &target.cwd, &self.platform);
        let spawned = self.spawned_in(list);
        panes
            .iter()
            .find(|p| spawned.contains(&p.pane_id))
            .or(if any { panes.first() } else { None })
            .map(|p| p.pane_id)
    }

    fn kill(&self, pane_id: f64, cwd: &str) -> bool {
        quiet_run(
            &*self.runner(),
            &wezterm_kill_pane_argv(pane_id),
            &opts(cwd, 10_000),
        )
        .is_some()
    }
}

impl Host for WeztermHost {
    fn name(&self) -> HostName {
        HostName::Wezterm
    }
    fn platforms(&self) -> Platforms {
        Platforms::All
    }
    fn available(&self) -> bool {
        if let Some(f) = &self.opts.available {
            return f();
        }
        on_path("wezterm")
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
}

impl TerminalPart for WeztermHost {
    fn terminal(&self, req: &CommandRequest) -> Result<i32, HostError> {
        let argv = wezterm_spawn_argv(req, false)?;
        let res = run(&*self.runner(), &argv, &opts(&req.cwd, 60_000));
        if !ran(&res) {
            return Err(HostError::launch(format!(
                "wezterm cli spawn failed (is a WezTerm window or mux server running?): {}",
                failure_text(&res)
            )));
        }
        // Remember the pane with its tty: `send` types only into panes spawned
        // here (still on that tty), never a plain shell.
        if let Some(pane_id) = parse_spawned_pane(&stdout(&res)) {
            let list = self.listing(Path::new(&req.cwd));
            let tty = list.as_ref().and_then(|l| {
                l.rows
                    .iter()
                    .find(|r| r.pane_id == pane_id)
                    .and_then(|r| r.tty_name.clone())
            });
            if let Some(tty_name) = tty {
                remember_spawned(
                    &self.registry_dir,
                    &SpawnedPane {
                        pane_id,
                        tty_name,
                        session_id: req.session_id.clone(),
                    },
                );
            }
            if let Some(list) = &list {
                live_spawned(&self.registry_dir, &list.rows, list.at);
            }
            if let Some(id) = &req.session_id {
                remember_session_pane(&self.registry_dir, id, &js_num_str(pane_id), &req.cwd);
            }
        }
        Ok(0)
    }
}

impl SessionPart for WeztermHost {
    fn session(&self, req: &SessionRequest) -> Result<SessionLaunch, HostError> {
        session_via_terminal(self, HostName::Wezterm, req)
    }
}

impl SendPart for WeztermHost {
    fn send(&self, req: &SendRequest) -> SendReceipt {
        // No delivery confirmation exists. Only a pane this host spawned
        // receives text: a plain shell would execute it.
        let Some(pane) = self.pane_for(&req.query(), false) else {
            return SendReceipt::REFUSED;
        };
        let r = self.runner();
        let text = run(
            &*r,
            &wezterm_send_text_argv(pane, false, None),
            &opts(&req.cwd, 15_000).input(req.text.as_bytes()),
        );
        if !ran(&text) {
            return delivery(&text);
        }
        let enter = run(
            &*r,
            &wezterm_send_text_argv(pane, true, Some("\r")),
            &opts(&req.cwd, 15_000),
        );
        // The text is in the pane even if Enter failed; do not retype it.
        if ran(&enter) {
            SendReceipt::SENT
        } else {
            SendReceipt::UNCERTAIN
        }
    }
}

impl FindPart for WeztermHost {
    fn find(&self, query: &FindQuery) -> Vec<FoundSession> {
        let Some(list) = self.listing(Path::new(&query.cwd)) else {
            return Vec::new();
        };
        let panes: Vec<(f64, String)> =
            match bound_pane(&self.registry_dir, query.session_id.as_deref()) {
                None => panes_in(&list.rows, &query.cwd, &self.platform)
                    .into_iter()
                    .map(|p| (p.pane_id, query.cwd.clone()))
                    .collect(),
                Some(bound) => {
                    let id = js_to_number(&bound);
                    if self.spawned_and_live(&list, id) {
                        vec![(id, query.cwd.clone())]
                    } else {
                        Vec::new()
                    }
                }
            };
        self.sessions_of(&list, &panes)
    }
}

impl ListPart for WeztermHost {
    fn list(&self) -> SessionListing {
        let Some(list) = self.listing(&tmpdir()) else {
            return SessionListing::empty(false);
        };
        let panes: Vec<(f64, String)> = list
            .rows
            .iter()
            .map(|r| {
                (
                    r.pane_id,
                    r.path
                        .as_deref()
                        .map_or(String::new(), without_trailing_slash),
                )
            })
            .collect();
        SessionListing {
            sessions: self.sessions_of(&list, &panes),
            complete: true,
        }
    }
}

impl FocusAttempt for WeztermHost {
    fn attempt_focus(&self, query: &FindQuery, act: bool) -> FocusResult {
        let runner = self.runner();
        let lookup = FocusReader::new("wezterm", runner.clone());
        let Some(list) = self.listing_by(Path::new(&query.cwd), &HostRead::Focus(&lookup)) else {
            return Err(
                lookup.failure_or("WezTerm answered with a pane list that could not be read.")
            );
        };
        let Some(pane) = self.pane_in(&list, query, true) else {
            return Err(FocusFailure::no_session(query, None));
        };
        if !act {
            return Ok(());
        }
        // activate-pane selects the pane within its tab/window; the docs do
        // not say it raises the OS window, so a backgrounded WezTerm may stay
        // behind.
        focus_move(
            "wezterm",
            &*runner,
            &wezterm_activate_argv(pane),
            &opts(&query.cwd, 10_000),
        )
    }
}

impl CapturePart for WeztermHost {
    fn capture(&self, query: &FindQuery) -> Option<String> {
        let pane = self.pane_for(query, true)?;
        quiet_run(
            &*self.runner(),
            &wezterm_get_text_argv(pane),
            &opts(&query.cwd, 10_000),
        )
    }
}

impl ClosePart for WeztermHost {
    fn close(&self, query: &FindQuery) -> bool {
        // Killing is destructive: the pane must be the one remembered for the
        // session, spawned here, still on its tty, and still at its cwd.
        let Some(session_id) = &query.session_id else {
            return self
                .pane_for(query, false)
                .is_some_and(|p| self.kill(p, &query.cwd));
        };
        let Some(remembered) = recall_session_pane(&self.registry_dir, session_id) else {
            return false;
        };
        let id = js_to_number(&remembered.pane);
        let Some(list) = self.listing(Path::new(&query.cwd)) else {
            return false;
        };
        if !self.spawned_and_live(&list, id) {
            return false;
        }
        panes_in(&list.rows, &remembered.cwd, &self.platform)
            .iter()
            .any(|p| p.pane_id == id)
            && self.kill(id, &query.cwd)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_escape_is_two_hex_digits() {
        assert_eq!(decode_uri_component("a%20b").as_deref(), Some("a b"));
        assert_eq!(decode_uri_component("a%+5b"), None);
        assert_eq!(decode_uri_component("a%2"), None);
    }
}
