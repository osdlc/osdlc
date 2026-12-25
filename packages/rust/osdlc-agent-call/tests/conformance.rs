//! Runs the agent-call conformance suite, `packages/conformance/agent-call/`:
//! one JSON file per section (`packages/conformance/agent-call/plan.json` and
//! so on), each holding cases of `{ name, input, expect }` or
//! `{ name, input, error }`. The TypeScript `@osdlc/agent-call` package is the
//! family's reference: its generator writes every `expect` and `error`
//! (`pnpm --filter @osdlc/agent-call conformance:write`). Do not edit one
//! here. A case added on either side goes in the suite.
//!
//! The suite's sections must be exactly the ones this test runs, and a case
//! key this test does not know fails it. Numbers compare by value, so `2` and
//! `2.0` are equal. Reset times are read at the suite's pinned `now`, in UTC.

#![cfg(feature = "cli")]

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::time::SystemTime;

use indexmap::IndexMap;
use osdlc_agent_call::__conformance::{
    StreamCollector, assemble_result, detect_rule, version_line,
};
use osdlc_agent_call::cli::{
    CliIo, InputValue, Inputs, RunFile, Unsupported, contained_path, explain_text, parse_inputs,
    parse_spec_text, resolve_call, strict_violations, substitute,
};
use osdlc_agent_call::{
    AgentAdapter, AgentCallSpec, AgentName, AgentResult, BASELINE_ENV, BUILTIN_AGENTS,
    CLAUDE_HOOK_EVENTS, CONVERSATION_SCHEMA, CallAgentError, CallError, CallErrorReason,
    CallOptions, CancelToken, CapabilityNote, ClassifyOptions, ClaudeLaunchFlags,
    ClaudeSessionFlags, CommandOptions, Conversation, CursorAdapterOptions, CustomAdapterOptions,
    EFFORT_LEVELS, FailureOutput, InteractiveError, InteractiveSpec, KeyRing, ModelChoice,
    OpencodeAdapterOptions, OutputFormat, ParseOptions, PlanError, PlannedCall, PluginSpec,
    PromptVia, RawProcessOutput, RuleKind, TMP_TOKEN, TemplateAdapterOptions, TemplateError,
    adapter_for, assistant_text, call_agent, call_with_keys, child_env, classify_failure,
    claude_hook_settings, claude_plugin_argv, claude_resume_argv, claude_resume_flag,
    claude_session_argv, cursor_adapter, custom_adapter, env_policy_lines, has_interactive_argv,
    interactive_argv, map_cursor_tool, missing_path_reason, model_args, model_args_refusal,
    opencode_adapter, parse_key_list, parse_output, session_id_from_argv, template_adapter,
    template_refusal, tool_calls,
};
use regex::Regex;
use serde::Deserialize;
use serde_json::{Map, Value, json};

/// The suite's directory. A path, not an `include_str!`: the suite is one
/// file per section and the test finds the files itself, so a section it
/// does not run fails it.
fn suite_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../conformance/agent-call")
}

const PINNED_NOW: &str = "2026-10-07T12:00:00.000Z";

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SuiteFile {
    family: String,
    reference: String,
    #[allow(
        dead_code,
        reason = "the suite format carries it; this test reads none"
    )]
    reference_version: String,
    sections: BTreeMap<String, Section>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Section {
    #[allow(dead_code, reason = "prose for the reader")]
    description: String,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Case {
    name: String,
    input: Value,
    #[serde(default, deserialize_with = "present")]
    expect: Option<Value>,
    error: Option<ErrorCase>,
    platforms: Option<Vec<String>>,
    skip: Option<BTreeMap<String, String>>,
}

/// An `expect` that is there, `null` included.
fn present<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(d).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ErrorCase {
    kind: String,
    message: Option<String>,
}

/// What a case gives: a value, or an error kind and message.
type Outcome = Result<Value, (String, String)>;

fn err(kind: &str, message: impl ToString) -> Outcome {
    Err((kind.to_string(), message.to_string()))
}

fn to_json<T: serde::Serialize>(value: &T) -> Value {
    serde_json::to_value(value).expect("serializable")
}

fn from<T: serde::de::DeserializeOwned>(value: &Value) -> T {
    serde_json::from_value(value.clone()).unwrap_or_else(|e| panic!("cannot read {value}: {e}"))
}

/// A plan, or the refusal of a locked spec. No other case fails to plan here.
fn planned(plan: Result<PlannedCall, PlanError>) -> Outcome {
    match plan {
        Ok(planned) => Ok(to_json(&planned)),
        Err(e @ PlanError::LockedRefused { .. }) => err("locked_refused", e),
        Err(e) => panic!("unexpected {e}"),
    }
}

fn field<'a>(input: &'a Value, key: &str) -> &'a Value {
    input.get(key).unwrap_or(&Value::Null)
}

