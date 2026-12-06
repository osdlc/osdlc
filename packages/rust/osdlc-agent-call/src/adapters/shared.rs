//! What the built-in adapters share: the command prefix, permission tables
//! and prompt emulation.

use serde::{Deserialize, Serialize};

use crate::adapters::ParsedOutput;
use crate::js;
use crate::plan::{CapabilityNote, PlannedCall, Support, note};
use crate::spec::{AgentCallSpec, PermissionMode};

/// The command a built-in adapter runs, as each adapter factory and
/// [`adapter_for`](crate::adapter_for) take it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandOptions {
    /// Binary to spawn. Default: the CLI's own name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub binary: Option<String>,
    /// The command to run, as argv: the binary and any arguments that must
    /// come before the adapter's own, such as a launcher (`["npx", "-y",
    /// "<package>"]`) or a global flag (`["<cli>", "--profile", "work"]`). It
    /// replaces `binary` when it has at least one element; an empty one is
    /// ignored. [`PlannedCall::argv`] starts with it, and
    /// [`detect_agents`](crate::detect_agents) runs it with `--version`
    /// appended.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<Vec<String>>,
}

impl CommandOptions {
    /// Options that spawn `binary`.
    pub fn binary(binary: impl Into<String>) -> Self {
        Self {
            binary: Some(binary.into()),
            command: None,
        }
    }

    /// Options that run `command`.
    pub fn command<I, S>(command: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        Self {
            binary: None,
            command: Some(command.into_iter().map(Into::into).collect()),
        }
    }
}

/// The command prefix a built-in adapter runs: `command` when it has at
/// least one element, else `[binary]`, else `[fallback]`.
pub(crate) fn command_prefix(options: &CommandOptions, fallback: &str) -> Vec<String> {
    match &options.command {
        Some(command) if !command.is_empty() => command.clone(),
        _ => vec![options.binary.clone().unwrap_or_else(|| fallback.into())],
    }
}

/// `--model <model>`, the model flag of every built-in adapter but deepseek.
pub(crate) fn model_flag(model: &str) -> Vec<String> {
    vec!["--model".into(), model.into()]
}

/// One row of a permission-mode table.
pub(crate) struct ModeEntry {
    pub(crate) argv: &'static [&'static str],
    pub(crate) support: Support,
    pub(crate) detail: &'static str,
}

/// Maps `permissions.mode` to argv tokens, for adapters that express modes
/// as CLI flags. `table` gives the entry of each mode but `default`.
pub(crate) fn apply_permission_mode(
    argv: &mut Vec<String>,
    notes: &mut Vec<CapabilityNote>,
    mode: Option<PermissionMode>,
    table: impl Fn(PermissionMode) -> Option<ModeEntry>,
) {
    let Some(mode) = mode.filter(|m| *m != PermissionMode::Default) else {
        return;
    };
    let Some(entry) = table(mode) else {
        return;
    };
    argv.extend(entry.argv.iter().map(|s| (*s).to_string()));
    note(notes, "permissions.mode", entry.support, entry.detail);
}

/// Notes `permissions.tools` as dropped, for adapters whose CLI has no exact
/// built-in tool set.
pub(crate) fn note_dropped_tool_set(
    notes: &mut Vec<CapabilityNote>,
    tools: Option<&[String]>,
    detail: &str,
) {
    if tools.is_some() {
        note(notes, "permissions.tools", Support::Dropped, detail);
    }
}

/// Which spec fields the target CLI has flags for. The rest are emulated in
/// the prompt.
#[derive(Default, Clone, Copy)]
pub(crate) struct PromptEmulation {
    /// The CLI attaches context files itself. Skip the file preamble.
    pub(crate) files_native: bool,
    /// Prefix file entries with `@`, for agents that read `@path`.
    pub(crate) files_at_syntax: bool,
    /// The CLI enforces an output schema itself.
    pub(crate) schema_native: bool,
    /// The CLI has a system-prompt flag.
    pub(crate) system_native: bool,
    /// The CLI has an append-system-prompt flag.
    pub(crate) append_system_native: bool,
}

/// Builds the prompt that is sent, folding in every spec field the target
/// CLI has no flag for. Each folded field is recorded as an `emulated` note.
pub(crate) fn build_effective_prompt(
    spec: &AgentCallSpec,
    emulation: PromptEmulation,
    notes: &mut Vec<CapabilityNote>,
) -> String {
    let mut sections: Vec<String> = Vec::new();

    if let Some(system) = &spec.system_prompt
        && !emulation.system_native
    {
        sections.push(format!("<system>\n{system}\n</system>"));
        note(
            notes,
            "systemPrompt",
            Support::Emulated,
            "no system-prompt flag; prepended to the prompt in a <system> block",
        );
    }
    if let Some(append) = &spec.append_system_prompt
        && !emulation.append_system_native
    {
        sections.push(format!("<instructions>\n{append}\n</instructions>"));
        note(
            notes,
            "appendSystemPrompt",
            Support::Emulated,
            "no append-system-prompt flag; prepended to the prompt in an <instructions> block",
        );
    }

    if let Some(text) = spec.context.as_ref().and_then(|c| c.text.as_ref()) {
        sections.push(format!("<context>\n{text}\n</context>"));
    }

    let files = spec.files();
    if !files.is_empty() && !emulation.files_native {
        let listed = files
            .iter()
            .map(|f| {
                if emulation.files_at_syntax {
                    format!("@{f}")
                } else {
                    format!("- {f}")
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        sections.push(format!(
            "Relevant files (read them before answering):\n{listed}"
        ));
        note(
            notes,
            "context.files",
            Support::Emulated,
            if emulation.files_at_syntax {
                "no attach flag; referenced with @path syntax in the prompt"
            } else {
                "no attach flag; listed in a prompt preamble for the agent to read"
            },
        );
    }

    sections.push(spec.prompt.clone());

    if let Some(schema) = spec.schema()
        && !emulation.schema_native
    {
        sections.push(format!(
            "Respond with ONLY a JSON value (no prose, no markdown fences) that validates against this JSON Schema:\n{}",
            js::stringify_ser(schema)
        ));
        note(
            notes,
            "output.schema",
            Support::Emulated,
            "no schema flag; appended a respond-only-with-JSON instruction to the prompt",
        );
    }

    sections.join("\n\n")
}

/// Parses the final text as the schema answer when the call asked for one.
pub(crate) fn with_structured(planned: &PlannedCall, mut parsed: ParsedOutput) -> ParsedOutput {
    if planned.spec.schema().is_some() && !parsed.text.is_empty() {
        parsed.structured = js::try_parse_json(&parsed.text);
    }
    parsed
}

/// The `name`, `binary` and `command` methods of a built-in adapter whose
/// struct has `command: Vec<String>`.
macro_rules! command_methods {
    ($name:expr) => {
        fn name(&self) -> &str {
            $name
        }
        fn binary(&self) -> &str {
            &self.command[0]
        }
        fn command(&self) -> Option<&[String]> {
            Some(&self.command)
        }
    };
}
pub(crate) use command_methods;
