//! [`fact`]: the question a consumer asks before replacing a hard-coded fact.

use serde_json::{Map, Value};

use crate::knowledge::load_knowledge;
use crate::lookup::{Accept, LookupError, LookupQuery, lookup};

/// The object value of `subject` for `harness` in the shipped file, when the
/// file states it with at least moderate strength and the statement is not
/// disputed; else `None`. Weak and disputed values are never returned:
/// `query.accept` is ignored. A value that is not a JSON object is `None` too.
///
/// # Errors
///
/// As [`lookup`]: a malformed version, or two values that fit equally well.
pub fn fact(
    harness: &str,
    subject: &str,
    query: &LookupQuery,
) -> Result<Option<Map<String, Value>>, LookupError> {
    let query = LookupQuery {
        accept: Accept::default(),
        ..query.clone()
    };
    let found = lookup(load_knowledge(), harness, subject, &query)?;
    Ok(match found {
        Some(found) if !found.disputed => match found.value {
            Value::Object(map) => Some(map),
            _ => None,
        },
        _ => None,
    })
}
