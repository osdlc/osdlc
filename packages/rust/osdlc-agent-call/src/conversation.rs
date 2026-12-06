//! The normalized conversation model, an optional result of a call.
//!
//! An adapter can convert its raw transcript into this shape for analysis
//! after the run. The raw transcript is kept in [`Conversation::raw`], so
//! normalizing loses no information. The shape follows the common core of the
//! OpenTelemetry GenAI conventions and the Vercel AI SDK message model:
//! role-tagged messages made of typed parts, plus run-level usage, cost and
//! timing. It serializes as `agent-conversation/1`, the TypeScript twin's
//! shape.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::js::num;

/// The [`Conversation::schema`] value of this model. Its version is part of
/// the string.
pub const CONVERSATION_SCHEMA: &str = "agent-conversation/1";

/// Who produced a message. Tool results travel under `tool`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    /// A system message.
    System,
    /// The person, or the prompt.
    User,
    /// The agent.
    Assistant,
    /// A tool's result.
    Tool,
}

/// One typed piece of a message.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum Part {
    /// Text.
    Text {
        /// The text.
        text: String,
    },
    /// Reasoning the agent showed.
    Reasoning {
        /// The reasoning text.
        text: String,
    },
    /// A tool call.
    #[serde(rename_all = "camelCase")]
    ToolCall {
        /// The call's id, when the transcript has one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        call_id: Option<String>,
        /// The tool's name.
        name: String,
        /// The call's input as the transcript has it; `None` when it has none.
        /// Read from JSON, `null` is `Some(Value::Null)`.
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            deserialize_with = "crate::js::present"
        )]
        input: Option<Value>,
    },
    /// A tool's result.
    #[serde(rename_all = "camelCase")]
    ToolResult {
        /// The id of the call it answers.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        call_id: Option<String>,
        /// The tool's name, when known.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        /// The result as the transcript has it; `None` when it has none.
        /// Read from JSON, `null` is `Some(Value::Null)`.
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            deserialize_with = "crate::js::present"
        )]
        output: Option<Value>,
        /// Whether the tool failed.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        is_error: Option<bool>,
    },
}

impl Part {
    pub(crate) fn text(text: impl Into<String>) -> Self {
        Self::Text { text: text.into() }
    }

    pub(crate) fn reasoning(text: impl Into<String>) -> Self {
        Self::Reasoning { text: text.into() }
    }
}

/// One message of a conversation: a role and its typed parts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConversationMessage {
    /// Who produced it.
    pub role: Role,
    /// Its parts, in order.
    pub parts: Vec<Part>,
    /// ISO 8601, when the source transcript carries timestamps.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timestamp: Option<String>,
}

impl ConversationMessage {
    pub(crate) fn new(role: Role, parts: Vec<Part>) -> Self {
        Self {
            role,
            parts,
            timestamp: None,
        }
    }
}

/// Token counts for a run. Each is present only when the agent reports it,
/// as the JSON number it reported.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    /// Input tokens (cache reads excluded where the agent says so).
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "num::ser_opt"
    )]
    pub input_tokens: Option<f64>,
    /// Output tokens, reasoning included.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "num::ser_opt"
    )]
    pub output_tokens: Option<f64>,
    /// Tokens read from the prompt cache.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "num::ser_opt"
    )]
    pub cache_read_tokens: Option<f64>,
    /// Tokens written to the prompt cache.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "num::ser_opt"
    )]
    pub cache_write_tokens: Option<f64>,
    /// The agent's own total.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "num::ser_opt"
    )]
    pub total_tokens: Option<f64>,
}

/// The untouched source transcript of a conversation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RawTranscript {
    /// The source encoding, such as `claude/stream-json`.
    pub format: String,
    /// The transcript: parsed events, a parsed envelope or the text.
    pub data: Value,
}

/// A run converted into the normalized model.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    /// Always [`CONVERSATION_SCHEMA`].
    pub schema: String,
    /// The adapter's name, such as `claude`.
    pub agent: String,
    /// The model, when the transcript names it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The session id, when the transcript has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// The messages, in order.
    pub messages: Vec<ConversationMessage>,
    /// Token counts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<Usage>,
    /// Cost in US dollars.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "num::ser_opt"
    )]
    pub cost_usd: Option<f64>,
    /// Duration the agent reported, in milliseconds.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "num::ser_opt"
    )]
    pub duration_ms: Option<f64>,
    /// Why the run stopped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_reason: Option<String>,
    /// The untouched source transcript.
    pub raw: RawTranscript,
}

impl Conversation {
    pub(crate) fn new(agent: &str, messages: Vec<ConversationMessage>, raw: RawTranscript) -> Self {
        Self {
            schema: CONVERSATION_SCHEMA.to_string(),
            agent: agent.to_string(),
            model: None,
            session_id: None,
            messages,
            usage: None,
            cost_usd: None,
            duration_ms: None,
            stop_reason: None,
            raw,
        }
    }
}

/// The text of every non-empty `text` part of the assistant's messages,
/// joined by newlines.
pub fn assistant_text(conversation: &Conversation) -> String {
    let mut chunks = Vec::new();
    for message in &conversation.messages {
        if message.role != Role::Assistant {
            continue;
        }
        for part in &message.parts {
            if let Part::Text { text } = part
                && !text.is_empty()
            {
                chunks.push(text.as_str());
            }
        }
    }
    chunks.join("\n")
}

/// Every tool call across the conversation, in order. Each is a
/// [`Part::ToolCall`].
pub fn tool_calls(conversation: &Conversation) -> Vec<&Part> {
    conversation
        .messages
        .iter()
        .flat_map(|m| &m.parts)
        .filter(|p| matches!(p, Part::ToolCall { .. }))
        .collect()
}
