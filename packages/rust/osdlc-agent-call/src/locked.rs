//! The locked read-only posture, `permissions.locked`: which specs can hold it,
//! and the refusal for the rest.

use serde_json::Value;

use crate::adapters::PlanError;
use crate::js;
use crate::plan::{PlannedCall, Support};
use crate::spec::{AgentCallSpec, PermissionMode};

/// The only built-in tools a locked call may have: claude's tools that read
/// files.
pub(crate) const LOCKED_TOOLS: [&str; 3] = ["Read", "Grep", "Glob"];

pub(crate) const FIELD: &str = "permissions.locked";

fn refused(agent: &str, refusal: impl Into<String>) -> PlanError {
    PlanError::LockedRefused {
        name: agent.to_string(),
        refusal: refusal.into(),
    }
}

/// Why a spec cannot be locked, or `None` when it can: it is not read-only,
/// or it sets a field that would give the agent back something the lock takes
/// away.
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
    loosening
        .iter()
        .find(|(_, set)| *set)
        .map(|(field, _)| format!("cannot be combined with {field}"))
}

/// Refuses a locked spec that sets a field the lock cannot hold with. For an
/// adapter that can lock.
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
