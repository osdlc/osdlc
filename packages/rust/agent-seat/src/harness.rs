//! The harness axis: the argv of whichever coding-agent CLI a host opens a
//! session in, the environment a command carries, and the one body every
//! wrapper host's `session` part shares.
//!
//! Not `osdlc-agent-call`'s planner: that plans headless calls whose output
//! a program reads. A session is the opposite, a person sits in it, so the
//! argv is the bare CLI with the first message ([`harness_argv`]), built by
//! agent-call's `interactive_argv`.

use std::ffi::OsString;
use std::sync::Arc;
use std::time::Duration;

use command_seam::{
    CommandRunner, CommandShell, RunOptions, SpawnRunner, command_string, ran, shell_join,
    shell_quote,
};
use osdlc_agent_call::{ClaudeLaunchFlags, InteractiveSpec, ModelChoice, interactive_argv};

pub use osdlc_agent_call::{
    CLAUDE_HOOK_EVENTS, ClaudeHookSpec, ClaudeSessionFlags, claude_hook_settings,
    claude_resume_argv, claude_session_argv, has_interactive_argv,
};

use crate::codex::{SessionIdWait, find_codex_session_id};
use crate::contract::{
    Binary, CommandRequest, EnvOverrides, Harness, HostError, HostErrorKind, HostName,
    NativeSendResult, Platform, SESSION_ID_ENV, SessionLaunch, SessionRequest, TerminalPart,
    host_can_wait,
};
use crate::util::which;

/// A harness id that is not a tool id.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("must be a tool id: lowercase letters, digits and hyphens")]
pub struct InvalidHarness(pub String);

/// Checks that `harness` is a tool id: a lowercase letter, then lowercase
/// letters, digits and hyphens. A tool id, not a closed list, since a caller
/// may run a tool of its own. The TypeScript `HarnessSchema`.
///
/// # Errors
/// [`InvalidHarness`] for anything else.
pub fn validate_harness(harness: &str) -> Result<(), InvalidHarness> {
    let mut chars = harness.chars();
    let ok = chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if ok {
        Ok(())
    } else {
        Err(InvalidHarness(harness.to_string()))
    }
}

/// `value` (what a host reports running in a pane) as a built-in harness
/// id, or `None` when it names none. An alias or binary name maps to its id
/// (`cursor-agent` is `cursor`).
pub fn harness_or_null(value: Option<&str>) -> Option<Harness> {
    detect_harness::harness_id(value?).map(|h| h.as_str().to_string())
}

/// The argv that opens `harness`, run as `binary`, interactively with
/// `prompt` as its first message: agent-call's `interactive_argv`, with a
/// launcher prefix's remaining words after its first. `injected` sits
/// before the prompt.
///
/// # Errors
/// [`HostErrorKind::InvalidBinary`] for an empty binary or one with an empty
/// word; [`HostErrorKind::NoInteractiveLaunch`] or
/// [`HostErrorKind::ModelArgsRefused`] from agent-call.
pub fn harness_argv(
    harness: &str,
    binary: &Binary,
    prompt: &str,
    claude: &ClaudeLaunchFlags,
    choice: &ModelChoice,
    injected: &[String],
) -> Result<Vec<String>, HostError> {
    let bin = binary.words();
    if bin.is_empty() || bin.iter().any(String::is_empty) {
        return Err(HostError::new(
            HostErrorKind::InvalidBinary,
            "harnessArgv needs a binary: a non-empty word, or a list of non-empty words",
        ));
    }
    let spec = InteractiveSpec {
        binary: bin[0].clone(),
        prompt: prompt.to_string(),
        choice: Some(choice.clone()),
        claude: Some(claude.clone()),
        injected: Some(injected.to_vec()),
    };
    let argv = interactive_argv(harness, &spec)?;
    let mut out = vec![argv[0].clone()];
    out.extend(bin[1..].iter().cloned());
    out.extend(argv[1..].iter().cloned());
    Ok(out)
}

/// Whether the first word of `binary` is on `PATH`: a lookup that spawns
/// nothing. Only a `PATH` hit counts.
pub fn harness_available(harness: &str, binary: &Binary) -> bool {
    let _ = harness;
    binary
        .words()
        .first()
        .is_some_and(|first| which(first).is_some())
}

