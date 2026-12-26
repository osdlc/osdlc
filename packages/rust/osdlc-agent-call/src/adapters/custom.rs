//! Adapters for agents this crate has no built-in adapter for.

use std::fmt;
use std::sync::Arc;

use crate::adapters::shared::{
    CommandOptions, PromptEmulation, build_effective_prompt, command_prefix, note_dropped_tool_set,
};
use crate::adapters::{
    AgentAdapter, BoxError, ParseError, ParsedOutput, PlanError, RawProcessOutput,
};
use crate::js;
use crate::locked::refuse_locked;
use crate::plan::{PlannedCall, Support, note};
use crate::spec::{AgentCallSpec, OutputFormat};

/// How a custom adapter's prompt travels.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PromptVia {
    /// In the args the adapter builds (the `{prompt}` slot of a template).
    #[default]
    Argv,
    /// On the child's stdin.
    Stdin,
}

/// Builds a custom adapter's args from the spec and the effective prompt.
pub type ArgsFn = dyn Fn(&AgentCallSpec, &str) -> Result<Vec<String>, BoxError> + Send + Sync;

/// Parses a custom adapter's output from stdout and stderr.
pub type ParseFn = dyn Fn(&str, &str) -> Result<ParsedOutput, BoxError> + Send + Sync;

/// Options for [`custom_adapter`].
pub struct CustomAdapterOptions {
    /// Adapter name, reported as [`PlannedCall::agent`].
    pub name: String,
    /// Binary to spawn. Default: `name`. A `command` with at least one
    /// element replaces it, as on the built-in adapters.
    pub binary: Option<String>,
    /// The command prefix, as on [`CommandOptions::command`].
    pub command: Option<Vec<String>>,
    /// Builds the args for a spec. They follow the binary, or the whole
    /// `command`. The second argument is the effective prompt: `spec.prompt`
    /// with the context, system prompts and schema folded in. Place it in the
    /// returned args, or set `prompt_via` to [`PromptVia::Stdin`]. An error
    /// passes out of planning as [`PlanError::Args`].
    pub args: Arc<ArgsFn>,
    /// How the prompt travels. Default: [`PromptVia::Argv`] (`args` must
    /// place it).
    pub prompt_via: PromptVia,
    /// A parser. The default returns trimmed stdout as text. An error makes
    /// [`call_agent`](crate::call_agent) return `ok: false` with reason
    /// `agent-error`.
    pub parse: Option<Arc<ParseFn>>,
}

impl CustomAdapterOptions {
    /// Options with a name and an args builder; the rest default.
    pub fn new<F>(name: impl Into<String>, args: F) -> Self
    where
        F: Fn(&AgentCallSpec, &str) -> Result<Vec<String>, BoxError> + Send + Sync + 'static,
    {
        Self {
            name: name.into(),
            binary: None,
            command: None,
            args: Arc::new(args),
            prompt_via: PromptVia::Argv,
            parse: None,
        }
    }
}

impl fmt::Debug for CustomAdapterOptions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CustomAdapterOptions")
            .field("name", &self.name)
            .field("binary", &self.binary)
            .field("command", &self.command)
            .field("prompt_via", &self.prompt_via)
            .field("parse", &self.parse.is_some())
            .finish_non_exhaustive()
    }
}

/// An adapter built by [`custom_adapter`].
#[derive(Clone)]
pub struct CustomAdapter {
    name: String,
    command: Vec<String>,
    args: Arc<ArgsFn>,
    prompt_via: PromptVia,
    parse: Option<Arc<ParseFn>>,
}

impl fmt::Debug for CustomAdapter {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CustomAdapter")
            .field("name", &self.name)
            .field("command", &self.command)
            .field("prompt_via", &self.prompt_via)
            .finish_non_exhaustive()
    }
}

/// An adapter for agents this crate has no built-in adapter for: aider,
/// goose, anything with a one-shot CLI. Context, system prompts and schema
/// are folded into the prompt, and `permissions.mode` and `permissions.tools`
/// are noted as dropped. `permissions.locked` is refused. The `args` builder handles any other spec field, and
/// a field it leaves out is not noted. [`PlannedCall::argv`] starts with `command` (or
/// `[binary]`), and the adapter's [`command`](AgentAdapter::command) is set
/// to it, so [`detect_agents`](crate::detect_agents) runs the whole prefix.
pub fn custom_adapter(options: CustomAdapterOptions) -> CustomAdapter {
    let command = command_prefix(
        &CommandOptions {
            binary: options.binary,
            command: options.command,
        },
        &options.name,
    );
    CustomAdapter {
        name: options.name,
        command,
        args: options.args,
        prompt_via: options.prompt_via,
        parse: options.parse,
    }
}

impl CustomAdapter {
    /// The plan up to the args builder: argv prefix, notes and prompt.
    pub(crate) fn plan_with(
        &self,
        spec: &AgentCallSpec,
        args: impl FnOnce(&str) -> Result<Vec<String>, PlanError>,
    ) -> Result<PlannedCall, PlanError> {
        refuse_locked(&self.name, spec)?;
        let format = spec.format().unwrap_or(OutputFormat::Text);
        let mut planned = PlannedCall::new(&self.name, spec, format);
        let notes = &mut planned.notes;
        let effective = build_effective_prompt(spec, PromptEmulation::default(), notes);
        if spec.mode().is_some() {
            note(
                notes,
                "permissions.mode",
                Support::Dropped,
                format!(
                    "custom adapter \"{}\" defines no permission mapping",
                    self.name
                ),
            );
        }
        note_dropped_tool_set(
            notes,
            spec.tool_set(),
            &format!(
                "custom adapter \"{}\" cannot limit the built-in tools",
                self.name
            ),
        );
        let mut argv = self.command.clone();
        argv.extend(args(&effective)?);
        argv.extend(spec.extra_args().iter().cloned());
        planned.argv = argv;
        if self.prompt_via == PromptVia::Stdin {
            planned.stdin = Some(effective);
        }
        Ok(planned)
    }
}

impl AgentAdapter for CustomAdapter {
    fn name(&self) -> &str {
        &self.name
    }

    fn binary(&self) -> &str {
        &self.command[0]
    }

    fn command(&self) -> Option<&[String]> {
        Some(&self.command)
    }

    fn plan(&self, spec: &AgentCallSpec) -> Result<PlannedCall, PlanError> {
        self.plan_with(spec, |prompt| {
            (self.args)(spec, prompt).map_err(PlanError::Args)
        })
    }

    fn parse_result(
        &self,
        _planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<ParsedOutput, ParseError> {
        match &self.parse {
            Some(parse) => {
                parse(&raw.stdout, &raw.stderr).map_err(|e| ParseError::new(e.to_string()))
            }
            None => Ok(ParsedOutput::text(js::trim(&raw.stdout))),
        }
    }
}
