//! The SARIF 2.1.0 writer: one run, one result per finding.

use std::collections::HashMap;

use serde::Serialize;

use crate::model::{Finding, Level, Tool};
use crate::path::drive_prefix;

const SCHEMA: &str = "https://json.schemastore.org/sarif-2.1.0.json";

/// The base relative paths are given from, by the name SARIF tools use for
/// the repository root.
const ROOT: &str = "%SRCROOT%";

#[derive(Serialize)]
struct Log<'a> {
    #[serde(rename = "$schema")]
    schema: &'static str,
    version: &'static str,
    runs: [Run<'a>; 1],
}

#[derive(Serialize)]
struct Run<'a> {
    tool: RunTool<'a>,
    results: Vec<SarifResult<'a>>,
}

#[derive(Serialize)]
struct RunTool<'a> {
    driver: Driver<'a>,
}

#[derive(Serialize)]
struct Driver<'a> {
    name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<&'a str>,
    rules: Vec<Rule<'a>>,
}

#[derive(Serialize)]
struct Rule<'a> {
    id: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SarifResult<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    rule_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rule_index: Option<usize>,
    level: Level,
    message: Message<'a>,
    #[serde(skip_serializing_if = "Option::is_none")]
    locations: Option<[Location; 1]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    partial_fingerprints: Option<HashMap<&'a str, &'a str>>,
}

#[derive(Serialize)]
struct Message<'a> {
    text: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Location {
    physical_location: Physical,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Physical {
    artifact_location: Artifact,
    #[serde(skip_serializing_if = "Option::is_none")]
    region: Option<Region>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Artifact {
    uri: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    uri_base_id: Option<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Region {
    start_line: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    start_column: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    end_line: Option<u32>,
}

/// Writes `findings` as a SARIF 2.1.0 log with one run by `tool`, indented and
/// with a final newline.
///
/// - Each rule is listed once in `tool.driver.rules`, in first-seen order. A
///   finding with an empty rule gives a result that names none.
/// - A path is percent-encoded. A relative one is given under `%SRCROOT%`, so
///   it should start at the repository root; an absolute one (`/x`, `C:/x`) is
///   a `file:` URI. A finding with no path gives a result with no location,
///   which GitHub code scanning does not accept.
/// - A column or an end line is written only beside a line, and an end line
///   only when it is not before the line, as SARIF requires.
/// - A fingerprint goes in `partialFingerprints`, named `<tool name>/v1`.
#[must_use]
pub fn write_sarif(findings: &[Finding], tool: &Tool) -> String {
    let fingerprint_name = format!("{}/v1", tool.name);
    let mut rules = Vec::new();
    let mut positions = HashMap::new();
    let results = findings
        .iter()
        .map(|finding| {
            let rule_id = Some(finding.rule.as_str()).filter(|id| !id.is_empty());
            SarifResult {
                rule_id,
                rule_index: rule_id.map(|id| {
                    *positions.entry(id).or_insert_with(|| {
                        rules.push(Rule { id });
                        rules.len() - 1
                    })
                }),
                level: finding.level,
                message: Message {
                    text: &finding.message,
                },
                locations: location(finding).map(|location| [location]),
                partial_fingerprints: finding
                    .fingerprint
                    .as_deref()
                    .map(|value| HashMap::from([(fingerprint_name.as_str(), value)])),
            }
        })
        .collect();
    let log = Log {
        schema: SCHEMA,
        version: "2.1.0",
        runs: [Run {
            tool: RunTool {
                driver: Driver {
                    name: &tool.name,
                    version: tool.version.as_deref(),
                    rules,
                },
            },
            results,
        }],
    };
    let mut text = serde_json::to_string_pretty(&log)
        .expect("a log of strings and integers always serialises");
    text.push('\n');
    text
}

fn location(finding: &Finding) -> Option<Location> {
    let path = finding.path.as_deref().filter(|path| !path.is_empty())?;
    let positive = |n: Option<u32>| n.filter(|&n| n >= 1);
    Some(Location {
        physical_location: Physical {
            artifact_location: artifact(path),
            region: positive(finding.line).map(|line| Region {
                start_line: line,
                start_column: positive(finding.col),
                end_line: finding.end_line.filter(|&end| end >= line),
            }),
        },
    })
}

/// `path` as a URI: relative to the root, or a `file:` one when it is absolute.
/// `C:x`, relative to a drive's own folder, has no URI form, so it is written
/// as a relative path.
fn artifact(path: &str) -> Artifact {
    let drive = drive_prefix(path).filter(|_| path[2..].starts_with('/'));
    if let Some(drive) = drive {
        Artifact {
            uri: format!("file:///{drive}{}", encode(&path[2..])),
            uri_base_id: None,
        }
    } else if path.starts_with('/') {
        Artifact {
            uri: format!("file://{}", encode(path)),
            uri_base_id: None,
        }
    } else {
        Artifact {
            uri: encode(path),
            uri_base_id: Some(ROOT),
        }
    }
}

/// `path` with every byte percent-encoded but `/` and the characters RFC 3986
/// calls unreserved. `:` is encoded too: in the first segment of a relative
/// path it would read as the end of a scheme.
fn encode(path: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(path.len());
    for byte in path.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b'-' | b'.' | b'_' | b'~') {
            out.push(char::from(byte));
        } else {
            out.push('%');
            out.push(char::from(HEX[usize::from(byte >> 4)]));
            out.push(char::from(HEX[usize::from(byte & 0xF)]));
        }
    }
    out
}
