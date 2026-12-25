//! The SARIF 2.1.0 reader: the subset of `runs[].results[]` a finding needs.
//!
//! The types below declare only the fields read; serde ignores the rest.

use std::collections::{BTreeMap, HashMap};

use serde::Deserialize;
use serde_json::Number;

use crate::Error;
use crate::model::{Fact, Finding, Level, Options, Report};
use crate::path::{Locator, drive_prefix};

/// The rule given to a result that names none.
const DEFAULT_RULE: &str = "sarif";

#[derive(Deserialize)]
struct Document {
    /// Absent or `null` is no runs. The schema allows `null`; a missing `runs`
    /// is tolerated.
    runs: Option<Vec<Run>>,
}

#[derive(Deserialize)]
struct Run {
    tool: Option<Tool>,
    results: Option<Vec<SarifResult>>,
}

#[derive(Deserialize)]
struct Tool {
    driver: Option<Component>,
    extensions: Option<Vec<Component>>,
}

/// The tool's driver or one of its extensions, such as a rule pack.
#[derive(Default, Deserialize)]
struct Component {
    guid: Option<String>,
    rules: Option<Vec<Rule>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Rule {
    id: Option<String>,
    default_configuration: Option<Configuration>,
}

#[derive(Deserialize)]
struct Configuration {
    level: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SarifResult {
    rule_id: Option<String>,
    /// Any number `serde_json` can hold, so one that is no index (the spec's
    /// -1, a float, one too large) costs the result its index and not the
    /// document its findings.
    rule_index: Option<Number>,
    rule: Option<RuleRef>,
    kind: Option<String>,
    level: Option<String>,
    message: Option<Message>,
    locations: Option<Vec<Location>>,
    partial_fingerprints: Option<BTreeMap<String, String>>,
    fingerprints: Option<BTreeMap<String, String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RuleRef {
    id: Option<String>,
    /// Read like `ruleIndex`.
    index: Option<Number>,
    tool_component: Option<ComponentRef>,
}

/// Which component's rules a result's index counts in.
#[derive(Deserialize)]
struct ComponentRef {
    /// A position in `tool.extensions`, read like `ruleIndex`.
    index: Option<Number>,
    guid: Option<String>,
}

#[derive(Deserialize)]
struct Message {
    text: Option<String>,
    markdown: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Location {
    physical_location: Option<Physical>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Physical {
    artifact_location: Option<Artifact>,
    region: Option<Region>,
}

#[derive(Deserialize)]
struct Artifact {
    uri: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Region {
    /// Any number `serde_json` can hold, so one that no line can be costs the
    /// result its line and not the document its findings.
    start_line: Option<Number>,
    /// A `Number` for the same reason as `start_line`.
    start_column: Option<Number>,
    end_line: Option<Number>,
}

/// One component's rule definitions, found by position or by id.
struct Rules<'a> {
    guid: Option<&'a str>,
    list: &'a [Rule],
    /// The first definition of each id.
    by_id: HashMap<&'a str, &'a Rule>,
}

impl<'a> Rules<'a> {
    fn new(component: &'a Component) -> Self {
        let list = component.rules.as_deref().unwrap_or_default();
        let mut by_id = HashMap::new();
        for rule in list {
            if let Some(id) = rule.id.as_deref() {
                by_id.entry(id).or_insert(rule);
            }
        }
        Self {
            guid: component.guid.as_deref(),
            list,
            by_id,
        }
    }
}

/// A run's rule definitions: the driver's, then each extension's.
struct Components<'a> {
    driver: Rules<'a>,
    extensions: Vec<Rules<'a>>,
}

impl<'a> Components<'a> {
    /// The definition at the first of `indexes` that has one in the component
    /// `of` refers to, else the one named `id`: that component's, else the
    /// first in the driver and the extensions.
    ///
    /// An index that names no definition is the same as an absent one: the
    /// next index is tried, then the id.
    fn find(
        &self,
        of: Option<&ComponentRef>,
        indexes: [Option<usize>; 2],
        id: Option<&str>,
    ) -> Option<&'a Rule> {
        let component = self.component(of);
        indexes
            .into_iter()
            .flatten()
            .find_map(|i| component?.list.get(i))
            .or_else(|| {
                let id = id?;
                component
                    .into_iter()
                    .chain(self.all())
                    .find_map(|rules| rules.by_id.get(id).copied())
            })
    }

    /// The component `of` refers to: the extension at its position, else the
    /// component with its guid; the driver when `of` gives neither.
    fn component(&self, of: Option<&ComponentRef>) -> Option<&Rules<'a>> {
        let index = of.and_then(|of| index_of(of.index.as_ref()));
        let guid = of.and_then(|of| of.guid.as_deref());
        if index.is_none() && guid.is_none() {
            return Some(&self.driver);
        }
        index
            .and_then(|index| self.extensions.get(index))
            .or_else(|| guid.and_then(|guid| self.all().find(|rules| rules.guid == Some(guid))))
    }

    fn all(&self) -> impl Iterator<Item = &Rules<'a>> {
        std::iter::once(&self.driver).chain(&self.extensions)
    }
}

pub(crate) fn read_sarif(input: &str, options: &Options) -> Result<Report, Error> {
    let doc: Document = serde_json::from_str(input).map_err(|e| malformed(input, &e))?;

    let locator = Locator::new(options.paths_from.as_deref());
    let mut report = Report::default();
    for run in doc.runs.unwrap_or_default() {
        let (driver, extensions) = run.tool.map_or((None, None), |t| (t.driver, t.extensions));
        let driver = driver.unwrap_or_default();
        let extensions = extensions.unwrap_or_default();
        let rules = Components {
            driver: Rules::new(&driver),
            extensions: extensions.iter().map(Rules::new).collect(),
        };
        for result in run.results.unwrap_or_default() {
            report.findings.push(finding_of(result, &rules, &locator));
        }
    }

    let count = |level| report.findings.iter().filter(|f| f.level == level).count();
    let facts = [
        ("results", report.findings.len()),
        ("results_error", count(Level::Error)),
        ("results_warning", count(Level::Warning)),
        ("results_note", count(Level::Note)),
    ];
    for (name, n) in facts {
        let n = i64::try_from(n).unwrap_or(i64::MAX);
        report.facts.set(name, Fact::Int(n));
    }
    Ok(report)
}

/// The JSON reader's error. It counts columns in bytes, from 0 on an empty line,
/// and repeats the position in its message.
fn malformed(input: &str, error: &serde_json::Error) -> Error {
    let (line, column) = (error.line(), error.column());
    let text = input.split('\n').nth(line.saturating_sub(1));
    let message = error.to_string();
    let position = format!(" at line {line} column {column}");
    Error::Sarif {
        line,
        column: text
            .map_or(column, |text| {
                text.char_indices().take_while(|&(i, _)| i < column).count()
            })
            .max(1),
        message: message
            .strip_suffix(&position)
            .unwrap_or(&message)
            .to_owned(),
    }
}

fn finding_of(result: SarifResult, rules: &Components<'_>, locator: &Locator) -> Finding {
    let (ref_id, ref_index, component) = result
        .rule
        .map_or((None, None, None), |r| (r.id, r.index, r.tool_component));
    // `ruleId` and `rule.id` name the same rule; either is the result's id.
    let id = result.rule_id.or(ref_id);

    // The definition only supplies a level or an id the result leaves out,
    // so a result that gives both never looks it up.
    let definition = if result.level.is_none() || id.is_none() {
        // `ruleIndex` and `rule.index` name the same position; either finds it.
        let indexes = [result.rule_index, ref_index].map(|n| index_of(n.as_ref()));
        rules.find(component.as_ref(), indexes, id.as_deref())
    } else {
        None
    };

    // SARIF 3.27.10: an absent level is "none" for a result that is no failure
    // (a `kind` such as "pass"), else the rule's default, else "warning".
    // "none" means no severity, which the model's lowest level stands for.
    let level = result
        .level
        .as_deref()
        .or(match result.kind.as_deref() {
            None | Some("fail") => None,
            Some(_) => Some("none"),
        })
        .or_else(|| {
            definition
                .and_then(|r| r.default_configuration.as_ref())
                .and_then(|c| c.level.as_deref())
        })
        .map_or(Level::Warning, |word| match word {
            "error" => Level::Error,
            "note" | "none" => Level::Note,
            _ => Level::Warning,
        });

    let rule = id
        .or_else(|| definition.and_then(|r| r.id.clone()))
        .unwrap_or_else(|| DEFAULT_RULE.to_owned());

    let physical = result
        .locations
        .as_deref()
        .and_then(<[Location]>::first)
        .and_then(|l| l.physical_location.as_ref());
    let uri = physical
        .and_then(|p| p.artifact_location.as_ref())
        .and_then(|a| a.uri.as_deref());
    let region = physical.and_then(|p| p.region.as_ref());

    Finding {
        rule,
        level,
        message: result
            .message
            .and_then(|m| m.text.or(m.markdown))
            .unwrap_or_default(),
        path: locator.path(uri.map(path_of)),
        line: line_of(region.and_then(|r| r.start_line.as_ref())),
        col: col_of(region.and_then(|r| r.start_column.as_ref())),
        end_line: line_of(region.and_then(|r| r.end_line.as_ref())),
        fingerprint: [result.partial_fingerprints, result.fingerprints]
            .into_iter()
            .flatten()
            .find_map(|map| map.into_values().next()),
    }
}

/// The path in a `file:` URI: what follows the scheme and an empty or
/// `localhost` host, less the `/` in front of a Windows drive. Any other URI is
/// given back whole.
fn path_of(uri: &str) -> &str {
    let rest = match uri.split_once(':') {
        Some((scheme, rest)) if scheme.eq_ignore_ascii_case("file") && rest.starts_with('/') => {
            rest
        }
        _ => return uri,
    };
    let path = rest.strip_prefix("//").unwrap_or(rest);
    let path = path
        .strip_prefix("localhost")
        .filter(|p| p.starts_with('/'))
        .unwrap_or(path);
    path.strip_prefix('/')
        .filter(|p| drive_prefix(p).is_some() && matches!(p.as_bytes().get(2), None | Some(b'/')))
        .unwrap_or(path)
}

/// A position in a component's rules or in a tool's extensions: none unless the
/// number is written as a non-negative integer, with no fraction or exponent,
/// and fits.
fn index_of(index: Option<&Number>) -> Option<usize> {
    usize::try_from(index?.as_u64()?).ok()
}

/// A region's line as a finding's: none unless the number is written as an
/// integer, with no fraction or exponent, is at least 1, and fits.
fn line_of(line: Option<&Number>) -> Option<u32> {
    Locator::line(u32::try_from(line?.as_u64()?).ok())
}

/// A region's column as a finding's, under the same rules as [`line_of`].
fn col_of(col: Option<&Number>) -> Option<u32> {
    Locator::col(u32::try_from(col?.as_u64()?).ok())
}
