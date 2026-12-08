//! One shape for the payload a coding-agent harness sends on a hook's stdin:
//! the `./hook` entry of the TypeScript twin.
//!
//! Each harness sends its own JSON. This module reads the envelope every hook
//! needs out of it: the `harness`, the `event`, the `session_id`, the `cwd`
//! and the `transcript_path`, and the per-prompt id when there is one. The
//! body is kept whole in `raw`, and `missing` names the envelope fields the
//! payload did not carry. Only the envelope is normalised: an event's body
//! stays in `raw` as the harness sent it, and the typed readers take fields
//! from it.
//!
//! Parsing is tolerant. A payload that is not an object, or an event this
//! version does not know, still produces an envelope, because a hook must
//! never fail on a shape a newer harness adds.
//!
//! The whole module is experimental, as in the TypeScript twin.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::js;

/// The harness ids whose payloads [`normalize_hook`] reads without help: the
/// ids `detect-harness` uses for Claude Code, Codex, Cursor, pi and opencode,
/// so an envelope joins a harness report by id. Claude Code and Codex send the
/// envelope keys natively. Cursor's payload must be re-keyed first
/// (`conversation_id` to `session_id`, `generation_id` to `prompt_id` and so
/// on), and pi and opencode have no hooks of their own: an extension or
/// plugin forwards their events in Claude Code's vocabulary.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[non_exhaustive]
pub enum HookHarness {
    /// Claude Code.
    Claude,
    /// Codex.
    Codex,
    /// Cursor.
    Cursor,
    /// pi.
    Pi,
    /// opencode.
    Opencode,
}

impl HookHarness {
    /// Every harness, in the TypeScript twin's `HOOK_HARNESSES` order.
    pub const ALL: [Self; 5] = [
        Self::Claude,
        Self::Codex,
        Self::Cursor,
        Self::Pi,
        Self::Opencode,
    ];

    /// The harness id: `claude`, `codex`, `cursor`, `pi` or `opencode`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Cursor => "cursor",
            Self::Pi => "pi",
            Self::Opencode => "opencode",
        }
    }

    /// The harness with id `id`, or `None`.
    pub fn from_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|h| h.as_str() == id)
    }

    /// The payload key holding this harness's per-prompt id.
    fn prompt_id_key(self) -> &'static str {
        match self {
            Self::Codex => "turn_id",
            _ => "prompt_id",
        }
    }
}

/// An envelope field a payload can lack. [`HookEnvelope::missing`] lists them
/// in this order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HookEnvelopeField {
    /// `hook_event_name`, written `event`.
    Event,
    /// `session_id`.
    SessionId,
    /// `cwd`.
    Cwd,
    /// `transcript_path`.
    TranscriptPath,
}

impl HookEnvelopeField {
    /// Every field, in the order `missing` lists them.
    pub const ALL: [Self; 4] = [
        Self::Event,
        Self::SessionId,
        Self::Cwd,
        Self::TranscriptPath,
    ];
}

/// The envelope of one hook payload: who sent it, which event, for which
/// session and directory, and the body as sent. Every field the payload lacks
/// is named in `missing`: `event` is then `unknown`, the others `None`.
///
/// Serialises as the TypeScript twin's `HookEnvelopeSchema`, in its key order.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HookEnvelope {
    /// Who sent the payload.
    pub harness: HookHarness,
    /// The harness's own event name (`hook_event_name`), or `unknown` when the
    /// payload has none.
    pub event: String,
    /// `session_id`.
    #[serde(deserialize_with = "js::de::required")]
    pub session_id: Option<String>,
    /// `cwd`.
    #[serde(deserialize_with = "js::de::required")]
    pub cwd: Option<String>,
    /// `transcript_path`.
    #[serde(deserialize_with = "js::de::required")]
    pub transcript_path: Option<String>,
    /// The harness's per-prompt id (Claude Code `prompt_id`, Codex `turn_id`),
    /// when the payload carries one.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "js::de::some"
    )]
    pub prompt_id: Option<String>,
    /// The payload as the harness sent it. `None` when it was not a JSON object.
    #[serde(deserialize_with = "js::de::required")]
    pub raw: Option<Map<String, Value>>,
    /// The envelope fields the payload lacked.
    pub missing: Vec<HookEnvelopeField>,
}