fn text(input: &Value, key: &str) -> String {
    field(input, key).as_str().unwrap_or_default().to_string()
}

fn opt_text(input: &Value, key: &str) -> Option<String> {
    field(input, key).as_str().map(str::to_string)
}

fn spec(input: &Value) -> AgentCallSpec {
    from(field(input, "spec"))
}

/// A built-in adapter with its factory's own options.
fn adapter(input: &Value) -> Box<dyn AgentAdapter> {
    let options = input.get("options").cloned().unwrap_or_else(|| json!({}));
    match text(input, "agent").as_str() {
        "cursor" => Box::new(cursor_adapter(from::<CursorAdapterOptions>(&options))),
        "opencode" => Box::new(opencode_adapter(from::<OpencodeAdapterOptions>(&options))),
        name => adapter_for(
            AgentName::from_str(name).expect("a built-in agent"),
            from::<CommandOptions>(&options),
        ),
    }
}

fn now_of(input: &Value) -> ClassifyOptions {
    let now = opt_text(input, "now").unwrap_or_else(|| PINNED_NOW.into());
    let ms = jiff::Timestamp::from_str(&now)
        .expect("an instant")
        .as_millisecond();
    let at = if ms >= 0 {
        SystemTime::UNIX_EPOCH + std::time::Duration::from_millis(ms.unsigned_abs())
    } else {
        SystemTime::UNIX_EPOCH - std::time::Duration::from_millis(ms.unsigned_abs())
    };
    ClassifyOptions::at(at).in_zone("UTC")
}

/// A scratch directory holding `files` and `symlinks`.
fn scratch(input: &Value) -> tempfile::TempDir {
    let dir = tempfile::Builder::new()
        .prefix("agent-call-conformance-")
        .tempdir()
        .expect("a temp dir");
    if let Some(files) = input.get("files").and_then(Value::as_object) {
        for (path, body) in files {
            let path = dir.path().join(path);
            fs::create_dir_all(path.parent().expect("a parent")).expect("mkdir");
            fs::write(path, body.as_str().unwrap_or_default()).expect("write");
        }
    }
    #[cfg(unix)]
    if let Some(links) = input.get("symlinks").and_then(Value::as_object) {
        for (path, target) in links {
            let target = target
                .as_str()
                .unwrap_or_default()
                .replace("<dir>", &dir.path().to_string_lossy());
            let path = dir.path().join(path);
            fs::create_dir_all(path.parent().expect("a parent")).expect("mkdir");
            std::os::unix::fs::symlink(target, path).expect("symlink");
        }
    }
    dir
}

/// Writes the scratch path as `<dir>` and an operating-system error text,
/// such as `No such file or directory (os error 2)`, as `<os error>`.
fn in_scratch(input: &Value, f: impl FnOnce(&Path) -> Outcome) -> Outcome {
    let dir = scratch(input);
    let os_error = Regex::new(r"[A-Z][A-Za-z ,'-]*\(os error \d+\)").expect("valid");
    let root = dir.path().to_string_lossy().into_owned();
    let clean = |s: &str| {
        os_error
            .replace_all(s, "<os error>")
            .replace(&root, "<dir>")
    };
    match f(dir.path()) {
        Ok(value) => {
            let text = clean(&serde_json::to_string(&value).expect("json"));
            Ok(serde_json::from_str(&text).expect("json"))
        }
        Err((kind, message)) => Err((kind, clean(&message))),
    }
}

fn custom_args(shape: &str) -> CustomAdapterOptions {
    let shape = shape.to_string();
    CustomAdapterOptions::new("", move |spec: &AgentCallSpec, prompt: &str| {
        Ok(match shape.as_str() {
            "positional" => vec![prompt.to_string()],
            "flag" => vec!["-p".into(), prompt.into()],
            "model" => match &spec.model {
                Some(model) => vec!["--model".into(), model.clone(), prompt.into()],
                None => vec![prompt.into()],
            },
            _ => vec![],
        })
    })
}

