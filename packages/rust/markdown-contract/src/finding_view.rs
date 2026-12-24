//! Views over findings: render a location, format a line, filter by area or id, count
//! levels, and [`ContractError`], an error that carries a document's error findings.
//! The TypeScript package's `finding-view.ts` and `ContractError`. None of them changes
//! a finding.
//!
//! ```
//! use markdown_contract::{FindingStyle, count_by_level, has_errors, load_contract, validate};
//!
//! let contract = load_contract("mcVersion: 2\nkind: contract\nbody:\n  sections:\n    - section: Goal\n")?;
//! let findings = validate("## Notes\n", &contract, "task.md");
//! assert!(has_errors(&findings));
//! assert_eq!(count_by_level(&findings).error, 1);
//! assert_eq!(
//!     findings[0].format(FindingStyle::Line),
//!     "[structure/section-missing]: required section \u{2018}Goal\u{2019} is missing"
//! );
//! # Ok::<(), markdown_contract::DeclarativeError>(())
//! ```

use std::fmt;

use crate::finding::{Finding, FindingLevel};

/// Options for [`Finding::location`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LocationOpts<'a> {
    /// The text for a finding with no position: the whole document. Default `<root>`.
    pub root: &'a str,
    /// Put the finding's `path` first, as `<path>:<line>`.
    pub with_path: bool,
}

impl Default for LocationOpts<'_> {
    fn default() -> Self {
        Self {
            root: "<root>",
            with_path: false,
        }
    }
}

/// The shape of [`Finding::format`]'s line.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum FindingStyle {
    /// `[<id>] (<location>): <message>`, with the location from [`Finding::location`],
    /// so `<root>` for a finding with no position.
    #[default]
    Full,
    /// `[<id>] (line <n>): <message>`, without ` (line <n>)` for a finding with no
    /// position.
    Line,
}

impl Finding {
    /// The location text for the finding:
    ///
    /// - `<path>:<line>` when `opts.with_path` is set and the finding has a `path`
    ///   (just `<path>` when it has no `pos`);
    /// - otherwise `line <n>` when the finding has a `pos`;
    /// - otherwise `opts.root`, meaning the whole document.
    ///
    /// Wrap the result in parentheses for a `(line N)` form.
    pub fn location(&self, opts: LocationOpts<'_>) -> String {
        if opts.with_path && !self.path.is_empty() {
            return match self.pos {
                Some(pos) => format!("{}:{}", self.path, pos.line),
                None => self.path.clone(),
            };
        }
        match self.pos {
            Some(pos) => format!("line {}", pos.line),
            None => opts.root.to_owned(),
        }
    }

    /// The finding as one line of text, in `style`. [`Display`](fmt::Display) gives the
    /// [`FindingStyle::Full`] line.
    pub fn format(&self, style: FindingStyle) -> String {
        match style {
            FindingStyle::Full => format!(
                "[{}] ({}): {}",
                self.id,
                self.location(LocationOpts::default()),
                self.message
            ),
            FindingStyle::Line => match self.pos {
                Some(pos) => format!("[{}] (line {}): {}", self.id, pos.line, self.message),
                None => format!("[{}]: {}", self.id, self.message),
            },
        }
    }
}

impl fmt::Display for Finding {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.format(FindingStyle::Full))
    }
}

/// Which findings [`filter_findings`] keeps. A finding must match every selector that
/// is set; with none set, every finding is kept.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FindingFilter<'a> {
    /// Keep findings in this area: the id is `area` or starts with `area/`, so
    /// `frontmatter` keeps every `frontmatter/*` finding.
    pub area: Option<&'a str>,
    /// Keep findings whose id is one of these.
    pub ids: Option<&'a [&'a str]>,
}

/// The findings `filter` selects, in order.
pub fn filter_findings<'a>(findings: &'a [Finding], filter: FindingFilter<'_>) -> Vec<&'a Finding> {
    findings
        .iter()
        .filter(|f| {
            filter.area.is_none_or(|area| {
                f.id == area
                    || f.id
                        .strip_prefix(area)
                        .is_some_and(|rest| rest.starts_with('/'))
            }) && filter.ids.is_none_or(|ids| ids.contains(&f.id.as_str()))
        })
        .collect()
}

/// Whether any finding is error-level: the test the TypeScript `read()` makes before it
/// throws.
pub fn has_errors(findings: &[Finding]) -> bool {
    findings.iter().any(|f| f.level == FindingLevel::Error)
}

/// How many findings there are of each level: the result of [`count_by_level`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct LevelCounts {
    /// error-level findings
    pub error: usize,
    /// warn-level findings
    pub warn: usize,
    /// report-level findings
    pub report: usize,
}

/// Counts findings by level.
pub fn count_by_level(findings: &[Finding]) -> LevelCounts {
    let mut counts = LevelCounts::default();
    for f in findings {
        match f.level {
            FindingLevel::Error => counts.error += 1,
            FindingLevel::Warn => counts.warn += 1,
            FindingLevel::Report => counts.report += 1,
        }
    }
    counts
}

