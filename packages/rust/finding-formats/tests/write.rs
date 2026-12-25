//! The writers through the public surface, and back through the readers.

use finding_formats::{
    Fact, Finding, Format, Level, Options, Tool, read, write_junit, write_sarif,
};
use serde_json::{Value, json};

fn finding(rule: &str, message: &str) -> Finding {
    Finding {
        rule: rule.to_owned(),
        level: Level::Error,
        message: message.to_owned(),
        path: None,
        line: None,
        col: None,
        end_line: None,
        fingerprint: None,
    }
}

fn at(path: &str) -> Finding {
    Finding {
        path: Some(path.to_owned()),
        ..finding("r", "m")
    }
}

/// Findings that between them have every field, and none of the optional ones.
fn findings() -> Vec<Finding> {
    vec![
        Finding {
            level: Level::Warning,
            line: Some(3),
            col: Some(7),
            end_line: Some(5),
            fingerprint: Some("abc".to_owned()),
            ..at("src/a.rs")
        },
        Finding {
            rule: "other".to_owned(),
            level: Level::Note,
            ..at("/repo/b.rs")
        },
        Finding {
            line: Some(1),
            ..at("C:/src/c.rs")
        },
        finding("r", "no place"),
    ]
}

fn sarif(findings: &[Finding]) -> Value {
    serde_json::from_str(&write_sarif(findings, &Tool::new("t"))).unwrap()
}

/// The first result's `physicalLocation`.
fn place(finding: Finding) -> Value {
    sarif(&[finding])["runs"][0]["results"][0]["locations"][0]["physicalLocation"].clone()
}

#[test]
fn sarif_reads_back_as_the_same_findings() {
    let findings = findings();
    let text = write_sarif(&findings, &Tool::new("t"));
    let report = read(Format::Sarif, &text, &Options::default()).unwrap();
    assert_eq!(report.findings, findings);
}

#[test]
fn sarif_document() {
    let text = write_sarif(&findings()[..1], &Tool::new("lint").with_version("1.2.0"));
    assert!(text.ends_with("}\n"));
    assert_eq!(
        serde_json::from_str::<Value>(&text).unwrap(),
        json!({
            "$schema": "https://json.schemastore.org/sarif-2.1.0.json",
            "version": "2.1.0",
            "runs": [{
                "tool": {"driver": {"name": "lint", "version": "1.2.0", "rules": [{"id": "r"}]}},
                "results": [{
                    "ruleId": "r",
                    "ruleIndex": 0,
                    "level": "warning",
                    "message": {"text": "m"},
                    "locations": [{"physicalLocation": {
                        "artifactLocation": {"uri": "src/a.rs", "uriBaseId": "%SRCROOT%"},
                        "region": {"startLine": 3, "startColumn": 7, "endLine": 5}
                    }}],
                    "partialFingerprints": {"lint/v1": "abc"}
                }]
            }]
        })
    );
}

#[test]
fn sarif_lists_each_rule_once_and_points_at_it() {
    let doc = sarif(&[
        finding("b", ""),
        finding("a", ""),
        finding("b", ""),
        finding("", ""),
    ]);
    let run = &doc["runs"][0];
    assert_eq!(
        run["tool"]["driver"],
        json!({"name": "t", "rules": [{"id": "b"}, {"id": "a"}]})
    );
    let indexes: Vec<_> = run["results"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| (r["ruleId"].as_str(), r["ruleIndex"].as_u64()))
        .collect();
    assert_eq!(
        indexes,
        [
            (Some("b"), Some(0)),
            (Some("a"), Some(1)),
            (Some("b"), Some(0)),
            (None, None),
        ]
    );
}

