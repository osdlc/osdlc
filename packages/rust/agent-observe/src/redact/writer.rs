//! The JSONL writer with the redactor in front of it: what a writer of free
//! text (a prompt, a tool's output, an error message) calls in place of
//! [`append_jsonl`].

use std::path::Path;

use serde::Serialize;
use serde_json::{Map, Value};

use super::redactor::{Redactions, Redactor, merge_redactions};
use crate::writer::{AppendOptions, JsonlError, append_jsonl};

/// The log envelope's top-level keys. [`append_redacted_jsonl`] writes them
/// without `redact_json`'s secret-key blanking, but a string value still
/// passes [`Redactor::redact`].
const ENVELOPE_KEYS: [&str; 8] = [
    "v", "ts", "kind", "writer", "session", "run", "subject", "source",
];

/// Redacts `line` with `redactor`, then appends it to `path` as one JSON
/// line, as [`append_jsonl`] does. The envelope's own top-level keys (ids and
/// structure) are written first, as they are, when they hold a string,
/// number, boolean or null; a string passes [`Redactor::redact`], which
/// leaves an id as it is, so the `session` id is not blanked as a
/// secret-named key would be. Every other key and its value pass
/// [`Redactor::redact_json`]. A `line` that is not an object is redacted
/// whole. Returns what was replaced, by rule, so the caller can count or
/// report it; the matched text is never returned.
///
/// The call is synchronous, so lines reach the file in the order of the
/// calls on one thread.
///
/// # Errors
///
/// [`JsonlError`] when `line` cannot be serialised or the directory or file
/// cannot be created or written. The redactor itself never fails.
pub fn append_redacted_jsonl<T: Serialize + ?Sized>(
    path: &Path,
    line: &T,
    redactor: &Redactor,
    options: AppendOptions,
) -> Result<Redactions, JsonlError> {
    let line = serde_json::to_value(line)?;
    let (out, redactions) = redact_line(&line, redactor);
    append_jsonl(path, &out, options)?;
    Ok(redactions)
}

/// `line` redacted for [`append_redacted_jsonl`]: what to write, and what was
/// replaced.
pub(crate) fn redact_line(line: &Value, redactor: &Redactor) -> (Value, Redactions) {
    let Value::Object(fields) = line else {
        let r = redactor.redact_json(line);
        return (r.value, r.redactions);
    };
    // The envelope's keys first, then the redacted rest, in the line's own order within each.
    let mut envelope = Map::new();
    let mut rest = Map::new();
    for (key, value) in fields {
        let kept = ENVELOPE_KEYS.contains(&key.as_str())
            && matches!(
                value,
                Value::Null | Value::String(_) | Value::Number(_) | Value::Bool(_)
            );
        if kept {
            envelope.insert(key.clone(), value.clone());
        } else {
            rest.insert(key.clone(), value.clone());
        }
    }
    let mut redactions = Redactions::new();
    // Free text put in an envelope field (`subject`, `kind`) still passes the text filter.
    for value in envelope.values_mut() {
        if let Value::String(text) = value {
            let r = redactor.redact(text);
            merge_redactions(&mut redactions, &r.redactions);
            *value = Value::String(r.text.into_string());
        }
    }
    let r = redactor.redact_json(&Value::Object(rest));
    merge_redactions(&mut redactions, &r.redactions);
    // A failed pass returns the fail-closed string, not an object: the line
    // then keeps the envelope alone.
    if let Value::Object(redacted) = r.value {
        for (key, value) in redacted {
            envelope.insert(key, value);
        }
    }
    (Value::Object(envelope), redactions)
}
