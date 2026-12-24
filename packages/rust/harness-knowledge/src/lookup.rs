//! [`lookup`]: the value a harness has for a subject, from a compiled knowledge file.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::knowledge::{Knowledge, KnowledgeValue, Strength};
use crate::versions::{Versioning, in_range, valid_version};

/// Which weak or disputed values a lookup accepts. Both are refused by default.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Accept {
    /// Accept values the file states weakly.
    pub weak: bool,
    /// Accept values whose study results disagree.
    pub disputed: bool,
}

/// What to match: version, platform, model, and which weak or disputed values
/// to accept. Every field is optional; build one with `Default` and struct
/// update, or with the `with_*` methods.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct LookupQuery {
    /// The harness version, in the harness's own spelling. Without it, the
    /// open-ended value wins.
    pub version: Option<String>,
    /// The platform the caller runs on, such as `macos`.
    pub platform: Option<String>,
    /// The model the caller uses.
    pub model: Option<String>,
    /// Weak and disputed values are left out unless accepted.
    pub accept: Accept,
}

impl LookupQuery {
    /// This query with `version` set.
    #[must_use]
    pub fn with_version(mut self, version: impl Into<String>) -> Self {
        self.version = Some(version.into());
        self
    }

    /// This query with `platform` set.
    #[must_use]
    pub fn with_platform(mut self, platform: impl Into<String>) -> Self {
        self.platform = Some(platform.into());
        self
    }

    /// This query with `model` set.
    #[must_use]
    pub fn with_model(mut self, model: impl Into<String>) -> Self {
        self.model = Some(model.into());
        self
    }

    /// This query with `accept` set.
    #[must_use]
    pub fn with_accept(mut self, accept: Accept) -> Self {
        self.accept = accept;
        self
    }
}

/// A value a lookup found, with its strength, basis link and dispute flag.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Found {
    /// The value.
    pub value: Value,
    /// How strongly the file states it.
    pub strength: Strength,
    /// A permalink to the statement that sets it.
    pub basis: String,
    /// True only for a disputed value, which a lookup returns only when accepted.
    pub disputed: bool,
}

/// Two values fit the query equally well, so the file cannot say which one to
/// use. That is a bug in the source data.
#[derive(Debug, Clone, PartialEq, thiserror::Error)]
#[error(
    "{harness} {subject}: {count} values fit equally well: {bases}",
    count = candidates.len(),
    bases = candidates.iter().map(|c| c.basis.as_str()).collect::<Vec<_>>().join(", ")
)]
pub struct AmbiguousValue {
    /// The harness asked about.
    pub harness: String,
    /// The subject asked about.
    pub subject: String,
    /// The values that tie, in file order.
    pub candidates: Vec<KnowledgeValue>,
}

/// Why a lookup gave no answer.
#[derive(Debug, Clone, PartialEq, thiserror::Error)]
#[non_exhaustive]
pub enum LookupError {
    /// The query's version is not spelled the way the harness's versioning says.
    #[error("{harness}: \"{version}\" is not a {versioning} version")]
    InvalidVersion {
        /// The harness asked about.
        harness: String,
        /// The version as given.
        version: String,
        /// The harness's versioning.
        versioning: Versioning,
    },
    /// Two values fit equally well.
    #[error(transparent)]
    Ambiguous(#[from] AmbiguousValue),
}

impl LookupError {
    /// The error kind the conformance suite names: `invalid_version` or
    /// `ambiguous_value`.
    pub fn kind(&self) -> &'static str {
        match self {
            LookupError::InvalidVersion { .. } => "invalid_version",
            LookupError::Ambiguous(_) => "ambiguous_value",
        }
    }
}

/// How narrow a scope is: a platform list and a model each count one.
fn specificity(v: &KnowledgeValue) -> u8 {
    u8::from(!v.scope.platform.is_empty()) + u8::from(v.scope.model.is_some())
}

