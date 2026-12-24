//! `call_agent` against real processes: `/bin/sh` scripts standing in for an
//! agent CLI. Unix only: the runner's process groups and signals are unix.

#![cfg(unix)]

use std::fs;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use command_seam::ProcessGroups;
use osdlc_agent_call::{
    AgentCallSpec, CallErrorReason, CallOptions, CancelToken, ClaudeAdapterOptions,
    CodexAdapterOptions, CursorAdapterOptions, CustomAdapterOptions, InheritEnv, OutputFormat,
    OutputSpec, PermissionSpec, PromptVia, Stream, call_agent, claude_adapter, codex_adapter,
    cursor_adapter, custom_adapter,
};

/// An adapter that runs `script` with `/bin/sh -c`, the prompt on stdin.
fn sh(script: &str) -> osdlc_agent_call::CustomAdapter {
    let mut options =
        CustomAdapterOptions::new("sh", |_spec: &AgentCallSpec, _prompt: &str| Ok(Vec::new()));
    options.command = Some(vec![
        "/bin/sh".into(),
        "-c".into(),
        script.into(),
        "sh".into(),
    ]);
    options.prompt_via = PromptVia::Stdin;
    custom_adapter(options)
}

fn spec() -> AgentCallSpec {
    AgentCallSpec::new("the prompt")
}

#[test]
fn a_run_that_exits_0_is_ok_with_trimmed_stdout() {
    let result = call_agent(&sh("cat; echo"), &spec(), CallOptions::default()).unwrap();
    assert!(result.ok, "{:?}", result.error);
    assert_eq!(result.text, "the prompt");
    assert_eq!(result.exit_code, Some(0));
    assert_eq!(result.raw.stdout, "the prompt\n");
}

#[test]
fn a_nonzero_exit_names_the_binary_and_stderr() {
    let result = call_agent(
        &sh("echo boom >&2; exit 3"),
        &spec(),
        CallOptions::default(),
    )
    .unwrap();
    let error = result.error.unwrap();
    assert_eq!(error.reason, CallErrorReason::NonzeroExit);
    assert_eq!(error.detail, "/bin/sh exited 3: boom");
}

#[test]
fn the_spec_env_reaches_the_child() {
    let spec = AgentCallSpec {
        env: Some([("AGENT_CALL_TEST".to_string(), "value".to_string())].into()),
        ..spec()
    };
    let result = call_agent(
        &sh("printf %s \"$AGENT_CALL_TEST\""),
        &spec,
        CallOptions::default(),
    )
    .unwrap();
    assert_eq!(result.text, "value");
}

#[test]
fn a_timeout_stops_the_whole_group() {
    let spec = AgentCallSpec {
        timeout_ms: Some(300),
        ..spec()
    };
    let started = Instant::now();
    let result = call_agent(&sh("sleep 30 & sleep 30"), &spec, CallOptions::default()).unwrap();
    assert!(started.elapsed() < Duration::from_secs(10));
    let error = result.error.unwrap();
    assert_eq!(error.reason, CallErrorReason::Timeout);
    assert_eq!(error.detail, "killed after 300ms");
    assert!(result.raw.timed_out);
    assert_eq!(result.exit_code, None);
}

#[test]
fn a_cancel_stops_the_run() {
    let cancel = CancelToken::new();
    let canceller = cancel.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(300));
        canceller.cancel();
    });
    let options = CallOptions {
        cancel: Some(cancel),
        ..CallOptions::default()
    };
    let result = call_agent(&sh("sleep 30"), &spec(), options).unwrap();
    let error = result.error.unwrap();
    assert_eq!(error.reason, CallErrorReason::Timeout);
    assert_eq!(error.detail, "aborted by the caller");
}

#[test]
fn a_cancelled_token_starts_nothing() {
    let cancel = CancelToken::new();
    cancel.cancel();
    let options = CallOptions {
        cancel: Some(cancel),
        on_spawn: Some(Box::new(|_, _| panic!("nothing starts"))),
        ..CallOptions::default()
    };
    let result = call_agent(&sh("echo hi"), &spec(), options).unwrap();
    assert_eq!(result.error.unwrap().detail, "aborted by the caller");
}

