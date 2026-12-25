# agent-observe

See what a running system of tools and coding agents is doing, and what it
did, from plain files on disk. The Rust twin of
[`@osdlc/observe`](https://www.npmjs.com/package/@osdlc/observe), which takes
the matching name, `@osdlc/agent-observe`, in a later release.

- **One line format.** Every event is one JSON line with the same envelope:
  version, time, kind, the machine that wrote it, its source, and the run,
  session and subject it belongs to.
- **Context flows to child processes** as `OBSERVE_*` environment variables
  (and their legacy `SDLC_*` names), so the logs of a whole tree of work join.
- **A stable machine id**, derived from the platform's machine UUID and never
  the raw hostname.
- **A crash-safe JSONL writer**: each line in one append, a torn last line
  repaired, a torn tail left for the next reader.
- **Session records**: an append-only event log per agent session, reduced to
  `record.json` through a fixed state machine.
- **Liveness is checked**: a process scan reads the tags back from running
  processes, and reconcile ends a record whose process is gone.
- **A redactor in front of the writer** replaces secrets with
  `[REDACTED:<rule>]` before a line reaches the disk.

Files written by this crate and by the TypeScript package are interchangeable:
the same field names in the same order, the same number formatting and the
same line framing.

## Install

The crate is not on crates.io yet. Once it is:

```sh
cargo add agent-observe
```

Rust 1.89 or later.

## Quick start

```rust
use agent_observe::redact::{Redactor, RedactorOptions, append_redacted_jsonl};
use agent_observe::session::{
    LooseSessionEvent, LooseVocabulary, read_session_record_in, record_session_event_in,
};
use agent_observe::{
    AppendOptions, LogEnvelope, LogSource, ProcessEnv, append_jsonl, correlation_from_env,
    machine_id, now_iso,
};
use serde_json::{Map, json};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let store = std::path::Path::new("/var/tmp/observe");

    // A log line tagged with the run the parent process passed down.
    let envelope = LogEnvelope::new(now_iso(), "op.start", machine_id(), LogSource::Op)
        .with_correlation(&correlation_from_env(&ProcessEnv));
    let mut fields = Map::new();
    fields.insert("op".into(), json!("build"));
    append_jsonl(&store.join("ops.jsonl"), &envelope.line(fields), AppendOptions::default())?;

    // A line through the redactor: the password never reaches the disk.
    let redactor = Redactor::new(RedactorOptions::default())?;
    let line = json!({ "v": 1, "kind": "tool.output", "out": "DB_PASSWORD=hunter2hunter2" });
    append_redacted_jsonl(&store.join("tools.jsonl"), &line, &redactor, AppendOptions::default())?;

    // A session: append events; the record is the reduction of the log.
    let session = store.join("sessions").join("s-1");
    let launched = LooseSessionEvent::from_value(&json!({
        "ts": now_iso(), "kind": "launched", "id": "s-1", "harness": "my-agent",
        "sessionKind": "headless", "origin": { "kind": "person" },
        "author": { "tool": "my-agent", "requested": null, "model": null, "effort": null },
        "host": null, "cwd": "/work", "branch": null,
        "launched": { "kind": "prompt", "text": "fix the tests" },
        "operation": null, "machine": machine_id(),
    }))
    .ok_or("not an event")?;
    record_session_event_in(&session, &launched)?;
    let record = read_session_record_in::<LooseVocabulary>(&session)?.ok_or("no record")?;
    println!("{} is {}", record.id, record.state.as_str());
    Ok(())
}
```

`examples/observe.rs` runs the same steps in a temporary folder:
`cargo run -p agent-observe --example observe`.

## Modules

| Module | The TypeScript entry | What it holds |
|---|---|---|
| crate root | `@osdlc/observe` | `LogEnvelope`, `LogSource`, `Correlation`, `correlation_from_env`, the `OBSERVE_*` names, `new_sortable_id`, `new_run_id`; `append_jsonl`, `parse_jsonl`, `read_jsonl`, `read_jsonl_from`, `jsonl_size`; `machine_id`, `derive_machine_id`, `is_this_machine`, `resolve_originator` |
| `session` | `@osdlc/observe/session` | `SessionEvent`, `SessionRecord` and their enums, generic over a `SessionVocabulary`; `reduce_session_events`, `record_session_event_in`, `read_session_record_in`, `tail_session_events`; `session_env`; `scan_tagged_processes`, `live_session_ids`; `decide_reconcile`, `reconcile_sessions`; `run_headless_session`, `run_interactive_session`, `end_session`, `resolve_run`, `resolve_lineage` |
| `redact` | `@osdlc/observe/redact` | `Redactor`, `RedactorOptions`, `SecretRules`, `Redactions`, `merge_redactions`, `redact_pattern_problem`, `append_redacted_jsonl` |
| `hook` | `@osdlc/observe/hook` | `HookHarness`, `HookEnvelope`, `normalize_hook`, `normalize_hook_text`, `is_permission_notification`, `raw_string`, `raw_number`, `raw_value` |

The TypeScript package's [README](https://github.com/osdlc/osdlc/blob/main/packages/ts/observe/README.md)
and guides describe the format, the state machine and the redactor's rules;
they hold for this crate, except where this page says otherwise.

## The redactor without a rule set

The TypeScript redactor runs four passes: secretlint's recommended preset, the
built-in rules, secret-named environment values and custom patterns. **This
crate has no provider-key rule set yet.** Whether it ports secretlint's rules
or adopts gitleaks is not decided, so it ships neither. The pass is a trait,
`SecretRules`, and `RedactorOptions::secret_rules` plugs one in.

Without one, `Redactor::has_secret_rules` is `false` and the redactor runs the
other three passes, which are ported in full:

- **Caught:** PEM private keys; JWTs; `sk-` keys and AWS access key ids;
  passwords in connection strings; `Authorization` and `Proxy-Authorization`
  values; cookies; bearer tokens; `key=value` and `key: value` assignments
  under secret-like names; long high-entropy tokens after a key-like word;
  secret-named JSON keys in `redact_json`; the values of secret-named
  environment variables (and of any listed with `env_name`); custom patterns.
- **Missed, unless the text also matches a rule above:** the shapes only the
  preset knows, such as GitHub, Slack, npm, Stripe, SendGrid and GCP keys, the
  strict Anthropic and OpenAI shapes, an AWS secret access key beside its key
  id, and basic-auth URLs. A database URL keeps everything but its password,
  where secretlint would replace the whole URL.

It fails safe: a rule set that returns an error, or a range that starts after
it ends or falls inside a character, replaces the whole text with
`[REDACTED:redactor-error]`, as any failing pass does. An offset past the end
reads as the end. A rule set's ranges are UTF-8 byte offsets.

## Twin

The shared conformance suite, `packages/conformance/agent-observe/suite.json`,
runs against both libraries: the envelope, env propagation, the machine-id
derivation and cache, the writer's framing and torn-line repair, hook
normalisation per harness, the reducer and state machine, the session
directory, the process scan's parsing per platform, reconcile, the lifecycle
and the redactor. Its two skipped cases are the ones secretlint decides.

What only this crate has:

- `EnvSource`, which `correlation_from_env`, `read_tag` and the other env
  readers take, implemented for `ProcessEnv`, maps and `EnvFn` closures.
- `Platform`, `hostname`, `LiveMachineProbe` and `LiveOriginatorProbe`.
- Items that are internal in the TypeScript package, public here so the suite
  and callers can run them: `legacy_name`, `read_tag`, `sortable_id_from`,
  `machine_id_cache_path`, `resolve_machine_id`, `parse_ps_environment`.
- `SessionEnv::apply`, which sets a session's tags on a `command-seam`
  `RunOptions`.
- `SecretRules` and `Redactor::has_secret_rules`.
- `Reconcilable` and `ReconcileProbes`, which carry what `ReconcileDeps` holds.

Differences:

- **Vocabularies.** `defineSessionModel` with zod schemas becomes the
  `SessionVocabulary` trait: a harness, a host and a launch-flags type.
  `LooseVocabulary` is `looseSessionModel`.
- **Synchronous.** Every function is sync, `reconcile_sessions` and the
  redactor included.
- **Signatures.** `record_session_event_in(dir, &event)` takes the `ts` on
  the event. `run_interactive_session`'s `open` writes the launch itself
  instead of receiving a `beforeLaunch` callback. `LifecyclePorts::emit`
  cannot fail. `resolve_run` takes the given run and subject as two
  arguments. `resolve_lineage` takes `parent_ended_at`, which answers `None`
  for no record and `Some(None)` for one that has not ended.
  `read_session_record_in` returns a `Result`: a log that cannot be read is
  an error, not `None`.
- **The machine.** The OS login is read from `USER`, `LOGNAME` or `USERNAME`.
  The hostname comes from `uname` on Unix and from the `hostname` command on
  Windows, else `COMPUTERNAME`. The time zone is the system's IANA name,
  else `UTC`.
- **Custom patterns** use the `regex` crate's syntax, which has no lookaround
  and reads `\s`, `\d` and `\w` as Unicode classes.
- **JSON.** An integer above 2^53 is kept exact where JavaScript rounds it.
  A lone surrogate escape (`"\ud800"`), a number too large for a double
  (`1e999`) and nesting deeper than 127 levels do not parse: a log line that
  holds one is skipped, and a hook payload that holds one gives an envelope
  with every field missing. Keys that are whole numbers stay where they were
  written, where JavaScript moves them to the front.
- **Dates.** Record dates end on 30 December 9999, where a JavaScript date goes
  on to 275760. Reconcile reports a record whose last evidence is later than
  that as unknown, unless its process or its host shows that it is live.
- **`scan_tagged_processes`** reads a `ps -p` that never exited as "could not
  tell". `@osdlc/observe` 0.5.1 reads it so too.

## Stability

0.x, sharing its major and minor version with `@osdlc/observe`. A breaking
change is a minor release. The items the TypeScript package marks
experimental are experimental here too: `reconcile_sessions` and its types,
the lifecycle functions and types, and the whole `hook` module.

## Platforms

Linux, macOS and Windows. The process scan reads `/proc` on Linux and
`ps -E` on macOS; elsewhere it reports that it cannot tell (`None`), so
reconcile ends nothing there. The machine id reads `/etc/machine-id` on Linux,
`ioreg` on macOS and the registry's `MachineGuid` on Windows. When that fails
it is a hash of the hostname, which is not cached, so a later process reads
the platform again. Files are created with mode 0600 on Unix.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or
[MIT License](LICENSE-MIT), at your option.
