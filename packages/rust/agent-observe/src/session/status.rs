//! The harness-independent statuses a hook payload maps to, and how each
//! maps to a session state. Each harness maps its own hook events to
//! [`AgentStatus`]. The reducer, not this module, decides whether a move is
//! legal from the session's current state.

use serde::{Deserialize, Serialize};

use super::model::SessionRunState;

/// What a harness hook reports about its agent: the prompt was `delivered`
/// (the harness started), it is `working`, `idle`, it `needs_input`, or it
/// `ended`. A closed union: a new value is a breaking change.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentStatus {
    /// The prompt was delivered: the harness started.
    Delivered,
    /// The agent is working.
    Working,
    /// The agent is idle.
    Idle,
    /// The agent waits on a person.
    NeedsInput,
    /// The agent ended.
    Ended,
}

/// The session state a hook status reports: `needs_input` is
/// `waiting_for_input`, `idle` is `idle`, `ended` is `ended`, and `delivered`
/// (the harness started) and `working` are `running`.
pub fn run_state_for_status(status: AgentStatus) -> SessionRunState {
    match status {
        AgentStatus::NeedsInput => SessionRunState::WaitingForInput,
        AgentStatus::Idle => SessionRunState::Idle,
        AgentStatus::Ended => SessionRunState::Ended,
        AgentStatus::Delivered | AgentStatus::Working => SessionRunState::Running,
    }
}
