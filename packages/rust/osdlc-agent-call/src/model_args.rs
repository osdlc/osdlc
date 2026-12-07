//! The model and effort flags of the tools whose command line a caller
//! builds itself.

use serde::{Deserialize, Serialize};

use crate::adapters::claude::claude_effort_argv;
use crate::adapters::codex::codex_effort_argv;
use crate::adapters::pi::pi_thinking_argv;
use crate::adapters::shared::model_flag;

/// A resolved model and effort to pass to a tool's CLI. Every field is
/// optional, and none is validated here.
///
/// Experimental: part of the launch-argv helpers, which may change in a
/// minor release.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelChoice {
    /// The model, as the tool names it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The effort level, passed through as given.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// The launch mode the model's provider needs, as flags (codex reaches a
    /// local Ollama model only as `--oss --local-provider ollama`). Passed
    /// before the model flag.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub via: Vec<String>,
}

/// A tool whose argv cannot take a choice.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct ModelArgsRefused(pub String);

/// Each tool's effort flag, for the tools whose command line a caller builds
/// itself with a model and an effort.
fn effort_argv(tool: &str) -> Option<fn(&str) -> Vec<String>> {
    match tool {
        "claude" => Some(claude_effort_argv),
        "codex" => Some(codex_effort_argv),
        "pi" => Some(pi_thinking_argv),
        _ => None,
    }
}

/// Why `tool`'s argv cannot take `choice`, or `None` when it can (a tool
/// with nothing asked of it always can). Only claude, codex and pi have model
/// and effort flags here. Any other tool refuses, so the choice is never
/// dropped silently.
///
/// Experimental: part of the launch-argv helpers, which may change in a
/// minor release.
pub fn model_args_refusal(tool: &str, choice: &ModelChoice) -> Option<String> {
    if choice.model.is_none() && choice.effort.is_none() && choice.via.is_empty() {
        return None;
    }
    if effort_argv(tool).is_some() {
        return None;
    }
    let mut asked = Vec::new();
    if !choice.via.is_empty() {
        asked.push(format!("launch mode '{}'", choice.via.join(" ")));
    }
    if let Some(model) = &choice.model {
        asked.push(format!("model '{model}'"));
    }
    if let Some(effort) = &choice.effort {
        asked.push(format!("effort '{effort}'"));
    }
    Some(format!(
        "tool '{tool}' has no model or effort flags wired; cannot pass {}",
        asked.join(" and ")
    ))
}

/// The CLI flags that select `choice` for `tool`, using the headless
/// adapters' own flag rules: claude `--model <m> --effort <e>`, codex
/// `--model <m> -c model_reasoning_effort="<e>"`, pi `--model <m> --thinking
/// <e>`. A launch mode (`choice.via`) goes first. Empty when nothing is set.
///
/// # Errors
/// [`ModelArgsRefused`] for a tool with no flags here, naming the tool and
/// what was asked ([`model_args_refusal`] gives the same text).
///
/// Experimental: part of the launch-argv helpers, which may change in a
/// minor release.
pub fn model_args(tool: &str, choice: &ModelChoice) -> Result<Vec<String>, ModelArgsRefused> {
    if let Some(refusal) = model_args_refusal(tool, choice) {
        return Err(ModelArgsRefused(refusal));
    }
    let mut argv = choice.via.clone();
    if let Some(model) = &choice.model {
        argv.extend(model_flag(model));
    }
    if let Some(effort) = &choice.effort
        && let Some(flag) = effort_argv(tool)
    {
        argv.extend(flag(effort));
    }
    Ok(argv)
}