fn inputs_from(map: &Value) -> Inputs {
    map.as_object()
        .into_iter()
        .flatten()
        .map(|(k, v)| {
            (
                k.clone(),
                InputValue {
                    value: v.as_str().unwrap_or_default().to_string(),
                    path: None,
                },
            )
        })
        .collect()
}

fn usage(e: osdlc_agent_call::cli::UsageError) -> (String, String) {
    ("usage_error".into(), e.message)
}

#[allow(clippy::too_many_lines, reason = "one arm per section")]
fn run(section: &str, input: &Value) -> Outcome {
    match section {
        "plan" => planned(adapter(input).plan(&spec(input))),

        "parse_result" => {
            let a = adapter(input);
            let planned = a.plan(&spec(input)).expect("plans");
            let raw: RawProcessOutput = from(field(input, "raw"));
            match a.parse_result(&planned, &raw) {
                Ok(parsed) => Ok(to_json(&parsed)),
                Err(e) => err("parse_error", e.message),
            }
        }

        "to_conversation" => {
            let a = adapter(input);
            let planned = a.plan(&spec(input)).expect("plans");
            let raw: RawProcessOutput = from(field(input, "raw"));
            match a.to_conversation(&planned, &raw) {
                Ok(conversation) => Ok(to_json(&conversation)),
                Err(e) => err("parse_error", e.message),
            }
        }

        "parse_output" => {
            let mut options = ParseOptions {
                stderr: text(input, "stderr"),
                ..ParseOptions::default()
            };
            if let Some(code) = input.get("exitCode") {
                options.exit_code = code.as_i64().map(|c| i32::try_from(c).expect("an i32"));
            }
            if let Some(schema) = input.get("schema") {
                options.schema = Some(from(schema));
            }
            let format: OutputFormat = from(field(input, "format"));
            let agent = text(input, "agent");
            Ok(to_json(&parse_output(
                agent.as_str(),
                &text(input, "stdout"),
                format,
                &options,
            )))
        }

        "classify_failure" => {
            let output = field(input, "output");
            let stdout = text(output, "stdout");
            let stderr = text(output, "stderr");
            let failure = FailureOutput {
                stdout: &stdout,
                stderr: &stderr,
                exit_code: output
                    .get("exitCode")
                    .and_then(Value::as_i64)
                    .map(|c| i32::try_from(c).expect("an i32")),
            };
            let agent = text(input, "agent");
            Ok(to_json(&classify_failure(
                agent.as_str(),
                &failure,
                &now_of(input),
            )))
        }

        "assemble_result" => {
            let a = adapter(input);
            let planned = a.plan(&spec(input)).expect("plans");
            let raw: RawProcessOutput = from(field(input, "raw"));
            let capture = field(input, "captureConversation").as_bool() == Some(true);
            Ok(to_json(&assemble_result(
                a.as_ref(),
                planned,
                raw,
                &now_of(input),
                capture,
            )))
        }

        "call_agent_refusal" => {
            let cancel = CancelToken::new();
            cancel.cancel();
            let options = CallOptions {
                cancel: Some(cancel),
                ..CallOptions::default()
            };
            match call_agent(adapter(input).as_ref(), &spec(input), options) {
                Ok(result) => Ok(to_json(&result)),
                Err(e @ CallAgentError::InvalidMaxOutputBytes) => {
                    err("invalid_max_output_bytes", e)
                }
                Err(e) => panic!("unexpected {e}"),
            }
        }

        "model_args" => {
            let tool = text(input, "tool");
            let choice: ModelChoice = from(field(input, "choice"));
            let refusal = model_args_refusal(&tool, &choice);
            let argv = model_args(&tool, &choice);
            assert_eq!(
                refusal,
                argv.as_ref().err().map(|e| e.0.clone()),
                "model_args refuses exactly when model_args_refusal does"
            );
            Ok(json!({ "refusal": refusal, "argv": argv.ok() }))
        }

        "template" => {
            let options: TemplateAdapterOptions = from(field(input, "options"));
            match template_adapter(options) {
                Err(e @ TemplateError::NeedsPromptSlot { .. }) => err("needs_prompt_slot", e),
                Err(e @ TemplateError::PromptSlotOnStdin { .. }) => err("prompt_slot_on_stdin", e),
                Err(e) => panic!("unexpected {e}"),
                Ok(a) => match a.plan(&spec(input)) {
                    Ok(planned) => Ok(to_json(&planned)),
                    Err(e @ PlanError::TemplateRefused { .. }) => err("template_refused", e),
                    Err(e @ PlanError::LockedRefused { .. }) => err("locked_refused", e),
                    Err(e) => panic!("unexpected {e}"),
                },
            }
        }

        "template_refusal" => {
            let args: Vec<String> = from(field(input, "args"));
            let choice: ModelChoice = from(field(input, "choice"));
            Ok(to_json(&template_refusal(&args, &choice)))
        }

        "custom_plan" => {
            let options = field(input, "options");
            let mut built = custom_args(&text(input, "args"));
            built.name = text(options, "name");
            built.binary = opt_text(options, "binary");
            built.command = options.get("command").map(from);
            if let Some(via) = options.get("promptVia") {
                built.prompt_via = from::<PromptVia>(via);
            }
            planned(custom_adapter(built).plan(&spec(input)))
        }

        "interactive_argv" => {
            let tool = text(input, "tool");
            let spec: InteractiveSpec = from(field(input, "spec"));
            match interactive_argv(&tool, &spec) {
                Ok(argv) => Ok(json!({ "has": has_interactive_argv(&tool), "argv": argv })),
                Err(e @ InteractiveError::NoInteractiveLaunch(_)) => {
                    err("no_interactive_launch", e)
                }
                Err(e @ InteractiveError::ModelArgs(_)) => err("model_args_refused", e),
                Err(e) => panic!("unexpected {e}"),
            }
        }

        "session_id_from_argv" => {
            let argv: Vec<String> = from(field(input, "argv"));
            Ok(to_json(&session_id_from_argv(&text(input, "tool"), &argv)))
        }

        "parse_key_list" => Ok(to_json(&parse_key_list(field(input, "value").as_str()))),

        "key_ring" => {
            let mut ring = KeyRing::new(text(input, "variable"), from(field(input, "keys")));
            let mut spec = AgentCallSpec::new("x");
            if let Some(env) = input.get("specEnv") {
                spec.env = Some(from(env));
            }
            let calls: Vec<Vec<Value>> = from(field(input, "calls"));
            let mut out = Vec::new();
            for runs in calls {
                let mut queue = runs.into_iter();
                let mut envs = Vec::new();
                let call = call_with_keys(&mut ring, &spec, |s| {
                    envs.push(to_json(&s.env.clone().unwrap_or_default()));
                    let run = queue.next().expect("a run the case did not list");
                    Ok::<_, std::convert::Infallible>(fake_result(s, &run))
                })
                .expect("infallible");
                out.push(json!({
                    "envs": envs,
                    "position": call.position,
                    "passedOver": call.passed_over,
                    "exhausted": call.exhausted,
                    "ok": call.result.as_ref().map(|r| r.ok),
                    "lastCause": call.result.as_ref().and_then(|r| r.error.as_ref()).and_then(|e| e.cause.as_ref()),
                }));
            }
            Ok(Value::Array(out))
        }

        "claude_helpers" => Ok(match text(input, "op").as_str() {
            "sessionArgv" => to_json(&claude_session_argv(&from::<ClaudeLaunchFlags>(field(
                input, "flags",
            )))),
            "resumeArgv" => to_json(&claude_resume_argv(
                &text(input, "id"),
                &from::<ClaudeSessionFlags>(field(input, "flags")),
            )),
            "hookSettings" => claude_hook_settings(&text(input, "command")),
            "pluginArgv" => to_json(&claude_plugin_argv(&from::<PluginSpec>(field(
                input, "plugins",
            )))),
            "resumeFlag" => to_json(&claude_resume_flag(&text(input, "id"))),
            op => panic!("unknown op {op}"),
        }),

        "constants" => Ok(match text(input, "name").as_str() {
            "BUILTIN_AGENTS" => to_json(&BUILTIN_AGENTS),
            "EFFORT_LEVELS" => to_json(&EFFORT_LEVELS),
            "BASELINE_ENV" => to_json(&BASELINE_ENV),
            "TMP_TOKEN" => to_json(&TMP_TOKEN),
            "CONVERSATION_SCHEMA" => to_json(&CONVERSATION_SCHEMA),
            "CLAUDE_HOOK_EVENTS" => {
                let mut events = Map::new();
                for (name, spec) in CLAUDE_HOOK_EVENTS {
                    let mut entry = Map::new();
                    entry.insert("async".into(), spec.is_async.into());
                    if let Some(matcher) = spec.matcher {
                        entry.insert("matcher".into(), matcher.into());
                    }
                    events.insert(name.into(), Value::Object(entry));
                }
                Value::Object(events)
            }
            name => panic!("unknown constant {name}"),
        }),

        "adapter_command" => {
            let a = adapter(input);
            Ok(json!({ "name": a.name(), "binary": a.binary(), "command": a.command() }))
        }

        "child_env" => {
            let parent: Vec<(String, String)> = field(input, "parent")
                .as_object()
                .into_iter()
                .flatten()
                .map(|(k, v)| (k.clone(), v.as_str().unwrap_or_default().to_string()))
                .collect();
            let planned: IndexMap<String, String> = from(field(input, "plannedEnv"));
            let tmp = opt_text(input, "tmpDir");
            let env = child_env(
                parent,
                &spec(input),
                &planned,
                |v: &str| match &tmp {
                    Some(dir) => v.replace(TMP_TOKEN, dir),
                    None => v.to_string(),
                },
                field(input, "windows").as_bool() == Some(true),
            );
            Ok(Value::Object(
                env.into_iter()
                    .map(|(k, v)| {
                        (
                            k.to_string_lossy().into_owned(),
                            Value::from(v.to_string_lossy().into_owned()),
                        )
                    })
                    .collect(),
            ))
        }

        "missing_path" => {
            let env: Vec<(OsString, OsString)> = field(input, "env")
                .as_object()
                .into_iter()
                .flatten()
                .map(|(k, v)| (k.into(), v.as_str().unwrap_or_default().into()))
                .collect();
            Ok(to_json(&missing_path_reason(
                &text(input, "binary"),
                &spec(input),
                &env,
                field(input, "windows").as_bool() == Some(true),
            )))
        }

        "env_policy_lines" => Ok(to_json(&env_policy_lines(&spec(input)))),

        "conversation_helpers" => {
            let conversation: Conversation = from(field(input, "conversation"));
            Ok(json!({
                "assistantText": assistant_text(&conversation),
                "toolCalls": tool_calls(&conversation),
            }))
        }

        "cursor_tool_map" => {
            let kind = match text(input, "kind").as_str() {
                "allow" => RuleKind::Allow,
                _ => RuleKind::Deny,
            };
            Ok(to_json(&map_cursor_tool(&text(input, "entry"), kind)))
        }

        "project_file_content" => {
            let planned = cursor_adapter(CursorAdapterOptions::default())
                .plan(&spec(input))
                .expect("plans");
            let Some(edit) = planned.project_files.as_ref().and_then(|p| p.first()) else {
                return Ok(Value::Null);
            };
            match edit.edited(opt_text(input, "original").as_deref()) {
                Ok(content) => Ok(content.into()),
                Err(e) => err("not_a_json_object", e),
            }
        }

        "output_cap" => {
            let cap = field(input, "cap").as_u64();
            let mut collector = StreamCollector::new(cap);
            let mut emitted: Vec<String> = Vec::new();
            let mut passed = Vec::new();
            for chunk in field(input, "chunks").as_array().into_iter().flatten() {
                let bytes = hex(chunk.as_str().unwrap_or_default());
                passed.push(collector.push(&bytes, &mut |t: &str| emitted.push(t.into())));
            }
            collector.end(&mut |t: &str| emitted.push(t.into()));
            Ok(json!({
                "text": collector.text,
                "capped": collector.capped,
                "emitted": emitted,
                "passed": passed,
            }))
        }

        "detect_rule" => {
            let a = adapter(input);
            let own = opt_text(input, "own").map(|s| version_line(&s));
            let fallback = opt_text(input, "fallback").map(|s| version_line(&s));
            Ok(to_json(&detect_rule(a.as_ref(), own, || fallback)))
        }

        "cli_spec_file" => match parse_spec_text(&text(input, "text"), &text(input, "ext")) {
            Ok(run) => Ok(to_json(&run)),
            Err(e) => Err(usage(e)),
        },

        "substitute" => substitute(&text(input, "text"), &inputs_from(field(input, "inputs")))
            .map(Value::from)
            .map_err(usage),

        "parse_inputs" => in_scratch(input, |dir| {
            let args: Vec<String> = from(field(input, "args"));
            parse_inputs(&args, dir).map(|i| to_json(&i)).map_err(usage)
        }),

        "resolve_call" => in_scratch(input, |dir| {
            let args: Vec<String> = from(field(input, "inputs"));
            let inputs = parse_inputs(&args, dir).map_err(usage)?;
            let run: RunFile = from(field(input, "run"));
            resolve_call(&run, dir, &inputs)
                .map(|r| to_json(&r))
                .map_err(usage)
        }),

        "contained_path" => in_scratch(input, |dir| {
            contained_path(dir, &text(input, "path"))
                .map(|p| Value::from(p.to_string_lossy().into_owned()))
                .map_err(usage)
        }),

        "explain_text" => {
            let planned = adapter(input).plan(&spec(input)).expect("plans");
            let unsupported: Vec<Unsupported> =
                input.get("unsupported").map(from).unwrap_or_default();
            Ok(explain_text(&planned, &unsupported).into())
        }

        "strict_violations" => {
            let notes: Vec<CapabilityNote> = from(field(input, "notes"));
            Ok(to_json(&strict_violations(&notes)))
        }

        "cli_main" => in_scratch(input, |dir| {
            let args: Vec<String> = from(field(input, "args"));
            let (mut stdout, mut stderr) = (Vec::new(), Vec::new());
            let mut io = CliIo {
                stdout: &mut stdout,
                stderr: &mut stderr,
                cwd: dir.to_path_buf(),
                cancel: CancelToken::new(),
            };
            let code = osdlc_agent_call::cli::main(&args, &mut io).expect("writes");
            Ok(json!({
                "exitCode": code,
                "stdout": String::from_utf8_lossy(&stdout),
                "stderr": String::from_utf8_lossy(&stderr),
            }))
        }),

        other => panic!("no runner for section {other}"),
    }
}

