//! One call spec for headless coding-agent CLIs: claude, codex, antigravity,
//! opencode, copilot, pi, qwen, droid, cursor and deepseek. Declare the
//! prompt, permissions, context and output shape once; an adapter plans the
//! exact command line for one CLI, [`call_agent`] runs it with a timeout and
//! an output cap, and the result and the conversation come back in one
//! shape.
//!
//! The Rust twin of the TypeScript `@osdlc/agent-call`. The two are held
//! together by the conformance suite in `packages/conformance/agent-call/`,
//! and every type serializes with the TypeScript field names.
//!
//! ```no_run
//! use osdlc_agent_call::{AgentCallSpec, AgentName, CallOptions, CommandOptions, adapter_for, call_agent};
//!
//! let adapter = adapter_for(AgentName::Claude, CommandOptions::default());
//! let spec = AgentCallSpec {
//!     timeout_ms: Some(120_000),
//!     ..AgentCallSpec::new("Summarize README.md in one sentence.")
//! };
//! let result = call_agent(adapter.as_ref(), &spec, CallOptions::default())?;
//! if result.ok {
//!     println!("{}", result.text);
//! } else if let Some(error) = &result.error {
//!     eprintln!("{error}");
//! }
//! # Ok::<(), osdlc_agent_call::CallAgentError>(())
//! ```
//!
//! Modules of the TypeScript package map to these items:
//!
//! - spec: [`AgentCallSpec`] and its parts
//! - plan: [`plan_call`], [`PlannedCall`], [`CapabilityNote`], [`TMP_TOKEN`]
//! - run: [`call_agent`], [`AgentResult`], [`CallError`], [`CallOptions`]
//! - registry: [`adapter_for`], [`BUILTIN_AGENTS`], [`detect_agents`]
//! - parse and failure: [`parse_output`], [`classify_failure`]
//! - conversation: [`Conversation`], [`assistant_text`], [`tool_calls`]
//! - model-args and interactive: [`model_args`], [`interactive_argv`] and the
//!   claude launch helpers
//! - session-argv: [`session_id_from_argv`], the session id read back from a
//!   command line
//! - keys: [`parse_key_list`], [`KeyRing`] and [`call_with_keys`], several API
//!   keys tried in turn
//! - models: [`models`], the effort levels
//! - cli: [`cli`], the `agent-call run` command line (feature `cli`)

#![forbid(unsafe_code)]

mod adapters;
#[cfg(feature = "cli")]
pub mod cli;
mod conversation;
mod env;
mod failure;
mod interactive;
mod js;
mod keys;
mod locked;
mod model_args;
pub mod models;
mod parse;
mod paths;
mod plan;
mod project_files;
mod registry;
mod reset;
mod run;
mod session_argv;
mod spawn;
mod spec;

pub use adapters::antigravity::{
    AntigravityAdapter, AntigravityAdapterOptions, antigravity_adapter,
};
pub use adapters::claude::{
    ClaudeAdapter, ClaudeAdapterOptions, claude_adapter, claude_plugin_argv, claude_resume_flag,
};
pub use adapters::codex::{CodexAdapter, CodexAdapterOptions, codex_adapter};
pub use adapters::copilot::{CopilotAdapter, CopilotAdapterOptions, copilot_adapter};
pub use adapters::cursor::{CursorAdapter, CursorAdapterOptions, cursor_adapter};
pub use adapters::cursor_permissions::{CursorRuleMapping, RuleKind, map_cursor_tool};
pub use adapters::custom::{
    ArgsFn, CustomAdapter, CustomAdapterOptions, ParseFn, PromptVia, custom_adapter,
};
pub use adapters::deepseek::{DeepseekAdapter, DeepseekAdapterOptions, deepseek_adapter};
pub use adapters::droid::{DroidAdapter, DroidAdapterOptions, droid_adapter};
pub use adapters::opencode::{OpencodeAdapter, OpencodeAdapterOptions, opencode_adapter};
pub use adapters::pi::{PiAdapter, PiAdapterOptions, pi_adapter};
pub use adapters::qwen::{QwenAdapter, QwenAdapterOptions, qwen_adapter};
pub use adapters::shared::CommandOptions;
pub use adapters::template::{
    TemplateAdapter, TemplateAdapterOptions, TemplateError, template_adapter, template_refusal,
};
pub use adapters::{
    AgentAdapter, BoxError, CutShortBy, ParseError, ParsedOutput, PlanError, RawProcessOutput,
    Stream,
};
pub use conversation::{
    CONVERSATION_SCHEMA, Conversation, ConversationMessage, Part, RawTranscript, Role, Usage,
    assistant_text, tool_calls,
};
pub use env::{BASELINE_ENV, child_env, env_policy_lines, missing_path_reason};
pub use failure::{AgentRef, ClassifyOptions, FailureCause, FailureOutput, classify_failure};
pub use interactive::{
    CLAUDE_HOOK_EVENTS, ClaudeHookSpec, ClaudeLaunchFlags, ClaudeSessionFlags, InteractiveError,
    InteractiveSpec, claude_hook_settings, claude_resume_argv, claude_session_argv,
    has_interactive_argv, interactive_argv,
};
pub use keys::{KeyRing, KeyedCall, RetireCause, RetiredKey, call_with_keys, parse_key_list};
pub use model_args::{ModelArgsRefused, ModelChoice, model_args, model_args_refusal};
pub use models::{EFFORT_LEVELS, EffortLevel, UnknownEffort};
pub use parse::{ParseOptions, parse_output};
pub use plan::{
    CapabilityNote, MergeFn, NotAJsonObject, PlannedCall, ProjectFileEdit, Support, TMP_TOKEN,
    TempFile, plan_call,
};
pub use registry::{AgentAvailability, BUILTIN_AGENTS, adapter_for, detect_agents};
pub use run::{
    AgentResult, CallAgentError, CallError, CallErrorReason, CallOptions, OutputCallback,
    SpawnCallback, call_agent,
};
pub use session_argv::session_id_from_argv;
pub use spawn::CancelToken;
pub use spec::{
    AgentCallSpec, AgentName, ContextSpec, InheritEnv, Limits, McpSpec, OutputFormat, OutputSpec,
    PermissionMode, PermissionSpec, PluginSpec, SessionSpec, UnknownAgent,
};

/// Internals the conformance suite drives. Not part of the API: they may
/// change in any release.
#[doc(hidden)]
pub mod __conformance {
    pub use crate::js::{js_number, stringify, stringify_pretty};
    pub use crate::registry::{detect_rule, is_cursor_version, version_line};
    pub use crate::run::assemble_result;
    pub use crate::spawn::{StreamCollector, incomplete_utf8_tail};
}
