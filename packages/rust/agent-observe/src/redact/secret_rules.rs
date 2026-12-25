//! The secret rules: provider keys and tokens found by their shape.
//!
//! The rules are data, `data/secret-rules.json`, imported from betterleaks by
//! the TypeScript twin's `scripts/import-secret-rules.ts`, which writes the
//! same file for both. This is the engine that runs them, and
//! `src/secret-rules.ts` is the twin's.
//!
//! For each rule: skip it unless one of its keywords is in the text, find
//! every match of its regex, take the part that is the secret, and discard the
//! match when a test says it is none.

use std::sync::{LazyLock, OnceLock};

use aho_corasick::AhoCorasick;
use regex::{Regex, RegexBuilder};
use serde::Deserialize;

use super::redactor::{RedactionRange, SecretRules, SecretRulesError, shannon_entropy};

/// The most memory a compiled rule may take. `every_rule_compiles` checks that
/// each shipped rule fits.
const SIZE_LIMIT: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Of {
    Secret,
    Match,
}

/// A reason to discard a match.
#[derive(Debug, Deserialize)]
#[serde(untagged, rename_all_fields = "camelCase", deny_unknown_fields)]
enum Test {
    EntropyBelow { entropy_below: f64 },
    EntropyAtMost { entropy_at_most: f64 },
    Matches { of: Of, matches: Vec<String> },
    MatchesNone { of: Of, matches_none: Vec<String> },
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Rule {
    id: String,
    regex: String,
    /// Lower case. The rule runs only on a text that holds one of them.
    keywords: Vec<String>,
    /// The capture group that is the secret, 0 for the whole match. `None`: the
    /// first group that is not empty, else the match.
    group: Option<usize>,
    /// A match is no secret when any of these holds.
    #[serde(default)]
    discard: Vec<Test>,
}

#[derive(Debug, Deserialize)]
struct RuleFile {
    /// A secret that matches one of these is a placeholder, whatever the rule.
    placeholders: Vec<String>,
    rules: Vec<Rule>,
}

enum Discard {
    EntropyBelow(f64),
    EntropyAtMost(f64),
    Matches { of: Of, any: Vec<Regex>, want: bool },
}

impl Discard {
    fn new(test: &Test) -> Result<Self, regex::Error> {
        Ok(match test {
            Test::EntropyBelow { entropy_below } => Self::EntropyBelow(*entropy_below),
            Test::EntropyAtMost { entropy_at_most } => Self::EntropyAtMost(*entropy_at_most),
            Test::Matches { of, matches } => Self::Matches {
                of: *of,
                any: compile_all(matches)?,
                want: true,
            },
            Test::MatchesNone { of, matches_none } => Self::Matches {
                of: *of,
                any: compile_all(matches_none)?,
                want: false,
            },
        })
    }

    fn holds(&self, secret: &str, whole: &str) -> bool {
        match self {
            Self::EntropyBelow(least) => shannon_entropy(secret) < *least,
            Self::EntropyAtMost(most) => shannon_entropy(secret) <= *most,
            Self::Matches { of, any, want } => {
                let text = if *of == Of::Secret { secret } else { whole };
                any.iter().any(|re| re.is_match(text)) == *want
            }
        }
    }
}

struct Compiled {
    re: Regex,
    discard: Vec<Discard>,
}

/// A pattern of the file. `{0,500}` and `{1,500}` there are `*` and `+` with a
/// limit for the twin, whose engine backtracks. This one does not, and would
/// keep 500 copies of the state, so they are unlimited here.
fn compile(pattern: &str) -> Result<Regex, regex::Error> {
    let pattern = pattern.replace("{0,500}", "*").replace("{1,500}", "+");
    RegexBuilder::new(&pattern).size_limit(SIZE_LIMIT).build()
}

fn compile_all(patterns: &[String]) -> Result<Vec<Regex>, regex::Error> {
    patterns.iter().map(|p| compile(p)).collect()
}

/// The rules of one file, each compiled the first time its keyword is seen.
struct Finder {
    rules: Vec<(Rule, OnceLock<Result<Compiled, regex::Error>>)>,
    placeholders: Vec<Regex>,
    keywords: AhoCorasick,
    /// The rule of each keyword in `keywords`, by its index there.
    rule_of: Vec<usize>,
}

impl Finder {
    fn new(json: &str) -> Result<Self, SecretRulesError> {
        let file: RuleFile = serde_json::from_str(json)?;
        let (rule_of, words): (Vec<_>, Vec<_>) = file
            .rules
            .iter()
            .enumerate()
            .flat_map(|(i, rule)| rule.keywords.iter().map(move |k| (i, k.as_str())))
            .unzip();
        Ok(Self {
            keywords: AhoCorasick::builder()
                .ascii_case_insensitive(true)
                .build(words)?,
            rule_of,
            placeholders: compile_all(&file.placeholders)?,
            rules: file
                .rules
                .into_iter()
                .map(|rule| (rule, OnceLock::new()))
                .collect(),
        })
    }