const SECTIONS: &[&str] = &[
    "adapter_command",
    "assemble_result",
    "call_agent_refusal",
    "child_env",
    "classify_failure",
    "claude_helpers",
    "cli_main",
    "cli_spec_file",
    "constants",
    "contained_path",
    "conversation_helpers",
    "cursor_tool_map",
    "custom_plan",
    "detect_rule",
    "env_policy_lines",
    "explain_text",
    "interactive_argv",
    "key_ring",
    "missing_path",
    "model_args",
    "output_cap",
    "parse_inputs",
    "parse_key_list",
    "parse_output",
    "parse_result",
    "plan",
    "project_file_content",
    "resolve_call",
    "session_id_from_argv",
    "strict_violations",
    "substitute",
    "template",
    "template_refusal",
    "to_conversation",
];

/// A run's result as `call_with_keys` reads it: success (`null`), a failure
/// with no cause (`"failed"`), or a failure with the given `FailureCause`.
fn fake_result(spec: &AgentCallSpec, run: &Value) -> AgentResult {
    let planned = adapter_for(AgentName::Claude, CommandOptions::default())
        .plan(spec)
        .expect("plans");
    let error = (!run.is_null()).then(|| CallError {
        reason: CallErrorReason::NonzeroExit,
        detail: "x".into(),
        cause: run.is_object().then(|| from(run)),
    });
    AgentResult {
        output: Default::default(),
        ok: error.is_none(),
        exit_code: Some(i32::from(error.is_some())),
        duration_ms: 0,
        error,
        planned,
        raw: RawProcessOutput::default(),
        conversation: None,
    }
}

