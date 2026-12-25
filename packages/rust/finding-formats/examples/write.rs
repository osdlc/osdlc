//! Write findings as SARIF, for code scanning, and as JUnit XML, for a CI test view.
//!
//! Run with `cargo run -p finding-formats --example write`.

use finding_formats::{Finding, Level, Tool, write_junit, write_sarif};

fn main() {
    let findings = [Finding {
        rule: "no-todo".to_owned(),
        level: Level::Warning,
        message: "TODO without an issue".to_owned(),
        path: Some("src/a b.rs".to_owned()),
        line: Some(3),
        col: Some(5),
        end_line: None,
        fingerprint: None,
    }];
    let tool = Tool::new("no-todo").with_version("1.2.0");
    print!("{}", write_sarif(&findings, &tool));
    print!("{}", write_junit(&findings, &tool));
}