#[test]
fn the_output_cap_stops_the_run_on_a_character_boundary() {
    let spec = AgentCallSpec {
        max_output_bytes: Some(101),
        ..spec()
    };
    // 'é' is two bytes, so byte 101 is the first half of one.
    let result = call_agent(
        &sh("while :; do printf 'éééééééééé'; done"),
        &spec,
        CallOptions::default(),
    )
    .unwrap();
    let error = result.error.unwrap();
    assert_eq!(error.reason, CallErrorReason::OutputLimit);
    assert_eq!(
        error.detail,
        "stdout passed maxOutputBytes (101 bytes); the run was stopped and its output truncated"
    );
    assert_eq!(result.raw.stdout.len(), 100);
    assert_eq!(result.raw.output_limit, Some(Stream::Stdout));
}

#[test]
fn a_zero_output_cap_is_refused() {
    let spec = AgentCallSpec {
        max_output_bytes: Some(0),
        ..spec()
    };
    let err = call_agent(&sh("true"), &spec, CallOptions::default()).unwrap_err();
    assert_eq!(
        err.to_string(),
        "maxOutputBytes must be a positive number or Infinity, got 0"
    );
}

#[test]
fn callbacks_see_the_pid_and_every_chunk() {
    let chunks = Arc::new(Mutex::new(Vec::new()));
    let pids = Arc::new(Mutex::new(Vec::new()));
    let (c, p) = (Arc::clone(&chunks), Arc::clone(&pids));
    let options = CallOptions {
        on_output: Some(Box::new(move |text, stream| {
            c.lock().unwrap().push((text.to_string(), stream));
        })),
        on_spawn: Some(Box::new(move |pid, argv| {
            p.lock().unwrap().push((pid, argv[0].clone()));
        })),
        ..CallOptions::default()
    };
    let result = call_agent(&sh("echo out; echo err >&2"), &spec(), options).unwrap();
    let chunks = chunks.lock().unwrap();
    let joined = |s: Stream| {
        chunks
            .iter()
            .filter(|(_, stream)| *stream == s)
            .map(|(t, _)| t.as_str())
            .collect::<String>()
    };
    assert_eq!(joined(Stream::Stdout), result.raw.stdout);
    assert_eq!(joined(Stream::Stderr), "err\n");
    let pids = pids.lock().unwrap();
    assert_eq!(pids.len(), 1);
    assert!(pids[0].0 > 0);
    assert_eq!(pids[0].1, "/bin/sh");
}

#[test]
fn a_panicking_callback_does_not_end_the_run() {
    let options = CallOptions {
        on_output: Some(Box::new(|_, _| panic!("callback"))),
        ..CallOptions::default()
    };
    let result = call_agent(&sh("echo a; sleep 0.1; echo b"), &spec(), options).unwrap();
    assert!(result.ok);
    assert_eq!(result.raw.stdout, "a\nb\n");
}

#[test]
fn a_missing_binary_is_spawn_failed() {
    let mut options =
        CustomAdapterOptions::new("x", |_: &AgentCallSpec, p: &str| Ok(vec![p.into()]));
    options.binary = Some("agent-call-no-such-binary".into());
    let result = call_agent(&custom_adapter(options), &spec(), CallOptions::default()).unwrap();
    let error = result.error.unwrap();
    assert_eq!(error.reason, CallErrorReason::SpawnFailed);
    assert!(
        error
            .detail
            .starts_with("spawn agent-call-no-such-binary ENOENT"),
        "{}",
        error.detail
    );
}

#[test]
fn a_trimmed_env_without_path_refuses_a_bare_name() {
    let mut options =
        CustomAdapterOptions::new("x", |_: &AgentCallSpec, p: &str| Ok(vec![p.into()]));
    options.binary = Some("sh".into());
    let spec = AgentCallSpec {
        inherit_env: Some(InheritEnv::only(["HOME"])),
        ..spec()
    };
    let result = call_agent(&custom_adapter(options), &spec, CallOptions::default()).unwrap();
    let error = result.error.unwrap();
    assert_eq!(error.reason, CallErrorReason::SpawnFailed);
    assert!(error.detail.contains("the child environment has no PATH"));
}