/// The value for `harness` and `subject` that fits `query`, or `None`.
///
/// - Version: `since` is inclusive and `until` exclusive. Semver compares by
///   precedence, dates as strings. With no version, only values with no
///   `until` count. A value with no version limit fits every version.
/// - A version is checked against the harness's versioning. For a harness
///   with `unknown` versioning, or one the file does not list, any version is
///   accepted and fits every value, one with an `until` included.
/// - Platform and model: an empty platform list or no model fits any query. A
///   listed platform or a model does not fit a query that names another. A
///   value narrow on a dimension the query leaves out fits, but loses to one
///   broad on it; candidates are ranked by how many omitted dimensions they
///   narrow first, then by how narrow the supplied dimensions are.
/// - Among those, the narrowest scope wins; a disputed value loses to an
///   undisputed one of the same narrowness.
/// - Weak and disputed values are skipped unless `query.accept` allows them.
///
/// # Errors
///
/// [`LookupError::InvalidVersion`] for a malformed version, and
/// [`LookupError::Ambiguous`] when two equally narrow values fit.
pub fn lookup(
    knowledge: &Knowledge,
    harness: &str,
    subject: &str,
    query: &LookupQuery,
) -> Result<Option<Found>, LookupError> {
    let versioning = knowledge
        .harnesses
        .get(harness)
        .map_or(Versioning::Unknown, |h| h.versioning);
    if let Some(version) = &query.version
        && versioning != Versioning::Unknown
        && !valid_version(version, versioning)
    {
        return Err(LookupError::InvalidVersion {
            harness: harness.to_owned(),
            version: version.clone(),
            versioning,
        });
    }
    let fits_version = |v: &KnowledgeValue| match &query.version {
        None => v.scope.until.is_none(),
        Some(_) if versioning == Versioning::Unknown => true,
        Some(version) => in_range(
            version,
            v.scope.since.as_deref(),
            v.scope.until.as_deref(),
            versioning,
        ),
    };
    let fits_scope = |v: &KnowledgeValue| {
        (v.scope.platform.is_empty()
            || query
                .platform
                .as_ref()
                .is_none_or(|p| v.scope.platform.contains(p)))
            && (v.scope.model.is_none() || query.model.is_none() || v.scope.model == query.model)
    };
    let candidates: Vec<&KnowledgeValue> = knowledge
        .values
        .iter()
        .filter(|v| v.harness == harness && v.subject == subject)
        .filter(|v| v.strength != Strength::Weak || query.accept.weak)
        .filter(|v| !v.disputed || query.accept.disputed)
        .filter(|v| fits_version(v))
        .filter(|v| fits_scope(v))
        .collect();
    if candidates.is_empty() {
        return Ok(None);
    }

    let narrow_on_omitted = |v: &KnowledgeValue| -> u8 {
        u8::from(query.platform.is_none() && !v.scope.platform.is_empty())
            + u8::from(query.model.is_none() && v.scope.model.is_some())
    };
    let fewest = candidates.iter().map(|v| narrow_on_omitted(v)).min();
    let candidates: Vec<&KnowledgeValue> = candidates
        .into_iter()
        .filter(|v| Some(narrow_on_omitted(v)) == fewest)
        .collect();

    let best = candidates.iter().map(|v| specificity(v)).max();
    let mut top: Vec<&KnowledgeValue> = candidates
        .into_iter()
        .filter(|v| Some(specificity(v)) == best)
        .collect();
    if top.iter().any(|v| !v.disputed) {
        top.retain(|v| !v.disputed);
    }
    if top.len() > 1 {
        return Err(AmbiguousValue {
            harness: harness.to_owned(),
            subject: subject.to_owned(),
            candidates: top.into_iter().cloned().collect(),
        }
        .into());
    }
    Ok(top.first().map(|v| Found {
        value: v.value.clone(),
        strength: v.strength,
        basis: v.basis.clone(),
        disputed: v.disputed,
    }))
}
