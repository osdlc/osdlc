//! The locked read-only posture, `permissions.locked`: which specs can hold it,
//! and the refusal for the rest.

use std::path::{Path, PathBuf};

use indexmap::IndexMap;
use serde_json::Value;

use crate::adapters::PlanError;
use crate::js;
use crate::paths::{escapes, resolve};
use crate::plan::{PlannedCall, Support};
use crate::spec::{AgentCallSpec, PermissionMode};

/// The only built-in tools a locked call may have: claude's tools that read
/// files.
pub(crate) const LOCKED_TOOLS: [&str; 3] = ["Read", "Grep", "Glob"];

/// Variables a locked claude always gets, over whatever the host or
/// `spec.env` sets. Set to 1, this one makes claude load the `CLAUDE.md` and
/// rules of every `context.dirs` entry as instructions.
const LOCKED_ENV: [(&str, &str); 1] = [("CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD", "0")];

/// Lays [`LOCKED_ENV`] over `env`. A name in another case goes too: on Windows
/// it is the same variable, and the last one set would win.
pub(crate) fn lock_env(env: &mut IndexMap<String, String>) {
    env.retain(|name, _| {
        !LOCKED_ENV
            .iter()
            .any(|(locked, _)| name.eq_ignore_ascii_case(locked))
    });
    env.extend(LOCKED_ENV.map(|(name, value)| (name.to_string(), value.to_string())));
}

pub(crate) const FIELD: &str = "permissions.locked";

fn refused(agent: &str, refusal: impl Into<String>) -> PlanError {
    PlanError::LockedRefused {
        name: agent.to_string(),
        refusal: refusal.into(),
    }
}

/// Why a spec cannot be locked, or `None` when it can: it is not read-only,
/// it sets a field that would give the agent back something the lock takes
/// away, or it names a context file that the lock keeps the agent from reading.
fn locked_conflict(spec: &AgentCallSpec) -> Option<String> {
    if spec.mode() != Some(PermissionMode::ReadOnly) {
        return Some("needs permissions.mode 'read-only'".into());
    }
    let extra = spec
        .tool_set()
        .unwrap_or_default()
        .iter()
        .find(|tool| !LOCKED_TOOLS.contains(&tool.as_str()));
    if let Some(extra) = extra {
        return Some(format!(
            "allows only the tools {}, not {}",
            LOCKED_TOOLS.join(", "),
            js::stringify(&Value::from(extra.as_str()))
        ));
    }
    let loosening = [
        ("permissions.allowTools", !spec.allow_tools().is_empty()),
        ("mcp.servers", spec.servers().is_some_and(|s| !s.is_empty())),
        (
            "plugins",
            spec.plugins
                .as_ref()
                .is_some_and(|p| !p.dirs.is_empty() || !p.disable.is_empty()),
        ),
        ("session.resume", spec.resume().is_some()),
        ("session.continueLast", spec.continue_last()),
        ("extraArgs", !spec.extra_args().is_empty()),
    ];
    if let Some((field, _)) = loosening.iter().find(|(_, set)| *set) {
        return Some(format!("cannot be combined with {field}"));
    }
    unreadable_file(spec).map(|file| {
        format!(
            "cannot read the context.files entry {}: it is outside cwd and context.dirs",
            js::stringify(&Value::from(file))
        )
    })
}

/// The first of `context.files` that a locked agent is refused: it is named in
/// the prompt, and read with a tool. Paths are compared by name, so nothing is
/// read here: a link is not followed, and `~` is not expanded.
fn unreadable_file(spec: &AgentCallSpec) -> Option<&str> {
    let here = std::env::current_dir().unwrap_or_default();
    let cwd = resolve(&here, spec.cwd.as_deref().unwrap_or(Path::new("")));
    let mut readable: Vec<PathBuf> = vec![cwd.clone()];
    readable.extend(spec.dirs().iter().map(|dir| resolve(&cwd, Path::new(dir))));
    spec.files().iter().map(String::as_str).find(|file| {
        let file = resolve(&cwd, Path::new(file));
        readable.iter().all(|dir| escapes(dir, &file))
    })
}

/// Refuses a locked spec that the lock cannot hold with. For an adapter that
/// can lock.
pub(crate) fn check_locked(agent: &str, spec: &AgentCallSpec) -> Result<(), PlanError> {
    match locked_conflict(spec) {
        Some(conflict) if spec.locked() => Err(refused(agent, conflict)),
        _ => Ok(()),
    }
}

/// Refuses a locked spec outright. For an adapter whose CLI cannot express
/// the posture.
pub(crate) fn refuse_locked(agent: &str, spec: &AgentCallSpec) -> Result<(), PlanError> {
    if spec.locked() {
        return Err(refused(
            agent,
            "is not supported by this agent; only claude can hold to it",
        ));
    }
    Ok(())
}

/// The plan, unless its spec is locked and the adapter did not say it applied
/// the lock: an adapter written elsewhere may not know the field.
pub(crate) fn held_lock(
    planned: PlannedCall,
    spec: &AgentCallSpec,
) -> Result<PlannedCall, PlanError> {
    let held = planned
        .notes
        .iter()
        .any(|n| n.field == FIELD && n.support == Support::Native);
    if !held {
        refuse_locked(&planned.agent, spec)?;
    }
    Ok(planned)
}