#[test]
fn a_stopped_group_handle_starts_nothing() {
    let groups = ProcessGroups::new();
    groups.stop_all();
    let options = CallOptions {
        groups: Some(groups),
        ..CallOptions::default()
    };
    let result = call_agent(&sh("echo hi"), &spec(), options).unwrap();
    let error = result.error.unwrap();
    assert_eq!(error.reason, CallErrorReason::SpawnFailed);
    assert!(error.detail.starts_with("not started"));
}

#[test]
fn temp_files_are_written_substituted_and_read_back() {
    // codex's text answer goes to `--output-last-message <tmp>/last-message.txt`.
    let script = r#"while [ $# -gt 0 ]; do
  if [ "$1" = --output-last-message ]; then printf 'the answer' > "$2"; fi
  shift
done"#;
    let adapter = codex_adapter(CodexAdapterOptions::command([
        "/bin/sh", "-c", script, "sh",
    ]));
    let spec = AgentCallSpec {
        output: Some(OutputSpec {
            format: Some(OutputFormat::Text),
            schema: None,
        }),
        ..spec()
    };
    let result = call_agent(&adapter, &spec, CallOptions::default()).unwrap();
    assert!(result.ok, "{:?}", result.error);
    assert_eq!(result.text, "the answer");
    assert_eq!(
        result.raw.files.as_ref().unwrap()["last-message.txt"],
        "the answer"
    );
}

fn cursor_in(
    dir: &std::path::Path,
    script: &str,
) -> (osdlc_agent_call::CursorAdapter, AgentCallSpec) {
    let adapter = cursor_adapter(CursorAdapterOptions {
        command: Some(vec![
            "/bin/sh".into(),
            "-c".into(),
            script.into(),
            "sh".into(),
        ]),
        ..CursorAdapterOptions::default()
    });
    let spec = AgentCallSpec {
        cwd: Some(dir.to_path_buf()),
        output: Some(OutputSpec {
            format: Some(OutputFormat::Text),
            schema: None,
        }),
        permissions: Some(PermissionSpec {
            allow_tools: Some(vec!["Read".into()]),
            ..PermissionSpec::default()
        }),
        ..spec()
    };
    (adapter, spec)
}

#[test]
fn a_cursor_project_file_is_held_for_the_run_and_put_back() {
    let dir = tempfile::tempdir().unwrap();
    let (adapter, spec) = cursor_in(dir.path(), "cat .cursor/cli.json");

    // No file before: it is created for the run, then removed with its folder.
    let result = call_agent(&adapter, &spec, CallOptions::default()).unwrap();
    assert!(result.ok, "{:?}", result.error);
    assert!(
        result.raw.stdout.contains("\"Read(**)\""),
        "{}",
        result.raw.stdout
    );
    assert!(!dir.path().join(".cursor").exists());

    // A file before: its other keys stay during the run, and its bytes come back.
    fs::create_dir(dir.path().join(".cursor")).unwrap();
    let original = "{\"editor\":{\"vimMode\":true}}";
    fs::write(dir.path().join(".cursor/cli.json"), original).unwrap();
    let result = call_agent(&adapter, &spec, CallOptions::default()).unwrap();
    assert!(result.raw.stdout.contains("vimMode"));
    assert!(result.raw.stdout.contains("permissions"));
    assert_eq!(
        fs::read_to_string(dir.path().join(".cursor/cli.json")).unwrap(),
        original
    );
    assert!(!dir.path().join(".cursor/cli.json.agent-call.lock").exists());
}

#[test]
fn a_live_lock_refuses_and_a_dead_one_is_taken_over() {
    let dir = tempfile::tempdir().unwrap();
    let (adapter, spec) = cursor_in(dir.path(), "cat .cursor/cli.json");
    fs::create_dir(dir.path().join(".cursor")).unwrap();
    let lock = dir.path().join(".cursor/cli.json.agent-call.lock");

    // Held by this live process.
    fs::write(&lock, format!("{{\"pid\":{}}}", std::process::id())).unwrap();
    let result = call_agent(&adapter, &spec, CallOptions::default()).unwrap();
    let error = result.error.unwrap();
    assert_eq!(error.reason, CallErrorReason::SpawnFailed);
    assert!(
        error.detail.contains("is in use by another agent-call run"),
        "{}",
        error.detail
    );

    // A dead owner that had captured the original: it is restored first.
    let file = dir.path().join(".cursor/cli.json");
    fs::write(&file, "{\"permissions\":\"left by a killed run\"}").unwrap();
    let original = "{\"keep\":1}";
    let record = serde_json::json!({
        "pid": 999_999_999u32,
        "original": base64_encode(original.as_bytes()),
        "createdDir": null,
        "captured": true,
    });
    fs::write(&lock, record.to_string()).unwrap();
    let result = call_agent(&adapter, &spec, CallOptions::default()).unwrap();
    assert!(result.ok, "{:?}", result.error);
    assert!(
        result.raw.stdout.contains("\"keep\": 1"),
        "{}",
        result.raw.stdout
    );
    assert_eq!(fs::read_to_string(&file).unwrap(), original);
    assert!(!lock.exists());
}