fn hex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).expect("hex"))
        .collect()
}

/// JSON equality with numbers compared by value.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same(x, y))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w)))
        }
        _ => a == b,
    }
}

/// The first place two values differ, as a path, for the failure report.
fn first_difference(a: &Value, b: &Value, path: &str) -> String {
    match (a, b) {
        (Value::Array(x), Value::Array(y)) if x.len() == y.len() => {
            for (i, (x, y)) in x.iter().zip(y).enumerate() {
                if !same(x, y) {
                    return first_difference(x, y, &format!("{path}[{i}]"));
                }
            }
            String::new()
        }
        (Value::Object(x), Value::Object(y)) => {
            for (k, v) in x {
                match y.get(k) {
                    None => return format!("{path}.{k}: only in rust: {v}"),
                    Some(w) if !same(v, w) => {
                        return first_difference(v, w, &format!("{path}.{k}"));
                    }
                    _ => {}
                }
            }
            for (k, w) in y {
                if !x.contains_key(k) {
                    return format!("{path}.{k}: only in expect: {w}");
                }
            }
            String::new()
        }
        _ => format!("{path}: rust {a} vs expect {b}"),
    }
}

/// A command-line case the parser rejects: the exit code and stdout match,
/// and stderr is `agent-call: <the parser's message>\n<usage>\n`.
fn same_argv_error(got: &Value, want: &Value) -> bool {
    let usage = format!("{}\n", osdlc_agent_call::cli::USAGE);
    got["exitCode"] == want["exitCode"]
        && got["stdout"] == want["stdout"]
        && got["stderr"]
            .as_str()
            .is_some_and(|s| s.starts_with("agent-call: ") && s.ends_with(&usage))
}