/// A document that failed its contract, as an error: its error-level findings and a
/// message. The TypeScript `read()` throws its `ContractError` when a document has an
/// error-level finding; this crate has no `read()`, so a caller that wants a `Result`
/// builds one from the findings [`crate::validate`] returns.
///
/// ```
/// use markdown_contract::{ContractError, FindingLevel, load_contract, validate};
///
/// let contract = load_contract("mcVersion: 2\nkind: contract\nbody:\n  sections:\n    - section: Goal\n")?;
/// let errors: Vec<_> = validate("## Notes\n", &contract, "task.md")
///     .into_iter()
///     .filter(|f| f.level == FindingLevel::Error)
///     .collect();
/// let err = ContractError::new(errors);
/// assert_eq!(err.to_string(), "contract validation failed with 1 finding(s)");
/// assert_eq!(err.findings[0].id, "structure/section-missing");
/// # Ok::<(), markdown_contract::DeclarativeError>(())
/// ```
#[derive(Debug, Clone, PartialEq)]
pub struct ContractError {
    /// the document's error-level findings
    pub findings: Vec<Finding>,
    message: String,
}

impl ContractError {
    /// An error over `findings`, with the message
    /// `contract validation failed with <n> finding(s)`.
    pub fn new(findings: Vec<Finding>) -> Self {
        let message = format!(
            "contract validation failed with {} finding(s)",
            findings.len()
        );
        Self { findings, message }
    }

    /// An error over `findings` with its own message.
    pub fn with_message(findings: Vec<Finding>, message: impl Into<String>) -> Self {
        Self {
            findings,
            message: message.into(),
        }
    }
}

impl fmt::Display for ContractError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for ContractError {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::finding::SourcePos;

    // Ported from the TypeScript package's tests/core/finding-view.test.ts and
    // finding.test.ts.

    fn finding(id: &str, level: FindingLevel, path: &str, line: Option<u32>) -> Finding {
        Finding {
            id: id.into(),
            level,
            path: path.into(),
            pos: line.map(SourcePos::line),
            section: None,
            message: "m".into(),
            hint: None,
            fix: None,
        }
    }

    fn pinned() -> Finding {
        Finding {
            message: "missing key".into(),
            ..finding(
                "frontmatter/required",
                FindingLevel::Error,
                "task.md",
                Some(4),
            )
        }
    }

    fn unpinned() -> Finding {
        Finding {
            message: "no Goal section".into(),
            ..finding(
                "structure/section-missing",
                FindingLevel::Error,
                "task.md",
                None,
            )
        }
    }

    #[test]
    fn location_is_a_line_the_root_or_the_path() {
        let opts = LocationOpts::default();
        assert_eq!(pinned().location(opts), "line 4");
        assert_eq!(unpinned().location(opts), "<root>");
        let task = LocationOpts {
            root: "<task>",
            ..opts
        };
        assert_eq!(unpinned().location(task), "<task>");
        let with_path = LocationOpts {
            with_path: true,
            ..opts
        };
        assert_eq!(pinned().location(with_path), "task.md:4");
        assert_eq!(unpinned().location(with_path), "task.md");
        let no_path = Finding {
            path: String::new(),
            ..pinned()
        };
        assert_eq!(no_path.location(with_path), "line 4");
    }

    #[test]
    fn format_gives_the_full_and_the_line_styles() {
        assert_eq!(
            pinned().format(FindingStyle::Full),
            "[frontmatter/required] (line 4): missing key"
        );
        assert_eq!(
            unpinned().to_string(),
            "[structure/section-missing] (<root>): no Goal section"
        );
        assert_eq!(
            pinned().format(FindingStyle::Line),
            "[frontmatter/required] (line 4): missing key"
        );
        assert_eq!(
            unpinned().format(FindingStyle::Line),
            "[structure/section-missing]: no Goal section"
        );
    }

    #[test]
    fn filter_selects_by_area_ids_or_both() {
        let findings = [
            finding("frontmatter/required", FindingLevel::Error, "", None),
            finding("frontmatter", FindingLevel::Error, "", None),
            finding("frontmatterish", FindingLevel::Error, "", None),
            finding("structure/x", FindingLevel::Warn, "", None),
            finding("content/table/cell", FindingLevel::Error, "", None),
        ];
        let ids = |sel: FindingFilter<'_>| -> Vec<&str> {
            filter_findings(&findings, sel)
                .iter()
                .map(|f| f.id.as_str())
                .collect()
        };
        let area = FindingFilter {
            area: Some("frontmatter"),
            ids: None,
        };
        assert_eq!(ids(area), ["frontmatter/required", "frontmatter"]);
        let wanted = ["structure/x", "content/table/cell"];
        let by_id = FindingFilter {
            area: None,
            ids: Some(&wanted),
        };
        assert_eq!(ids(by_id), wanted);
        let both = FindingFilter {
            area: Some("frontmatter"),
            ids: Some(&["frontmatter"]),
        };
        assert_eq!(ids(both), ["frontmatter"]);
        assert_eq!(ids(FindingFilter::default()).len(), findings.len());
    }

    #[test]
    fn levels_are_counted() {
        let findings = [
            finding("a", FindingLevel::Error, "", None),
            finding("b", FindingLevel::Warn, "", None),
            finding("c", FindingLevel::Warn, "", None),
            finding("d", FindingLevel::Report, "", None),
        ];
        assert!(has_errors(&findings));
        assert!(!has_errors(&findings[1..]));
        assert!(!has_errors(&[]));
        assert_eq!(
            count_by_level(&findings),
            LevelCounts {
                error: 1,
                warn: 2,
                report: 1
            }
        );
    }

    #[test]
    fn contract_error_carries_the_findings_and_a_message() {
        let err = ContractError::new(vec![pinned()]);
        assert_eq!(err.findings, [pinned()]);
        assert_eq!(
            err.to_string(),
            "contract validation failed with 1 finding(s)"
        );
        assert_eq!(
            ContractError::with_message(vec![], "boom").to_string(),
            "boom"
        );
        let boxed: Box<dyn std::error::Error> = Box::new(err);
        assert!(boxed.source().is_none());
    }
}