    fn compiled(&self, i: usize) -> Result<&Compiled, SecretRulesError> {
        let (rule, slot) = &self.rules[i];
        slot.get_or_init(|| {
            Ok(Compiled {
                re: compile(&rule.regex)?,
                discard: rule
                    .discard
                    .iter()
                    .map(Discard::new)
                    .collect::<Result<_, _>>()?,
            })
        })
        .as_ref()
        .map_err(|e| e.clone().into())
    }

    fn ranges(&self, text: &str) -> Result<Vec<RedactionRange>, SecretRulesError> {
        let mut hit = vec![false; self.rules.len()];
        for m in self.keywords.find_overlapping_iter(text) {
            hit[self.rule_of[m.pattern().as_usize()]] = true;
        }
        let mut out = Vec::new();
        for i in (0..hit.len()).filter(|&i| hit[i]) {
            let rule = &self.rules[i].0;
            let Compiled { re, discard } = self.compiled(i)?;
            for caps in re.captures_iter(text) {
                let whole = &caps[0];
                let secret = match rule.group {
                    Some(group) => caps.get(group),
                    None => caps
                        .iter()
                        .skip(1)
                        .flatten()
                        .find(|m| !m.is_empty())
                        .or_else(|| caps.get(0)),
                };
                let Some(secret) = secret.filter(|m| !m.is_empty()) else {
                    continue;
                };
                let value = secret.as_str();
                let no_secret = discard.iter().any(|test| test.holds(value, whole))
                    || self.placeholders.iter().any(|re| re.is_match(value));
                if !no_secret {
                    out.push(RedactionRange::new(
                        secret.start(),
                        secret.end(),
                        rule.id.as_str(),
                    ));
                }
            }
        }
        Ok(out)
    }
}

static FINDER: LazyLock<Result<Finder, String>> = LazyLock::new(|| {
    Finder::new(include_str!("../../data/secret-rules.json")).map_err(|e| e.to_string())
});

/// The rules this crate ships, which a redactor runs unless
/// [`RedactorOptions::secret_rules`](super::RedactorOptions::secret_rules)
/// gives others.
pub(super) struct ShippedRules;

impl SecretRules for ShippedRules {
    fn ranges(&self, text: &str) -> Result<Vec<RedactionRange>, SecretRulesError> {
        FINDER.as_ref().map_err(Clone::clone)?.ranges(text)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::panic, reason = "tests")]
mod tests {
    use super::*;

    #[test]
    fn every_rule_compiles() {
        let finder = FINDER.as_ref().unwrap();
        assert!(finder.rules.len() > 400);
        for (i, (rule, _)) in finder.rules.iter().enumerate() {
            if let Err(e) = finder.compiled(i) {
                panic!("{}: {e}", rule.id);
            }
            assert!(!rule.keywords.is_empty(), "{} has no keyword", rule.id);
        }
    }

    // The twin writes both copies. A packaged crate has no twin beside it.
    #[test]
    fn the_rules_are_the_twins() {
        let twin = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../ts/observe/src/secret-rules.json");
        if let Ok(twin) = std::fs::read_to_string(twin) {
            assert!(
                twin == include_str!("../../data/secret-rules.json"),
                "the copies differ: run `pnpm --filter @osdlc/observe rules:import <checkout>`"
            );
        }
    }

    #[test]
    fn a_hostile_text_takes_bounded_time() {
        // The dearest patterns, on 100 KiB that nearly match over and over.
        let started = std::time::Instant::now();
        for unit in [
            "curl ",
            " curl -u a:\"",
            " curl -H \"X-Key: ",
            "maptiler.com.a1",
            "aiven=",
            "-ghs_1_",
            "upstash=a",
        ] {
            let text = unit.repeat(100 * 1024 / unit.len());
            ShippedRules.ranges(&text).unwrap();
        }
        assert!(started.elapsed() < std::time::Duration::from_secs(20));
    }
}
