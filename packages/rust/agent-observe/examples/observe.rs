//! A launcher's day in one file: a log line tagged with the run from the
//! environment, a line through the redactor, and a session record built from
//! its event log. Everything is written under a temporary folder.
//!
//! ```sh
//! cargo run -p agent-observe --example observe
//! ```

use std::collections::BTreeMap;
use std::error::Error;

use agent_observe::redact::{Redactor, RedactorOptions, append_redacted_jsonl};
use agent_observe::session::{
    LooseSessionEvent, LooseVocabulary, read_session_record_in, record_session_event_in,
};
use agent_observe::{
    AppendOptions, LogEnvelope, LogSource, RUN_ENV_VAR, append_jsonl, correlation_from_env,
    now_iso, read_jsonl,
};
use serde_json::{Map, json};

fn main() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    // A real launcher passes `agent_observe::machine_id()`, which reads and
    // caches this machine's id; a fixed one keeps the example side-effect free.
    let machine = "m-0123456789abcdef";

    // 1. A log line carries the correlation ids the parent process passed down.
    let env = BTreeMap::from([(RUN_ENV_VAR.to_string(), "r-01JEXAMPLE".to_string())]);
    let envelope = LogEnvelope::new(now_iso(), "op.start", machine, LogSource::Op)
        .with_correlation(&correlation_from_env(&env));
    let mut fields = Map::new();
    fields.insert("op".into(), json!("build"));
    let log = dir.path().join("ops.jsonl");
    append_jsonl(&log, &envelope.line(fields), AppendOptions::default())?;
    println!("{}", read_jsonl(&log)?[0]);

    // 2. A line through the redactor: the password never reaches the disk.
    // This crate ships no provider-key rule set yet (see the README).
    let redactor = Redactor::new(RedactorOptions::default().env(Vec::<(String, String)>::new()))?;
    let line = json!({ "v": 1, "kind": "tool.output", "out": "DB_PASSWORD=hunter2hunter2" });
    let counts = append_redacted_jsonl(
        &dir.path().join("redacted.jsonl"),
        &line,
        &redactor,
        AppendOptions::default(),
    )?;
    println!("redacted: {}", serde_json::to_string(&counts)?);

    // 3. A session: append events, and the record is the reduction of the log.
    let session = dir.path().join("sessions").join("s-1");
    let launched = LooseSessionEvent::from_value(&json!({
        "ts": now_iso(),
        "kind": "launched",
        "id": "s-1",
        "harness": "my-agent",
        "sessionKind": "headless",
        "origin": { "kind": "person" },
        "author": { "tool": "my-agent", "requested": null, "model": null, "effort": null },
        "host": null,
        "cwd": "/work",
        "branch": null,
        "launched": { "kind": "prompt", "text": "fix the tests" },
        "operation": null,
        "machine": machine,
    }))
    .ok_or("not a launched event")?;
    record_session_event_in(&session, &launched)?;
    let started = LooseSessionEvent::from_value(&json!({
        "ts": now_iso(),
        "kind": "state_changed",
        "from": "starting",
        "to": "running",
        "cause": "spawn",
    }))
    .ok_or("not a state_changed event")?;
    record_session_event_in(&session, &started)?;
    let record = read_session_record_in::<LooseVocabulary>(&session)?.ok_or("no record")?;
    println!("session {} is {}", record.id, record.state.as_str());
    Ok(())
}