#[test]
fn sarif_paths_are_uris() {
    for (path, uri, base) in [
        ("src/a b.rs", "src/a%20b.rs", true),
        ("100%#?.rs", "100%25%23%3F.rs", true),
        ("é/[id].ts", "%C3%A9/%5Bid%5D.ts", true),
        // Without the encoding, `a` and `C` would be URI schemes.
        ("a:b.rs", "a%3Ab.rs", true),
        ("C:a.rs", "C%3Aa.rs", true),
        ("../a.rs", "../a.rs", true),
        ("/repo/a b.rs", "file:///repo/a%20b.rs", false),
        ("C:/x y/a.rs", "file:///C:/x%20y/a.rs", false),
        ("C:", "C%3A", true),
    ] {
        let artifact = place(at(path))["artifactLocation"].clone();
        assert_eq!(artifact["uri"], uri, "{path}");
        assert_eq!(artifact["uriBaseId"] == "%SRCROOT%", base, "{path}");
    }
    let result = sarif(&[at("")])["runs"][0]["results"][0].clone();
    assert_eq!(result.get("locations"), None, "an empty path is no path");
}

#[test]
fn sarif_region_is_only_what_sarif_allows() {
    let region = |line, col, end_line| {
        place(Finding {
            line,
            col,
            end_line,
            ..at("a.rs")
        })
        .get("region")
        .cloned()
    };
    assert_eq!(region(None, Some(2), Some(3)), None, "no line, no region");
    assert_eq!(region(Some(0), Some(2), None), None, "lines are 1-based");
    assert_eq!(
        region(Some(4), Some(0), Some(3)),
        Some(json!({"startLine": 4})),
        "no column 0, and no end before the start"
    );
    assert_eq!(
        region(Some(4), None, Some(4)),
        Some(json!({"startLine": 4, "endLine": 4}))
    );
}

#[test]
fn junit_document() {
    let findings = [
        Finding {
            level: Level::Warning,
            line: Some(3),
            col: Some(7),
            ..at("src/a.rs")
        },
        finding("r", "no place"),
    ];
    assert_eq!(
        write_junit(&findings, &Tool::new("lint").with_version("1.2.0")),
        r#"<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="lint" tests="2" failures="2" errors="0" skipped="0">
    <testcase name="r" classname="src/a.rs:3:7" file="src/a.rs" line="3">
      <failure message="m" type="warning">src/a.rs:3:7: m</failure>
    </testcase>
    <testcase name="r">
      <failure message="no place" type="error">no place</failure>
    </testcase>
  </testsuite>
</testsuites>
"#
    );
}

#[test]
fn junit_reads_back_with_the_same_messages_and_places() {
    let mut findings = findings();
    let awkward = "a <b> & \"c\" 'd' ]]> \t tab\r\nnew line é 𝄞";
    findings.push(Finding {
        path: Some("src/<&\">.rs".to_owned()),
        ..finding("a<b", awkward)
    });
    let text = write_junit(&findings, &Tool::new("<t&\">"));
    let report = read(Format::Junit, &text, &Options::default()).unwrap();
    let parts = |findings: &[Finding]| -> Vec<_> {
        findings
            .iter()
            .map(|f| (f.message.clone(), f.path.clone(), f.line))
            .collect()
    };
    assert_eq!(parts(&report.findings), parts(&findings));
    let count = Fact::Int(5);
    assert_eq!(report.facts.get("tests"), Some(&count));
    assert_eq!(report.facts.get("failures"), Some(&count));
}

#[test]
fn junit_replaces_what_xml_does_not_allow() {
    let text = write_junit(
        &[finding("r", "\u{1b}[31mred\u{0}\u{FFFF}")],
        &Tool::new("t"),
    );
    let report = read(Format::Junit, &text, &Options::default()).unwrap();
    assert_eq!(
        report.findings[0].message,
        "\u{FFFD}[31mred\u{FFFD}\u{FFFD}"
    );
}

#[test]
fn no_findings_is_a_valid_empty_report() {
    let tool = Tool::new("t");
    let report = read(Format::Sarif, &write_sarif(&[], &tool), &Options::default()).unwrap();
    assert_eq!(report.facts.get("results"), Some(&Fact::Int(0)));
    let report = read(Format::Junit, &write_junit(&[], &tool), &Options::default()).unwrap();
    assert_eq!(report.facts.get("tests"), Some(&Fact::Int(0)));
}
