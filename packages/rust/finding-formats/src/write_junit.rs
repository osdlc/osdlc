//! The JUnit XML writer: one suite, one failed test case per finding.

use std::fmt::Write as _;

use crate::model::{Finding, Level, Tool};

/// Writes `findings` as a JUnit XML report with one suite, named after `tool`,
/// and a final newline.
///
/// JUnit has test cases, not findings, so each finding is a test case that
/// failed, whatever its level: leave out the findings that should not fail a
/// build. The case's `name` is the rule and its `classname` the place
/// (`path:line:col`, as much as the finding has), which keeps two findings of
/// one rule apart. The `<failure>` has the message, the level as its `type`,
/// and the place and message as its text. The end line, the fingerprint and
/// the tool's version have no place in JUnit and are left out.
///
/// A character that XML 1.0 does not allow, such as the escape that starts a
/// terminal colour, is written as U+FFFD.
#[must_use]
pub fn write_junit(findings: &[Finding], tool: &Tool) -> String {
    let mut out = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<testsuites>\n");
    out.push_str("  <testsuite");
    attribute(&mut out, "name", &tool.name);
    let count = findings.len().to_string();
    attribute(&mut out, "tests", &count);
    attribute(&mut out, "failures", &count);
    attribute(&mut out, "errors", "0");
    attribute(&mut out, "skipped", "0");
    out.push_str(">\n");
    for finding in findings {
        case(&mut out, finding);
    }
    out.push_str("  </testsuite>\n</testsuites>\n");
    out
}

fn case(out: &mut String, finding: &Finding) {
    let path = finding.path.as_deref().filter(|path| !path.is_empty());
    let line = finding.line.filter(|&line| line >= 1);
    let place = path.map(|path| {
        let mut place = path.to_owned();
        for n in [line, line.and(finding.col.filter(|&col| col >= 1))]
            .into_iter()
            .flatten()
        {
            // Writing to a `String` does not fail.
            let _ = write!(place, ":{n}");
        }
        place
    });

    out.push_str("    <testcase");
    attribute(out, "name", &finding.rule);
    if let Some(place) = &place {
        attribute(out, "classname", place);
    }
    if let Some(path) = path {
        attribute(out, "file", path);
    }
    if let Some(line) = line {
        attribute(out, "line", &line.to_string());
    }
    out.push_str(">\n      <failure");
    attribute(out, "message", &finding.message);
    attribute(
        out,
        "type",
        match finding.level {
            Level::Note => "note",
            Level::Warning => "warning",
            Level::Error => "error",
        },
    );
    out.push('>');
    if let Some(place) = &place {
        escape(out, place);
        out.push_str(": ");
    }
    escape(out, &finding.message);
    out.push_str("</failure>\n    </testcase>\n");
}

/// Appends ` name="value"`, the value escaped.
fn attribute(out: &mut String, name: &str, value: &str) {
    out.push(' ');
    out.push_str(name);
    out.push_str("=\"");
    escape(out, value);
    out.push('"');
}

/// Appends `text`, escaped for element text and attribute values alike. Tabs
/// and line breaks are character references, because a reader turns a literal
/// one in an attribute into a space, and a carriage return into a line feed
/// anywhere.
fn escape(out: &mut String, text: &str) {
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\t' => out.push_str("&#9;"),
            '\n' => out.push_str("&#10;"),
            '\r' => out.push_str("&#13;"),
            '\0'..='\u{1F}' | '\u{FFFE}' | '\u{FFFF}' => out.push('\u{FFFD}'),
            c => out.push(c),
        }
    }
}