fn base64_encode(bytes: &[u8]) -> String {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

#[test]
fn detect_agents_runs_each_command_with_version() {
    let mut missing =
        CustomAdapterOptions::new("missing", |_: &AgentCallSpec, p: &str| Ok(vec![p.into()]));
    missing.binary = Some("agent-call-no-such-binary".into());
    let adapters = [
        sh("printf '  tool 1.2.3\\nbuild 7\\n'"),
        sh("exit 1"),
        custom_adapter(missing),
    ];
    let found = osdlc_agent_call::detect_agents(&adapters);
    assert_eq!(found.len(), 3);
    assert!(found[0].available);
    assert_eq!(found[0].version.as_deref(), Some("tool 1.2.3"));
    assert_eq!(found[0].command.as_ref().unwrap()[0], "/bin/sh");
    assert!(!found[1].available);
    assert!(!found[2].available && found[2].command.is_none());
}

#[test]
fn an_answer_cut_inside_a_character_is_still_read() {
    // JavaScript writes half of an emoji as a lone `\ud83d`.
    let answer = r#"{"type":"result","is_error":false,"result":"cut \ud83d","session_id":"s"}"#;
    let adapter = claude_adapter(ClaudeAdapterOptions::command([
        "/bin/sh",
        "-c",
        &format!("printf '%s' '{answer}'"),
        "sh",
    ]));
    for format in [OutputFormat::Json, OutputFormat::StreamJson] {
        let spec = AgentCallSpec {
            output: Some(OutputSpec {
                format: Some(format),
                schema: None,
            }),
            ..spec()
        };
        let result = call_agent(&adapter, &spec, CallOptions::default()).unwrap();
        assert!(result.ok, "{:?}", result.error);
        assert_eq!(result.text, "cut \u{fffd}");
        assert_eq!(result.session_id.as_deref(), Some("s"));
    }
}

/// An adapter whose plan asks for a temp file outside the temp directory.
struct EscapingTempFile(osdlc_agent_call::CustomAdapter, &'static str);

impl osdlc_agent_call::AgentAdapter for EscapingTempFile {
    fn name(&self) -> &str {
        self.0.name()
    }
    fn binary(&self) -> &str {
        self.0.binary()
    }
    fn plan(
        &self,
        spec: &AgentCallSpec,
    ) -> Result<osdlc_agent_call::PlannedCall, osdlc_agent_call::PlanError> {
        let mut planned = self.0.plan(spec)?;
        planned.temp_files.push(osdlc_agent_call::TempFile {
            name: self.1.into(),
            content: String::new(),
            read_back: false,
        });
        Ok(planned)
    }
    fn parse_result(
        &self,
        planned: &osdlc_agent_call::PlannedCall,
        raw: &osdlc_agent_call::RawProcessOutput,
    ) -> Result<osdlc_agent_call::ParsedOutput, osdlc_agent_call::ParseError> {
        self.0.parse_result(planned, raw)
    }
}

#[test]
fn a_temp_file_name_that_leaves_the_temp_dir_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let marker = dir.path().join("ran");
    for name in ["../x", "a/b", "a\\b", "..", ""] {
        let adapter = EscapingTempFile(sh(&format!("touch '{}'", marker.display())), name);
        let err = call_agent(&adapter, &spec(), CallOptions::default()).unwrap_err();
        assert!(
            matches!(&err, osdlc_agent_call::CallAgentError::TempFileName(n) if n == name),
            "{name:?}: {err}"
        );
    }
    assert!(!marker.exists(), "nothing ran");
}