/// Per-harness native message injection, independent of any host: only
/// `codex` has one (`codex queue --thread <id> --message <text>`); every
/// other harness gives `None`, meaning no known mechanism. `ack` is always
/// false: a clean exit only proves the daemon accepted the request.
///
/// `runner` replaces the `codex` binary, for tests.
pub fn harness_native_send(
    harness: &str,
    session_id: &str,
    text: &str,
    runner: Option<Arc<dyn CommandRunner>>,
) -> Option<NativeSendResult> {
    if harness != "codex" {
        return None;
    }
    let runner = runner.unwrap_or_else(|| Arc::new(SpawnRunner::new("codex")));
    let argv: Vec<OsString> = ["queue", "--thread", session_id, "--message", text]
        .iter()
        .map(OsString::from)
        .collect();
    let cwd = std::env::current_dir().unwrap_or_else(|_| crate::util::tmpdir());
    let res = runner.run(
        &argv,
        &RunOptions::in_dir(cwd).timeout(Duration::from_millis(30_000)),
    );
    Some(NativeSendResult {
        accepted: ran(&res),
        ack: false,
        uncertain: false,
    })
}

/// Errs unless `name` is a plain identifier.
fn assert_env_name(name: &str) -> Result<(), HostError> {
    let mut chars = name.chars();
    let ok = chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_');
    if ok {
        Ok(())
    } else {
        Err(HostError::new(
            HostErrorKind::InvalidEnvName,
            format!("invalid environment variable name: {name}"),
        ))
    }
}

/// `word` as a single-quoted PowerShell literal, each single quote
/// (typographic ones too) doubled.
fn powershell_literal(word: &str) -> String {
    let mut out = String::from("'");
    for c in word.chars() {
        if matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{201a}' | '\u{201b}') {
            out.push(c);
        }
        out.push(c);
    }
    out.push('\'');
    out
}

/// `argv` carrying `env`, so the variables reach the process whatever
/// terminal runs it. POSIX: prefixed with `env [-u K ...] [K=V ...]`. On
/// win32 the argv becomes a `powershell -Command` that sets or clears each
/// variable and then runs the command, every word single-quoted.
///
/// # Errors
/// [`HostErrorKind::InvalidEnvName`] when a name is not a plain identifier.
pub fn with_env(
    argv: &[String],
    env: Option<&EnvOverrides>,
    platform: &Platform,
) -> Result<Vec<String>, HostError> {
    let Some(env) = env.filter(|e| !e.is_empty()) else {
        return Ok(argv.to_vec());
    };
    if platform.is_windows() {
        for k in env.keys() {
            assert_env_name(k)?;
        }
        let sets: Vec<String> = env
            .iter()
            .map(|(k, v)| match v {
                None => format!(
                    "Remove-Item -ErrorAction SilentlyContinue {}",
                    powershell_literal(&format!("Env:{k}"))
                ),
                Some(v) => format!("$env:{k} = {}", powershell_literal(v)),
            })
            .collect();
        let words: Vec<String> = argv.iter().map(|w| powershell_literal(w)).collect();
        return Ok(vec![
            "powershell".into(),
            "-NoProfile".into(),
            "-Command".into(),
            format!("{}; & {}", sets.join("; "), words.join(" ")),
        ]);
    }
    let mut unset = Vec::new();
    let mut pairs = Vec::new();
    for (k, v) in env {
        assert_env_name(k)?;
        match v {
            None => unset.extend(["-u".to_string(), k.clone()]),
            Some(v) => pairs.push(format!("{k}={v}")),
        }
    }
    let mut out = vec!["env".to_string()];
    out.extend(unset);
    out.extend(pairs);
    out.extend(argv.iter().cloned());
    Ok(out)
}

/// `argv` as one command line with `env` as a plain POSIX assignment prefix
/// (`K=V cmd`), for typing into an interactive shell: the shell resolves the
/// command itself, so a shell function or alias still runs. On win32 it is
/// [`with_env`]'s argv as one PowerShell line.
///
/// # Errors
/// [`HostErrorKind::EmptyArgv`] for an empty argv;
/// [`HostErrorKind::CannotUnset`] for a `None` value (a prefix cannot
/// unset); [`HostErrorKind::InvalidEnvName`] for a name that is not a plain
/// identifier.
pub fn env_prefix_line(
    argv: &[String],
    env: Option<&EnvOverrides>,
    platform: &Platform,
) -> Result<String, HostError> {
    if argv.is_empty() {
        return Err(HostError::new(
            HostErrorKind::EmptyArgv,
            "argv must not be empty",
        ));
    }
    if platform.is_windows() {
        let line = with_env(argv, env, platform)?;
        return command_string(&line, CommandShell::PowerShell, None)
            .map_err(|e| HostError::new(HostErrorKind::EmptyArgv, e.to_string()));
    }
    let mut assigns = Vec::new();
    for (k, v) in env.into_iter().flatten() {
        assert_env_name(k)?;
        let Some(v) = v else {
            return Err(HostError::new(
                HostErrorKind::CannotUnset,
                format!("cannot unset {k} in an assignment prefix: use withEnv for `env -u`"),
            ));
        };
        assigns.push(format!("{k}={}", shell_quote(v)));
    }
    assigns.push(shell_join(argv));
    Ok(assigns.join(" "))
}