fn non_empty_string(v: Option<&Value>) -> Option<String> {
    match v {
        Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

/// The envelope of `payload`, a `harness` hook's stdin as parsed JSON. The
/// payload must already be in the shape Claude Code and Codex share
/// (`hook_event_name`, `session_id`, `cwd`, `transcript_path`); see
/// [`HookHarness`] for the harnesses that need re-keying first. An empty
/// string counts as missing. A non-object payload yields `event: "unknown"`
/// with every field missing and `raw: None`.
///
/// ```
/// use agent_observe::hook::{normalize_hook, HookEnvelopeField, HookHarness};
///
/// let payload = serde_json::json!({"hook_event_name": "Stop", "session_id": "s-1"});
/// let envelope = normalize_hook(HookHarness::Claude, &payload);
/// assert_eq!(envelope.event, "Stop");
/// assert_eq!(
///     envelope.missing,
///     [HookEnvelopeField::Cwd, HookEnvelopeField::TranscriptPath]
/// );
/// ```
pub fn normalize_hook(harness: HookHarness, payload: &Value) -> HookEnvelope {
    let raw = payload.as_object().cloned();
    let get = |key: &str| non_empty_string(raw.as_ref().and_then(|r| r.get(key)));
    let event = get("hook_event_name");
    let session_id = get("session_id");
    let cwd = get("cwd");
    let transcript_path = get("transcript_path");
    let prompt_id = get(harness.prompt_id_key());
    let missing = [
        (HookEnvelopeField::Event, event.is_none()),
        (HookEnvelopeField::SessionId, session_id.is_none()),
        (HookEnvelopeField::Cwd, cwd.is_none()),
        (HookEnvelopeField::TranscriptPath, transcript_path.is_none()),
    ]
    .into_iter()
    .filter_map(|(field, absent)| absent.then_some(field))
    .collect();
    HookEnvelope {
        harness,
        event: event.unwrap_or_else(|| "unknown".to_string()),
        session_id,
        cwd,
        transcript_path,
        prompt_id,
        raw,
        missing,
    }
}

/// Parses hook stdin `text` and normalises it with [`normalize_hook`]. Text
/// that is not JSON is a payload-less envelope.
pub fn normalize_hook_text(harness: HookHarness, text: &str) -> HookEnvelope {
    let payload = serde_json::from_str(text).unwrap_or(Value::Null);
    normalize_hook(harness, &payload)
}

/// Whether a `Notification` event's `notification_type` means the agent waits
/// on a person: a permission prompt or an elicitation dialog.
pub fn is_permission_notification(notification_type: Option<&str>) -> bool {
    matches!(
        notification_type,
        Some("permission_prompt" | "elicitation_dialog")
    )
}

/// A string field of the payload's body, or `None` when it is absent or not
/// a string.
pub fn raw_string<'a>(envelope: &'a HookEnvelope, key: &str) -> Option<&'a str> {
    raw_value(envelope, key).and_then(Value::as_str)
}

/// A number field of the payload's body, or `None` when it is absent or not
/// a number. JSON has no infinite numbers, so every number read is finite.
pub fn raw_number(envelope: &HookEnvelope, key: &str) -> Option<f64> {
    raw_value(envelope, key).and_then(Value::as_f64)
}

/// A field of the payload's body, whatever its type; `None` when it is absent.
pub fn raw_value<'a>(envelope: &'a HookEnvelope, key: &str) -> Option<&'a Value> {
    envelope.raw.as_ref().and_then(|raw| raw.get(key))
}
