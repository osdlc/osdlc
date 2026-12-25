//! The shape of `harness-knowledge.json`, and the copy this crate ships.

use std::collections::BTreeMap;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::versions::Versioning;

/// The compiled knowledge file this crate ships, as text: the same values
/// `@osdlc/harness-knowledge` ships as `data/harness-knowledge.json`. The
/// commit its links name can be another one.
///
/// The crate keeps its own copy under `data/`, because a published crate
/// cannot read outside its folder. A test checks that the copy holds what
/// the TypeScript package's build compiles; see the README.
pub const KNOWLEDGE_JSON: &str = include_str!("../data/harness-knowledge.json");

/// The JSON Schema of [`KNOWLEDGE_JSON`], as text: the TypeScript package's
/// `data/harness-knowledge.schema.json`.
pub const SCHEMA_JSON: &str = include_str!("../data/harness-knowledge.schema.json");

/// The version range, platforms and model a value holds for.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct Scope {
    /// The first version the value holds for, inclusive; `None` for no limit.
    pub since: Option<String>,
    /// The first version the value no longer holds for, exclusive; `None` for no limit.
    pub until: Option<String>,
    /// The platforms the value holds on; empty for every platform.
    pub platform: Vec<String>,
    /// The model the value holds for; `None` for every model.
    pub model: Option<String>,
}

/// How strongly the corpus states a value. It follows the best evidence for the
/// value, and can be lower, as when other evidence disputes it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Strength {
    /// Rests on a run, the source or help text.
    Strong,
    /// Rests on documentation or a changelog, or on stronger evidence taken a
    /// step down.
    Moderate,
    /// Rests on an issue, a third-party page or an inference, or on better
    /// evidence taken down. [`crate::lookup`] skips it unless accepted.
    Weak,
}

impl Strength {
    /// The spelling the file uses: `strong`, `moderate` or `weak`.
    pub fn as_str(self) -> &'static str {
        match self {
            Strength::Strong => "strong",
            Strength::Moderate => "moderate",
            Strength::Weak => "weak",
        }
    }
}

fn is_false(b: &bool) -> bool {
    !*b
}

/// One value: what `harness` has for `subject`, in `scope`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct KnowledgeValue {
    /// The harness slug, such as `claude-code`.
    pub harness: String,
    /// The subject slug, such as `cli/binary`.
    pub subject: String,
    /// The value. Its shape is the subject's `valueSchema`.
    pub value: Value,
    /// Where the value holds.
    pub scope: Scope,
    /// How strongly it is stated.
    pub strength: Strength,
    /// A permalink to the statement at the corpus commit.
    pub basis: String,
    /// True when study results disagree. The file writes the key only when true.
    #[serde(default, skip_serializing_if = "is_false")]
    pub disputed: bool,
}

/// Whether a harness entry names a harness or a standard several harnesses share.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HarnessKind {
    /// A coding-agent harness.
    #[default]
    Harness,
    /// A standard, such as Agent Skills.
    Standard,
}

/// A harness the file knows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HarnessInfo {
    /// Its display name.
    pub title: String,
    /// A harness or a standard.
    #[serde(default)]
    pub kind: HarnessKind,
    /// How its versions are spelled.
    pub versioning: Versioning,
    /// Its command-line program, when it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cli: Option<String>,
}

/// A subject the file knows: what a value is about.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubjectInfo {
    /// Its display name.
    pub title: String,
    /// The group it belongs to, such as `cli`.
    pub category: String,
    /// True when a value can depend on the model. The file writes the key only when true.
    #[serde(default, skip_serializing_if = "is_false")]
    pub model_dependent: bool,
    /// The JSON Schema of the subject's values.
    pub value_schema: Map<String, Value>,
}

/// Where the corpus the file was compiled from lives.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Corpus {
    /// The GitHub repository, `owner/name`.
    pub repo: String,
    /// The corpus folder in that repository.
    pub path: String,
    /// The commit every `basis` link names.
    pub commit: String,
}

/// The shape of `harness-knowledge.json`. Its JSON Schema is [`SCHEMA_JSON`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Knowledge {
    /// The file format version, `1`.
    pub schema: u32,
    /// Where the values come from.
    pub corpus: Corpus,
    /// The harnesses, by slug.
    pub harnesses: BTreeMap<String, HarnessInfo>,
    /// The subjects, by slug.
    pub subjects: BTreeMap<String, SubjectInfo>,
    /// Every value, in the file's order.
    pub values: Vec<KnowledgeValue>,
}

impl Knowledge {
    /// Parses a knowledge file, such as one a caller compiled from the corpus.
    ///
    /// Only the shape is checked: keys it does not know are ignored, and a
    /// `schema` other than `1` is accepted. [`SCHEMA_JSON`] is stricter.
    ///
    /// # Errors
    ///
    /// When `text` is not JSON of this shape.
    pub fn from_json(text: &str) -> Result<Self, serde_json::Error> {
        serde_json::from_str(text)
    }

    /// The start every `basis` link shares: the repository, commit and
    /// corpus folder, ending in `/`.
    pub fn basis_prefix(&self) -> String {
        format!(
            "https://github.com/{}/blob/{}/{}/",
            self.corpus.repo, self.corpus.commit, self.corpus.path
        )
    }
}

/// The knowledge file this crate ships, parsed once.
///
/// # Panics
///
/// Never in a released crate: the shipped file is checked by this crate's
/// tests. It panics only if [`KNOWLEDGE_JSON`] is not a knowledge file.
pub fn load_knowledge() -> &'static Knowledge {
    static KNOWLEDGE: OnceLock<Knowledge> = OnceLock::new();
    KNOWLEDGE.get_or_init(|| {
        Knowledge::from_json(KNOWLEDGE_JSON).expect("the shipped harness-knowledge.json parses")
    })
}