/// The variable that tells a session its id; none on Windows or without an id.
fn session_env(session_id: Option<&str>, platform: &Platform) -> EnvOverrides {
    let mut env = EnvOverrides::new();
    if let Some(id) = session_id
        && !platform.is_windows()
    {
        env.insert(SESSION_ID_ENV.to_string(), Some(id.to_string()));
    }
    env
}

/// `req.argv` under `req.env`: what a host runs for a [`CommandRequest`].
/// With a session id, on POSIX, the env also sets [`SESSION_ID_ENV`], unless
/// `req.env` names that variable itself.
///
/// # Errors
/// [`HostErrorKind::EmptyArgv`] for an empty argv, even with `env` set; the
/// errors of [`with_env`].
pub fn command_argv(req: &CommandRequest, platform: &Platform) -> Result<Vec<String>, HostError> {
    if req.argv.is_empty() {
        return Err(HostError::new(HostErrorKind::EmptyArgv, "empty argv"));
    }
    let mut env = session_env(req.session_id.as_deref(), platform);
    for (k, v) in req.env.iter().flatten() {
        env.insert(k.clone(), v.clone());
    }
    with_env(&req.argv, Some(&env), platform)
}

/// [`command_argv`] as one line for a host that types the command into the
/// person's shell (Orca, cmux, otty, herdr, a new window): the session id in
/// a plain `K=V` prefix ([`env_prefix_line`]), `req.env` under `env`.
///
/// # Errors
/// [`HostErrorKind::EmptyArgv`] for an empty argv; the errors of
/// [`with_env`] and [`env_prefix_line`].
pub fn command_line(req: &CommandRequest, platform: &Platform) -> Result<String, HostError> {
    if req.argv.is_empty() {
        return Err(HostError::new(HostErrorKind::EmptyArgv, "empty argv"));
    }
    let argv = with_env(&req.argv, req.env.as_ref(), platform)?;
    let env = session_env(req.session_id.as_deref(), platform);
    env_prefix_line(&argv, Some(&env), platform)
}

/// How long [`wrapper_session`] waits for the agent to record its session
/// after a host returned early.
pub const SESSION_ID_WAIT_MS: u64 = 3_000;

/// The shared body of every wrapper host's `session`: build
/// [`harness_argv`] under `req.env`, run it through `terminal`, and
/// best-effort resolve the harness's session id (codex only: claude's is
/// preset with `--session-id`, cursor has no local index).
///
/// After a clean launch the lookup keeps trying for `wait.wait_ms` (the
/// default is [`SESSION_ID_WAIT_MS`]); with `host_waited` (the host held the
/// launch until the agent exited), or after a failed launch, it looks once.
///
/// # Errors
/// [`HostError`] from [`harness_argv`], [`with_env`] or `terminal`.
pub fn wrapper_session(
    terminal: &mut dyn FnMut(&CommandRequest) -> Result<i32, HostError>,
    req: &SessionRequest,
    wait: &SessionIdWait,
    host_waited: bool,
) -> Result<SessionLaunch, HostError> {
    let since_ms = wait.now_ms();
    let mut argv = req.wrap.clone().unwrap_or_default();
    argv.extend(harness_argv(
        &req.harness,
        &req.binary,
        &req.prompt,
        &req.claude,
        &req.choice(),
        req.injected_argv.as_deref().unwrap_or_default(),
    )?);
    let exit_code = terminal(&CommandRequest {
        cwd: req.cwd.clone(),
        argv: with_env(&argv, req.env.as_ref(), &Platform::current())?,
        title: req.title.clone(),
        env: None,
        session_id: req.session_id.clone(),
        wait: req.wait.clone(),
        focus: req.focus,
    })?;
    if req.harness != "codex" {
        return Ok(SessionLaunch {
            exit_code,
            harness_session_id: None,
        });
    }
    let wait_ms = if exit_code != 0 || host_waited {
        0
    } else {
        wait.wait_ms.unwrap_or(SESSION_ID_WAIT_MS)
    };
    let look = SessionIdWait {
        wait_ms: Some(wait_ms),
        ..wait.clone()
    };
    Ok(SessionLaunch {
        exit_code,
        harness_session_id: find_codex_session_id(since_ms, &req.cwd, &look, None),
    })
}

/// The `session` part of a host whose `terminal` part opens the harness. A
/// host honouring `req.wait` ([`host_can_wait`]) returns only once the agent
/// exited, so the session-id lookup does not wait.
///
/// # Errors
/// As [`wrapper_session`].
pub fn session_via_terminal(
    host: &dyn TerminalPart,
    name: HostName,
    req: &SessionRequest,
) -> Result<SessionLaunch, HostError> {
    let host_waited = req.wait.is_some() && host_can_wait(name);
    wrapper_session(
        &mut |r| host.terminal(r),
        req,
        &SessionIdWait::default(),
        host_waited,
    )
}
