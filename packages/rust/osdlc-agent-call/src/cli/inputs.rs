//! `--input name=value` and `--input name=@file`.

use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use indexmap::IndexMap;
use regex::Regex;
use serde::{Deserialize, Serialize};

use super::UsageError;
use super::contain::resolve;

/// One `--input`: a literal value, or a file whose contents are the value.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InputValue {
    /// The text used in prompt parts.
    pub value: String,
    /// Absolute path, when the input came from `name=@path`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<PathBuf>,
}

/// The inputs by name, in the order given.
pub type Inputs = IndexMap<String, InputValue>;

static NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z0-9_.-]+$").expect("valid"));

/// Reads a file as UTF-8 text, as `readFileSync(path, 'utf8')` does
/// (invalid bytes become U+FFFD).
pub(crate) fn read_text(path: &Path) -> std::io::Result<String> {
    std::fs::read(path).map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
}

/// Parses `--input` arguments. `name=value` is a literal. `name=@path`
/// reads the file (relative to `cwd`) for prompt use and keeps the path for
/// context use.
///
/// # Errors
/// A [`UsageError`] for a malformed argument, an invalid or repeated name,
/// or a file that cannot be read.
pub fn parse_inputs(args: &[String], cwd: &Path) -> Result<Inputs, UsageError> {
    let mut inputs = Inputs::new();
    for arg in args {
        let Some(eq) = arg.find('=').filter(|eq| *eq > 0) else {
            return Err(UsageError::new(format!(
                "--input must look like name=value or name=@file, got \"{arg}\""
            )));
        };
        let name = &arg[..eq];
        if !NAME.is_match(name) {
            return Err(UsageError::new(format!("invalid input name \"{name}\"")));
        }
        if inputs.contains_key(name) {
            return Err(UsageError::new(format!("input \"{name}\" given twice")));
        }
        let rest = &arg[eq + 1..];
        let input = if let Some(file) = rest.strip_prefix('@') {
            let path = resolve(cwd, Path::new(file));
            let value = read_text(&path).map_err(|e| {
                UsageError::new(format!(
                    "input \"{name}\": cannot read {}: {e}",
                    path.display()
                ))
            })?;
            InputValue {
                value,
                path: Some(path),
            }
        } else {
            InputValue {
                value: rest.to_string(),
                path: None,
            }
        };
        inputs.insert(name.to_string(), input);
    }
    Ok(inputs)
}
