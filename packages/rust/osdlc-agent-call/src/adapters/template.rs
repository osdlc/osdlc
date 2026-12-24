//! A headless call through an argument template, for any one-shot CLI.

use serde::{Deserialize, Serialize};

use crate::adapters::custom::{CustomAdapter, CustomAdapterOptions, PromptVia, custom_adapter};
use crate::adapters::{AgentAdapter, ParseError, ParsedOutput, PlanError, RawProcessOutput};
use crate::model_args::ModelChoice;
use crate::plan::PlannedCall;
use crate::spec::AgentCallSpec;

/// Options for [`template_adapter`].
///
/// Experimental: part of the launch-argv helpers, which may change in a
/// minor release.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateAdapterOptions {
    /// Adapter name, reported as [`PlannedCall::agent`].
    pub name: String,
    /// Binary to spawn.
    pub binary: String,
    /// Arguments after the binary. `{prompt}`, `{model}` and `{effort}` are
    /// slots. An argument equal to a slot is replaced whole by its value. Any
    /// other argument passes as written, so a value is never put inside a
    /// larger argument.
    pub args: Vec<String>,
    /// Whether the prompt fills the `{prompt}` slot or goes on stdin.
    pub prompt_via: PromptVia,
}

/// Why a template's `prompt_via` and `args` do not fit together.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[non_exhaustive]
pub enum TemplateError {
    /// `prompt_via` is argv and `args` has no `{prompt}` slot.
    #[error("{name}: promptVia 'argv' needs a {{prompt}} slot in args")]
    NeedsPromptSlot {
        /// The template's name.
        name: String,
    },
    /// `prompt_via` is stdin and `args` has a `{prompt}` slot.
    #[error("{name}: promptVia 'stdin' cannot have a {{prompt}} slot in args")]
    PromptSlotOnStdin {
        /// The template's name.
        name: String,
    },
}

/// Why a template with `args` cannot take `choice`, or `None` when it can: a
/// model or effort needs its slot, and a slot needs a value.
///
/// Experimental: part of the launch-argv helpers, which may change in a
/// minor release.
pub fn template_refusal(args: &[String], choice: &ModelChoice) -> Option<String> {
    for (field, slot, value) in [
        ("model", "{model}", choice.model.as_deref()),
        ("effort", "{effort}", choice.effort.as_deref()),
    ] {
        let has = args.iter().any(|a| a == slot);
        if let Some(value) = value
            && !has
        {
            return Some(format!(
                "its headless template has no {slot} slot; cannot pass {field} '{value}'"
            ));
        }
        if value.is_none() && has {
            return Some(format!(
                "its headless template's {slot} slot needs a {field}, and none was resolved"
            ));
        }
    }
    None
}

/// An adapter built by [`template_adapter`].
#[derive(Debug, Clone)]
pub struct TemplateAdapter {
    name: String,
    args: Vec<String>,
    inner: CustomAdapter,
}

/// A headless call through an argument template for any one-shot CLI: the
/// slots are filled and the prompt goes in `{prompt}` or on stdin. Context,
/// system prompts and schema are folded into the prompt. `permissions.mode` and
/// `permissions.tools` are noted as dropped. Any other field the template cannot express is left
/// out with no note, as [`custom_adapter`] does. Planning fails with
/// [`PlanError::TemplateRefused`] when the spec's model or effort does not
/// fit the slots ([`template_refusal`]).
///
/// # Errors
/// [`TemplateError`] when `prompt_via` is argv and `args` has no `{prompt}`
/// slot, or when it is stdin and `args` has one.
///
/// Experimental: part of the launch-argv helpers, which may change in a
/// minor release.
pub fn template_adapter(options: TemplateAdapterOptions) -> Result<TemplateAdapter, TemplateError> {
    let has_prompt_slot = options.args.iter().any(|a| a == "{prompt}");
    match options.prompt_via {
        PromptVia::Argv if !has_prompt_slot => {
            return Err(TemplateError::NeedsPromptSlot { name: options.name });
        }
        PromptVia::Stdin if has_prompt_slot => {
            return Err(TemplateError::PromptSlotOnStdin { name: options.name });
        }
        _ => {}
    }
    let mut custom = CustomAdapterOptions::new(options.name.clone(), |_, _| Ok(Vec::new()));
    custom.binary = Some(options.binary);
    custom.prompt_via = options.prompt_via;
    let inner = custom_adapter(custom);
    Ok(TemplateAdapter {
        name: options.name,
        args: options.args,
        inner,
    })
}

impl AgentAdapter for TemplateAdapter {
    fn name(&self) -> &str {
        &self.name
    }

    fn binary(&self) -> &str {
        self.inner.binary()
    }

    fn command(&self) -> Option<&[String]> {
        self.inner.command()
    }

    fn plan(&self, spec: &AgentCallSpec) -> Result<PlannedCall, PlanError> {
        self.inner.plan_with(spec, |prompt| {
            let choice = ModelChoice {
                model: spec.model.clone(),
                effort: spec.effort.map(|e| e.as_str().to_string()),
                via: Vec::new(),
            };
            if let Some(refusal) = template_refusal(&self.args, &choice) {
                return Err(PlanError::TemplateRefused {
                    name: self.name.clone(),
                    refusal,
                });
            }
            Ok(self
                .args
                .iter()
                .map(|arg| match arg.as_str() {
                    "{prompt}" => prompt.to_string(),
                    "{model}" => choice.model.clone().unwrap_or_default(),
                    "{effort}" => choice.effort.clone().unwrap_or_default(),
                    _ => arg.clone(),
                })
                .collect())
        })
    }

    fn parse_result(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<ParsedOutput, ParseError> {
        self.inner.parse_result(planned, raw)
    }
}
