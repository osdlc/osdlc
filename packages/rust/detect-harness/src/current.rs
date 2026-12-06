//! [`current`]: which harness this process runs inside, from its environment.
//!
//! Each harness sets a variable in the processes it starts; the table is
//! [`HarnessLocations::current_env`](crate::HarnessLocations::current_env).
//! The order of the checks:
//!   1. every harness's `current_env`;
//!   2. `AI_AGENT`, a cross-vendor convention, mapped through [`harness_id`];
//!   3. every harness's `weak_env`, variables that may also be set outside the
//!      harness (Cursor's `CURSOR_TRACE_ID` is set in its editor terminal).
//!
//! Antigravity sets no variable this crate knows, so it is reported only
//! through `AI_AGENT`.

use serde::{Deserialize, Serialize};

use crate::harnesses::{BUILTIN_HARNESSES, BuiltinHarness, harness_id};
use crate::locations::{Env, HarnessLocations, locations};

/// The harness a process runs inside, and the variable that says so.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CurrentHarness {
    /// The harness.
    pub harness: BuiltinHarness,
    /// The environment variable that decided it.
    pub evidence: String,
}

fn first_set(env: &Env, list: fn(&HarnessLocations) -> &[String]) -> Option<CurrentHarness> {
    BUILTIN_HARNESSES.into_iter().find_map(|harness| {
        list(locations(harness))
            .iter()
            .find(|name| env.get(name.as_str()).is_some_and(|v| !v.is_empty()))
            .map(|name| CurrentHarness {
                harness,
                evidence: name.clone(),
            })
    })
}

/// The harness `env` belongs to, or `None` when none of the known variables is
/// set. Pass [`process_env`] for this process.
pub fn current(env: &Env) -> Option<CurrentHarness> {
    if let Some(strong) = first_set(env, |l| &l.current_env) {
        return Some(strong);
    }
    let declared = env
        .get("AI_AGENT")
        .filter(|v| !v.is_empty())
        .and_then(|v| harness_id(&v.trim().to_lowercase()));
    if let Some(harness) = declared {
        return Some(CurrentHarness {
            harness,
            evidence: "AI_AGENT".into(),
        });
    }
    first_set(env, |l| &l.weak_env)
}

/// This process's environment, as an [`Env`]. A variable whose name or value
/// is not UTF-8 is left out.
pub fn process_env() -> Env {
    std::env::vars_os()
        .filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)))
        .collect()
}