#[test]
fn conformance_suite() {
    let mut files: Vec<PathBuf> = fs::read_dir(suite_dir())
        .expect("the suite directory")
        .map(|e| e.expect("an entry").path())
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
        .collect();
    files.sort();
    let names: Vec<String> = files
        .iter()
        .map(|p| {
            p.file_stem()
                .expect("a stem")
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    assert_eq!(
        names, SECTIONS,
        "the suite's sections are the ones this test runs"
    );

    let platform = if cfg!(windows) { "windows" } else { "unix" };
    let mut failures = Vec::new();
    let mut ran = 0;
    for (path, name) in files.iter().zip(&names) {
        let suite: SuiteFile =
            serde_json::from_str(&fs::read_to_string(path).expect("readable")).expect("a suite");
        assert_eq!(
            (suite.family.as_str(), suite.reference.as_str()),
            ("agent-call", "ts")
        );
        assert_eq!(
            suite.sections.keys().collect::<Vec<_>>(),
            [name],
            "{name}.json holds one section, named {name}"
        );
        for case in &suite.sections[name].cases {
            assert!(
                case.expect.is_some() != case.error.is_some(),
                "{name}: {}: an expect or an error",
                case.name
            );
            if case.skip.as_ref().is_some_and(|s| s.contains_key("rust"))
                || case
                    .platforms
                    .as_ref()
                    .is_some_and(|p| !p.iter().any(|p| p == platform))
            {
                continue;
            }
            ran += 1;
            let got = run(name, &case.input);
            let ok = match (&got, &case.expect, &case.error) {
                (Ok(got), Some(want), _) => {
                    if case.input.get("argvError") == Some(&Value::Bool(true)) {
                        same_argv_error(got, want)
                    } else {
                        same(got, want)
                    }
                }
                (Err((kind, message)), _, Some(want)) => {
                    *kind == want.kind && want.message.as_ref().is_none_or(|m| m == message)
                }
                _ => false,
            };
            if !ok {
                let detail = match (&got, &case.expect) {
                    (Ok(g), Some(w)) => first_difference(g, w, ""),
                    _ => format!(
                        "rust {got:?} vs expect {:?} / {:?}",
                        case.expect.as_ref().map(ToString::to_string),
                        case.error.as_ref().map(|e| (&e.kind, &e.message))
                    ),
                };
                failures.push(format!("{name}: {}: {detail}", case.name));
            }
        }
    }
    assert!(ran > 0, "the suite ran no case");
    if !failures.is_empty() {
        let shown: Vec<&String> = failures.iter().take(60).collect();
        panic!(
            "{} of {ran} cases failed:\n{}",
            failures.len(),
            shown
                .iter()
                .map(|s| {
                    let s: String = s.chars().take(600).collect();
                    s
                })
                .collect::<Vec<_>>()
                .join("\n")
        );
    }
}
