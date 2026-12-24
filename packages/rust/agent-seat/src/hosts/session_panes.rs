//! A host's memory of which pane belongs to which session:
//! `<dir>/sessions/<slug>.json` ([`session_id_slug`]
//! with a 128-bit hash), holding the session id, the host's own pane
//! identifier and the cwd it was opened in. The host writes it when it opens
//! a pane for a session and resolves later parts for that session through it.
//!
//! The identifier is only a hint: a host checks it against its own live
//! listing before acting, because panes close and a restarted app reissues
//! ids.

use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::util::{read_json, session_id_slug, time_ms, write_json_atomic};

/// What a host remembers about the pane it opened for a session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RememberedPane {
    /// The host's own pane identifier.
    pub pane: String,
    /// The working directory the pane was opened in.
    pub cwd: String,
}

/// One remembered pane with the session it belongs to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionPane {
    /// The caller's session id.
    pub session_id: String,
    /// The host's own pane identifier.
    pub pane: String,
    /// The working directory the pane was opened in.
    pub cwd: String,
}

/// `<dir>/sessions/<slug>.json`.
fn file_path(dir: &Path, session_id: &str) -> PathBuf {
    dir.join("sessions")
        .join(format!("{}.json", session_id_slug(session_id, 32)))
}

/// The pane remembered for `session_id`, or `None`. A file that names
/// another id is ignored.
pub fn recall_session_pane(dir: &Path, session_id: &str) -> Option<RememberedPane> {
    let data = read_json(&file_path(dir, session_id))?;
    let obj = data.as_object()?;
    if obj.get("id")?.as_str()? != session_id {
        return None;
    }
    Some(RememberedPane {
        pane: obj.get("pane")?.as_str()?.to_string(),
        cwd: obj.get("cwd")?.as_str()?.to_string(),
    })
}

/// Every pane remembered under `dir`, newest file first. An unreadable
/// directory or file is skipped.
pub fn remembered_session_panes(dir: &Path) -> Vec<SessionPane> {
    let folder = dir.join("sessions");
    let Ok(read) = fs::read_dir(&folder) else {
        return Vec::new();
    };
    let mut names: Vec<String> = read
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".json"))
        .collect();
    names.sort();
    let mut found: Vec<(SessionPane, f64)> = Vec::new();
    for name in names {
        let path = folder.join(name);
        let Some(data) = read_json(&path) else {
            continue;
        };
        let Some(obj) = data.as_object() else {
            continue;
        };
        let (Some(id), Some(pane), Some(cwd)) = (
            obj.get("id").and_then(|v| v.as_str()),
            obj.get("pane").and_then(|v| v.as_str()),
            obj.get("cwd").and_then(|v| v.as_str()),
        ) else {
            continue;
        };
        let mtime = time_ms(fs::metadata(&path).and_then(|m| m.modified()));
        found.push((
            SessionPane {
                session_id: id.to_string(),
                pane: pane.to_string(),
                cwd: cwd.to_string(),
            },
            mtime,
        ));
    }
    found.sort_by(|a, b| b.1.total_cmp(&a.1));
    found.into_iter().map(|(p, _)| p).collect()
}

/// The session a listed pane was opened for: the newest of `remembered` with
/// that pane id that `is_same_pane` accepts, or `None`. The id alone proves
/// nothing, so each host passes its own second check.
pub fn session_of_pane(
    remembered: &[SessionPane],
    pane: &str,
    is_same_pane: impl Fn(&SessionPane) -> bool,
) -> Option<String> {
    remembered
        .iter()
        .find(|r| r.pane == pane && is_same_pane(r))
        .map(|r| r.session_id.clone())
}

/// The pane remembered for `session_id`, or `None` when there is no id or
/// none was remembered.
pub fn bound_pane(dir: &Path, session_id: Option<&str>) -> Option<String> {
    recall_session_pane(dir, session_id?).map(|r| r.pane)
}

/// Remembers `pane_id` (opened in `cwd`) for `session_id`. A failure is
/// reported on stderr and not returned: the session still runs, and later
/// requests for it resolve by cwd.
pub fn remember_session_pane(dir: &Path, session_id: &str, pane_id: &str, cwd: &str) {
    let result = fs::create_dir_all(dir.join("sessions"))
        .map_err(|e| e.to_string())
        .and_then(|()| {
            write_json_atomic(
                &file_path(dir, session_id),
                &json!({ "id": session_id, "pane": pane_id, "cwd": cwd }),
            )
        });
    if let Err(detail) = result {
        // Not `eprintln!`, which panics when nobody reads stderr any more.
        let _ = writeln!(
            std::io::stderr(),
            "[host] could not remember the pane of session {session_id}: {detail}"
        );
    }
}
