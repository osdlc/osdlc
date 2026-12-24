//! The log redactor: a deterministic, always-on filter for text and parsed
//! JSON before a log writer puts it on disk.
//!
//! The passes, the merge rule and failing closed follow the TypeScript twin
//! (decision D-09 there), with one pass left to the caller: the provider-key
//! rule set. The twin runs secretlint's recommended preset first; which rule
//! set this crate will ship (gitleaks' rules or a secretlint port) is not
//! decided, so a redactor here runs a rule set only when one is given through
//! [`SecretRules`]. Without one, [`Redactor::has_secret_rules`] is `false`
//! and the other passes still run.

use std::fmt;
use std::sync::LazyLock;

use regex::{Captures, Match, Regex};
use serde::{Serialize, Serializer};
use serde_json::{Map, Value};

use super::pattern::redact_pattern_problem;
use crate::js::{self, WS};

/// Text that has passed [`Redactor::redact`]. Only the redactor makes one,
/// so a field typed `Redacted` refuses a plain string at compile time: the
/// TypeScript twin's branded `Redacted`.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Redacted(String);

impl Redacted {
    /// The text.
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// The text, owned.
    pub fn into_string(self) -> String {
        self.0
    }
}

impl AsRef<str> for Redacted {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for Redacted {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl Serialize for Redacted {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.0)
    }
}

/// How many matches each rule replaced, by rule id, in the order the rules
/// were first counted: a rule-set id, a built-in rule id (the README lists
/// them), `env:<NAME>` for an environment value, `custom:<id>` for an extra
/// pattern, or `redactor-error` when a pass failed and the whole text was
/// replaced. Serialises as a JSON object.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Redactions(Vec<(String, usize)>);

impl Redactions {
    /// No replacements.
    pub fn new() -> Self {
        Self::default()
    }

    /// How many matches `rule` replaced.
    pub fn get(&self, rule: &str) -> usize {
        self.0
            .iter()
            .find(|(r, _)| r == rule)
            .map_or(0, |(_, n)| *n)
    }

    /// Adds `n` replacements by `rule`.
    pub fn add(&mut self, rule: &str, n: usize) {
        match self.0.iter_mut().find(|(r, _)| r == rule) {
            Some(slot) => slot.1 += n,
            None => self.0.push((rule.to_string(), n)),
        }
    }

    /// Whether nothing was replaced.
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Each rule and its count, in first-counted order.
    pub fn iter(&self) -> impl Iterator<Item = (&str, usize)> {
        self.0.iter().map(|(r, n)| (r.as_str(), *n))
    }
}

impl Serialize for Redactions {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_map(self.0.iter().map(|(r, n)| (r, n)))
    }
}

/// Adds the per-rule counts in `from` into `into`, for a caller that redacts
/// several values into one line.
pub fn merge_redactions(into: &mut Redactions, from: &Redactions) {
    for (rule, n) in from.iter() {
        into.add(rule, n);
    }
}

/// `[start, end)` over the original text, in UTF-8 bytes, with the id of the
/// rule that matched. The TypeScript twin counts UTF-16 code units.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct RedactionRange {
    /// The first byte.
    pub start: usize,
    /// One past the last byte.
    pub end: usize,
    /// The rule's id.
    pub rule: String,
}

impl RedactionRange {
    /// A range.
    pub fn new(start: usize, end: usize, rule: impl Into<String>) -> Self {
        Self {
            start,
            end,
            rule: rule.into(),
        }
    }
}

/// A rule set's error: the pass failed, and the redactor fails closed.
pub type SecretRulesError = Box<dyn std::error::Error + Send + Sync>;

/// The secret-rule pass: provider keys, tokens and other shapes a rule set
/// knows, found in a text. The analogue of the TypeScript twin's `lint`
/// option, which stands in for secretlint there. This crate ships no rule
/// set yet; see the crate README.
///
/// Return each match as a [`RedactionRange`] over `text` in UTF-8 bytes,
/// with the id to report (`[REDACTED:<id>]`). An offset past the end of the
/// text reads as the end, as a JavaScript slice reads it. A range that starts
/// after it ends, or an offset inside a character, fails the text closed, as
/// an error does.
pub trait SecretRules: Send + Sync {
    /// The matches in `text`.
    ///
    /// # Errors
    ///
    /// Any error: the redactor then replaces the whole text with
    /// `[REDACTED:redactor-error]`.
    fn ranges(&self, text: &str) -> Result<Vec<RedactionRange>, SecretRulesError>;
}

impl<F> SecretRules for F
where
    F: Fn(&str) -> Result<Vec<RedactionRange>, SecretRulesError> + Send + Sync,
{
    fn ranges(&self, text: &str) -> Result<Vec<RedactionRange>, SecretRulesError> {
        self(text)
    }
}

/// An extra pattern for [`RedactorOptions::extra_pattern`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtraPattern {
    /// Reported as `custom:<id>`.
    pub id: String,
    /// The pattern, in the `regex` crate's syntax.
    pub regex: String,
}

/// What [`Redactor::new`] scrubs beyond its built-in rules.
#[derive(Default)]
#[non_exhaustive]
pub struct RedactorOptions {
    /// Environment whose secret-named values are scrubbed, as name and value
    /// pairs. `None` reads this process's environment.
    pub env: Option<Vec<(String, String)>>,
    /// Extra env var NAMES whose values are scrubbed, whatever they are called.
    pub env_names: Vec<String>,
    /// Extra patterns, reported as `custom:<id>`. Obviously catastrophic
    /// shapes are rejected at creation; see [`redact_pattern_problem`].
    pub extra_patterns: Vec<ExtraPattern>,
    /// The secret-rule pass. `None`: no rule set runs.
    pub secret_rules: Option<Box<dyn SecretRules>>,
}

impl fmt::Debug for RedactorOptions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RedactorOptions")
            .field("env", &self.env.as_ref().map(|e| e.len()))
            .field("env_names", &self.env_names)
            .field("extra_patterns", &self.extra_patterns)
            .field("secret_rules", &self.secret_rules.is_some())
            .finish()
    }
}

impl RedactorOptions {
    /// Reads secret-named values from `env` instead of this process's environment.
    #[must_use]
    pub fn env<I, K, V>(mut self, env: I) -> Self
    where
        I: IntoIterator<Item = (K, V)>,
        K: Into<String>,
        V: Into<String>,
    {
        self.env = Some(env.into_iter().map(|(k, v)| (k.into(), v.into())).collect());
        self
    }

    /// Also scrubs the value of the variable `name`.
    #[must_use]
    pub fn env_name(mut self, name: impl Into<String>) -> Self {
        self.env_names.push(name.into());
        self
    }

    /// Adds an extra pattern, reported as `custom:<id>`.
    #[must_use]
    pub fn extra_pattern(mut self, id: impl Into<String>, regex: impl Into<String>) -> Self {
        self.extra_patterns.push(ExtraPattern {
            id: id.into(),
            regex: regex.into(),
        });
        self
    }

    /// Runs `rules` as the secret-rule pass.
    #[must_use]
    pub fn secret_rules(mut self, rules: impl SecretRules + 'static) -> Self {
        self.secret_rules = Some(Box::new(rules));
        self
    }
}

/// A redactor could not be built.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum RedactorError {
    /// An extra pattern does not compile or risks catastrophic backtracking.
    #[error("invalid redaction pattern '{id}': {problem}")]
    InvalidPattern {
        /// The pattern's id.
        id: String,
        /// What is wrong with it.
        problem: String,
    },
}

/// What [`Redactor::redact`] returns.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RedactedText {
    /// The text with each secret replaced.
    pub text: Redacted,
    /// What was replaced, by rule.
    pub redactions: Redactions,
}

/// What [`Redactor::redact_json`] returns.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RedactedJson {
    /// The value with each secret replaced.
    pub value: Value,
    /// What was replaced, by rule.
    pub redactions: Redactions,
}

/// Name segments (split on `_`/`-`) that mark an env var as secret.
const ENV_SECRET_SEGMENTS: [&str; 10] = [
    "KEY",
    "TOKEN",
    "SECRET",
    "PASSWORD",
    "PASSWD",
    "PASS",
    "CREDENTIAL",
    "CREDENTIALS",
    "AUTH",
    "PRIVATE",
];
/// Names that look secret but hold a path or socket, not a secret.
const ENV_DENY_NAMES: [&str; 2] = ["SSH_AUTH_SOCK", "GPG_AGENT_INFO"];
const ENV_DENY_TAILS: [&str; 4] = ["PATH", "FILE", "SOCK", "DIR"];
const MAX_JSON_DEPTH: usize = 64;
/// In UTF-16 code units, as the TypeScript twin counts.
const ENV_MIN_LENGTH: usize = 8;
const FAILED_CLOSED: &str = "[REDACTED:redactor-error]";
const ENTROPY_MIN: f64 = 4.0;
/// The shortest value, in UTF-16 code units, that is a secret when no quote closes it.
const MIN_OPEN: usize = 6;
/// An unterminated PEM block is redacted to its end, up to this many UTF-16 code units.
const PEM_OPEN_CAP: usize = 16384;

fn compile(pattern: &str) -> Regex {
    #[allow(clippy::expect_used, reason = "a fixed pattern, checked by the tests")]
    Regex::new(pattern).expect("a built-in redaction pattern compiles")
}

/// What a group rule checks on its value, beyond matching.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Check {
    None,
    /// At least [`MIN_OPEN`] UTF-16 code units. The `regex` crate counts a
    /// character outside the BMP once where JavaScript counts it twice, so
    /// the pattern asks for half as many characters and this for the rest.
    Length,
    /// [`Check::Length`], and the first `assigned-secret` rule's check.
    AssignedBare,
    /// [`Check::Length`], and the second `assigned-secret` rule's check.
    AssignedLine,
    /// Shannon entropy of at least [`ENTROPY_MIN`].
    Entropy,
}

/// Trailing characters trimmed off a value.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Trim {
    None,
    /// `\\+$`
    Backslash,
    /// `[,;)}\]\\]+$`
    Punctuation,
    /// `\s+$`
    Space,
}

/// A regex whose group `v1` is the secret; the rest of the match is kept as
/// context.
struct GroupRule {
    id: &'static str,
    key: Option<KeyPattern>,
    re: Regex,
    value: usize,
    trim: Trim,
    check: Check,
}

/// A pattern that ends where the secret starts. Its groups `slashes` and
/// `quote` are the quote that opens the value, with the backslashes in front
/// of it when the text is JSON inside a string (`\"`); unset when the value
/// has none. A scan finds the end, since a value may hold quotes of its own.
struct ScanRule {
    id: &'static str,
    key: KeyPattern,
    slashes: Option<usize>,
    quote: Option<usize>,
    /// Where a value that no quote opens ends; `None` when a quote must.
    header_end: Option<fn(&str, usize) -> usize>,
    /// The shortest value, in UTF-16 code units, that is a secret when a
    /// quote closes it.
    min: usize,
}

/// The start of a rule's pattern, up to its value, for a rule whose key has a
/// lookaround in the twin. The `regex` crate has none, so named groups `tok`
/// and `pass` stand for `token(?!izer)` and `(?<![A-Za-z])pass`, and
/// [`KeyPattern::next`] checks them. A key is found and checked before its
/// value is read: a value can run to the end of the text, and reading it for
/// each key that is then refused takes quadratic time. A [`ScanRule`]'s
/// pattern is a key pattern alone.
struct KeyPattern {
    re: Regex,
    tok: Option<usize>,
    pass: Option<usize>,
}

fn group_index(re: &Regex, name: &str) -> Option<usize> {
    re.capture_names().position(|n| n == Some(name))
}

impl KeyPattern {
    fn new(pattern: &str) -> Self {
        let re = compile(pattern);
        Self {
            tok: group_index(&re, "tok"),
            pass: group_index(&re, "pass"),
            re,
        }
    }

    /// The first key at or after `pos` that passes its lookarounds.
    fn next<'t>(&self, text: &'t str, mut pos: usize) -> Option<Captures<'t>> {
        while pos <= text.len() {
            let caps = self.re.captures_at(text, pos)?;
            let start = caps.get(0)?.start();
            let tokenizer = self.tok.and_then(|i| caps.get(i)).is_some_and(|t| {
                text[t.end()..]
                    .get(..4)
                    .is_some_and(|next| next.eq_ignore_ascii_case("izer"))
            });
            let in_word = self.pass.and_then(|i| caps.get(i)).is_some_and(|p| {
                text[..p.start()]
                    .chars()
                    .next_back()
                    .is_some_and(|c| c.is_ascii_alphabetic())
            });
            if !tokenizer && !in_word {
                return Some(caps);
            }
            pos = start + char_len_at(text, start);
        }
        None
    }
}

impl GroupRule {
    fn new(id: &'static str, pattern: &str, trim: Trim, check: Check) -> Self {
        let re = compile(pattern);
        Self {
            id,
            key: None,
            value: group_index(&re, "v1").unwrap_or(0),
            trim,
            check,
            re,
        }
    }

    /// A rule whose pattern is `key` and then `value`, with `key` checked
    /// first (see [`KeyPattern`]).
    fn keyed(id: &'static str, key: &str, value: &str, trim: Trim, check: Check) -> Self {
        Self {
            key: Some(KeyPattern::new(key)),
            ..Self::new(id, &format!("{key}{value}"), trim, check)
        }
    }

    /// The first match at or after `pos`.
    fn find<'t>(&self, text: &'t str, mut pos: usize) -> Option<Captures<'t>> {
        let Some(key) = &self.key else {
            return self.re.captures_at(text, pos);
        };
        loop {
            let start = key.next(text, pos)?.get(0)?.start();
            let caps = self.re.captures_at(text, start)?;
            let found = caps.get(0)?.start();
            if found == start {
                return Some(caps);
            }
            // No value follows this key. The match found starts at a later
            // key, which has not passed its lookarounds yet.
            pos = found;
        }
    }
}

/// `\b` as JavaScript reads it without the `u` flag: an ASCII word boundary.
const B: &str = r"(?-u:\b)";
/// The quote that may end a key, behind the backslashes that JSON inside a
/// string puts in front of it.
const Q: &str = r#"(?:\\{0,15}["'])?"#;
/// The quote that opens a value, for a [`ScanRule`].
const OPEN: &str = r#"(?P<slashes>\\{0,15})(?P<quote>["'])"#;
/// The keys of the first `assigned-secret` rule: a key name (any prefix), then
/// an identifier tail so `SECRET_KEY`, `client_secret_key` and
/// `STRIPE_SECRET_KEY` match; `auth` takes no tail so `author:` does not, and
/// `pass` stands alone so `bypass` and `pass_through` do not. `tokenizer` is a
/// model setting.
const ASSIGNED_KEY: &str = r"(?:(?i-u:password|passwd|pwd|secret|(?P<tok>token)|api[_-]?key|access[_-]?key|private[_-]?key|credentials?)[A-Za-z0-9_-]{0,30}|(?i-u:auth)|(?P<pass>(?i-u:pass(?:phrase)?)))";

static GROUP_RULES: LazyLock<Vec<GroupRule>> = LazyLock::new(|| {
    let ws = format!("[{WS}]");
    vec![
        GroupRule::new(
            "jwt",
            r"(?P<v1>eyJ[A-Za-z0-9_-]{5,200}\.eyJ[A-Za-z0-9_-]{5,4000}\.[A-Za-z0-9_-]{5,600})",
            Trim::None,
            Check::None,
        ),
        // Provider API keys the preset's strict shapes can miss.
        GroupRule::new(
            "provider-key",
            &format!(
                r"{B}(?P<v1>sk-(?:ant-|proj-|svcacct-|admin-)?[A-Za-z0-9_-]{{20,}}|(?:AKIA|ASIA)[A-Z0-9]{{16}}{B})"
            ),
            Trim::None,
            Check::None,
        ),
        // The limits count characters, where JavaScript counts UTF-16 code units,
        // so a longer name or password of emoji is redacted here only.
        GroupRule::new(
            "connection-password",
            &format!(
                r"[A-Za-z][A-Za-z0-9+.-]{{1,20}}://[^{WS}:@/]{{1,100}}:(?P<v1>[^{WS}@/]{{1,200}})@"
            ),
            Trim::None,
            Check::None,
        ),
        GroupRule::new(
            "auth-scheme",
            &format!(
                r#"{B}(?i-u:(?:proxy-)?authorization){Q}{ws}{{0,4}}[:=]{ws}{{0,4}}{Q}(?i-u:basic|bearer|token){ws}{{1,5}}(?P<v1>[^{WS}"']{{3,}})"#
            ),
            Trim::Backslash,
            Check::Length,
        ),
        GroupRule::new(
            "bearer",
            &format!(r"{B}(?i-u:bearer){ws}{{1,5}}(?P<v1>[A-Za-z0-9._~+/=-]{{8,}})"),
            Trim::None,
            Check::None,
        ),
        // An unquoted value; a quoted one is the scan rule's.
        GroupRule::keyed(
            "assigned-secret",
            &format!(r"{ASSIGNED_KEY}{Q}{ws}{{0,8}}[:=]"),
            &format!(r#"{ws}{{0,8}}(?P<v1>[^{WS}"']{{3,}})"#),
            Trim::Punctuation,
            Check::AssignedBare,
        ),
        // `password: correct horse battery staple` (YAML, logs) or `password = ...`
        // (.ini): under a password-like key the unquoted value runs to the end of
        // the line, spaces and all.
        GroupRule::keyed(
            "assigned-secret",
            &format!(
                r#"(?:(?i-u:password|passwd|pwd|secret)[A-Za-z0-9_-]{{0,30}}|(?P<pass>(?i-u:pass(?:phrase)?)))["']?(?:{ws}{{0,8}}:|{ws}{{1,8}}=)"#
            ),
            &format!(r#"[ \t]{{1,8}}(?P<v1>[^{WS}"'][^\r\n]{{2,399}})"#),
            Trim::Space,
            Check::AssignedLine,
        ),
        // A long high-entropy token right after a key-ish word: git SHAs, UUIDs
        // and base64 in prose have no such word in front of them and survive.
        GroupRule::new(
            "high-entropy",
            &format!(
                r#"(?i-u:key|token|secret|bearer|authorization)(?:[{WS}:="'(\[]|\\{{1,15}}["']){{1,20}}(?P<v1>[A-Za-z0-9+/=_-]{{20,}})"#
            ),
            Trim::None,
            Check::Entropy,
        ),
    ]
});

static SCAN_RULES: LazyLock<Vec<ScanRule>> = LazyLock::new(|| {
    let ws = format!("[{WS}]");
    let rule = |id, pattern: &str, header_end, min| {
        let key = KeyPattern::new(pattern);
        ScanRule {
            id,
            slashes: group_index(&key.re, "slashes"),
            quote: group_index(&key.re, "quote"),
            key,
            header_end,
            min,
        }
    };
    vec![
        rule(
            "auth-digest",
            &format!(
                r"{B}(?i-u:(?:proxy-)?authorization){Q}{ws}{{0,4}}[:=]{ws}{{0,4}}(?:{OPEN})?(?i-u:digest){ws}{{1,5}}"
            ),
            Some(digest_end),
            MIN_OPEN,
        ),
        rule(
            "cookie",
            &format!(r"{B}(?i-u:(?:set-)?cookie){Q}{ws}{{0,4}}[:=]{ws}{{0,4}}(?:{OPEN})?"),
            Some(header_end),
            MIN_OPEN,
        ),
        // The quoted values of the first `assigned-secret` rule's keys.
        rule(
            "assigned-secret",
            &format!(r"{ASSIGNED_KEY}{Q}{ws}{{0,8}}[:=]{ws}{{0,8}}{OPEN}"),
            None,
            1,
        ),
    ]
});

/// The match starts with a password-like key name (`DB_PASSWORD=`, `pwd:`),
/// whose value counts as code only when it is a variable reference or a type
/// name.
static PASSWORD_LIKE_KEY: LazyLock<Regex> =
    LazyLock::new(|| compile(r"^[A-Za-z0-9_-]*(?i-u:pass|pwd|secret)"));
static PWD_KEY: LazyLock<Regex> =
    LazyLock::new(|| compile(&format!(r#"^(?i-u:pwd)(?:\\*["'])?[{WS}]*[:=]"#)));
/// What may stand right before `pwd` in a shell's own variables: nothing, a
/// flag's dashes, or `OLD`. Not a `.`, `?`, `&` or `;`, as in `db.pwd=`,
/// `?user=u&pwd=` and `Uid=sa;Pwd=`. In JSON, `\n`, `\r` or `\t` may
/// stand there for a line break or a tab.
static PWD_BEFORE: LazyLock<Regex> =
    LazyLock::new(|| compile(r"(?:^|[^A-Za-z0-9_.?&;-]|\\[nrt])-*(?i-u:old)?$"));
/// A key that counts tokens (`input_tokens`), whose number is not a secret.
static TOKEN_COUNT_KEY: LazyLock<Regex> = LazyLock::new(|| {
    compile(&format!(
        r#"^[A-Za-z0-9_-]*(?i-u:tokens)(?:\\*["'])?[{WS}]*[:=]"#
    ))
});
static PATH_VALUE: LazyLock<Regex> = LazyLock::new(|| compile(r"^(?:/|~(?:/|$)|[A-Za-z]:[\\/])"));
/// The words of a key whose number is a count or a limit, not a secret:
/// `token_count`, `tokenLimit`.
static COUNT_WORD: LazyLock<Regex> = LazyLock::new(|| {
    compile(
        r"^(?:counts?|limits?|budgets?|totals?|max|maximum|min|minimum|(?:max|min|total)tokens?|tokens?(?:count|limit|budget|total|max|min))$",
    )
});
/// Object keys whose value is a secret, but for `token`, which
/// [`is_secret_key`] checks by hand.
static SECRET_KEY: LazyLock<Regex> = LazyLock::new(|| {
    compile(
        r"(?i-u:password|passwd|passphrase|(?:^|[_-])pass$|secret|api[_-]?key|access[_-]?key|private[_-]?key|credential|cookie|authorization|^auth$)",
    )
});
/// A key whose STRING value is a secret but whose object value is structure.
static SECRET_STRING_KEY: LazyLock<Regex> = LazyLock::new(|| compile(r"^(?i-u:session)$"));
static PEM_BEGIN: LazyLock<Regex> =
    LazyLock::new(|| compile(r"-----BEGIN [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----"));
static TYPE_WORDS: LazyLock<Regex> = LazyLock::new(|| {
    compile(
        r"^(?i-u:string|number|boolean|any|unknown|null|undefined|true|false|none|str|int|bool)$",
    )
});
/// A shell variable reference (`$API_TOKEN`, `${API_TOKEN}`), not a value.
static SHELL_VAR: LazyLock<Regex> =
    LazyLock::new(|| compile(r"^\$(?:[A-Z_][A-Z0-9_]*|\{[A-Za-z_][A-Za-z0-9_]*\}?)$"));
static CALL: LazyLock<Regex> =
    LazyLock::new(|| compile(r"^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z0-9_$]+)*\("));
static MEMBER: LazyLock<Regex> =
    LazyLock::new(|| compile(r"^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z0-9_$]+)+;?$"));
static ENV_NAME_SPLIT: LazyLock<Regex> = LazyLock::new(|| compile(r"[_-]+"));

/// The receivers a member chain may start with to read as code: `token =
/// session.id`.
const CODE_RECEIVERS: [&str; 22] = [
    "this", "self", "session", "env", "process", "config", "cfg", "opts", "options", "args",
    "params", "ctx", "context", "req", "request", "res", "response", "input", "state", "props",
    "user", "secrets",
];

/// An unquoted value that is code, not a secret: a call, member chain off a
/// known receiver, type name or variable reference. `references_only` (a
/// password-like key) keeps just the last two.
fn looks_like_code(v: &str, references_only: bool) -> bool {
    if SHELL_VAR.is_match(v) || v.starts_with("process.env.") {
        return true;
    }
    if TYPE_WORDS.is_match(v) {
        return true;
    }
    if references_only {
        return false;
    }
    CALL.is_match(v)
        || (MEMBER.is_match(v)
            && !v.bytes().any(|b| b.is_ascii_digit())
            && v.find('.')
                .is_some_and(|dot| CODE_RECEIVERS.contains(&v[..dot].to_lowercase().as_str())))
}

fn is_digits(v: &str) -> bool {
    !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit())
}

fn shannon_entropy(s: &str) -> f64 {
    let mut freq: Vec<(char, u32)> = Vec::new();
    for ch in s.chars() {
        match freq.iter_mut().find(|(c, _)| *c == ch) {
            Some(slot) => slot.1 += 1,
            None => freq.push((ch, 1)),
        }
    }
    #[allow(clippy::cast_precision_loss, reason = "a short string's length")]
    let len = js::utf16_len(s) as f64;
    freq.iter().fold(0.0, |h, (_, n)| {
        let p = f64::from(*n) / len;
        h - p * p.log2()
    })
}

fn char_len_at(text: &str, at: usize) -> usize {
    text[at..].chars().next().map_or(1, char::len_utf8)
}

/// Whether the unquoted `value` is a path under `PWD` or `OLDPWD`, the shell's
/// directories, which is no secret. The match starts at `pwd`, so only the
/// text before it tells `PWD` from `DB_PWD`.
fn is_pwd_path(text: &str, whole: &Match<'_>, value: &str) -> bool {
    let mut from = whole.start().saturating_sub(64);
    while !text.is_char_boundary(from) {
        from += 1;
    }
    PWD_KEY.is_match(whole.as_str())
        && PWD_BEFORE.is_match(&text[from..whole.start()])
        && PATH_VALUE.is_match(value)
}

fn group_ranges(text: &str, rule: &GroupRule, out: &mut Vec<RedactionRange>) {
    let mut pos = 0;
    while pos <= text.len() {
        let Some(caps) = rule.find(text, pos) else {
            break;
        };
        let (Some(whole), Some(span)) = (caps.get(0), caps.get(rule.value)) else {
            break;
        };
        let counted = matches!(
            rule.check,
            Check::Length | Check::AssignedBare | Check::AssignedLine
        );
        if counted && js::utf16_len(span.as_str()) < MIN_OPEN {
            // Too short, so no match at this start.
            pos = whole.start() + char_len_at(text, whole.start());
            continue;
        }
        pos = whole.end();
        let mut value = span.as_str();
        if rule.check == Check::AssignedLine {
            // The pattern's limit of 400, counted in UTF-16 code units.
            pos = advance_utf16(text, span.start(), 400).min(whole.end());
            value = &text[span.start()..pos];
        }
        let value = match rule.trim {
            Trim::None => value,
            Trim::Backslash => value.trim_end_matches('\\'),
            Trim::Punctuation => value.trim_end_matches([',', ';', ')', '}', ']', '\\']),
            Trim::Space => value.trim_end_matches(js::is_js_whitespace),
        };
        if value.is_empty() {
            continue;
        }
        let matched = whole.as_str();
        let keep = match rule.check {
            Check::None | Check::Length => true,
            Check::AssignedBare => {
                !looks_like_code(value, PASSWORD_LIKE_KEY.is_match(matched))
                    && !(TOKEN_COUNT_KEY.is_match(matched) && is_digits(value))
                    && !is_pwd_path(text, &whole, value)
            }
            Check::AssignedLine => {
                !looks_like_code(value, true) && !is_pwd_path(text, &whole, value)
            }
            Check::Entropy => shannon_entropy(value) >= ENTROPY_MIN,
        };
        if keep {
            let start = span.start();
            out.push(RedactionRange::new(start, start + value.len(), rule.id));
        }
    }
}

fn scan_ranges(text: &str, rule: &ScanRule, out: &mut Vec<RedactionRange>) {
    let mut pos = 0;
    while let Some(caps) = rule.key.next(text, pos) {
        let Some(whole) = caps.get(0) else { break };
        let start = whole.end();
        pos = start;
        let group = |i: Option<usize>| i.and_then(|i| caps.get(i)).map_or("", |m| m.as_str());
        let mut shortest = MIN_OPEN;
        let mut next = None;
        let (end, length) = if let Some(&quote) = group(rule.quote).as_bytes().first() {
            let close = quote_close(text, start, quote, group(rule.slashes).len());
            if close.after.is_some() {
                shortest = rule.min;
            }
            if rule.header_end.is_none() {
                // The quote closes a string that ends in the key:
                // `msg="invalid token:" id=1`, `log("token:", token)`,
                // `{"stdout":"Password:","exit":1}`.
                let value = &text[start..close.end];
                let skip = if close.after.is_some() && !close.outer {
                    value.trim_matches(js::is_js_whitespace) == ","
                } else {
                    value.chars().next().is_some_and(|c| {
                        matches!(c, ',' | ';' | ':' | '.' | '+' | '>' | ')' | ']' | '}')
                            || js::is_js_whitespace(c)
                    })
                };
                if skip {
                    continue;
                }
            }
            // A header printed with its quotes not escaped:
            // `"cookie": "theme="dark"; sid=..."`.
            let end = rule.header_end.map_or(close.end, |unquoted| {
                let closed = close
                    .after
                    .is_none_or(|after| after_value(text[after..].chars().next()));
                close.end.max(if closed {
                    header_end(text, start)
                } else {
                    unquoted(text, start)
                })
            });
            // A key inside the value may have a value that runs past this
            // one's end. When only `header_end` got here, the line would be
            // read again for every header in it.
            if end == close.end {
                next = Some(start);
            }
            (end, js::utf16_len(&text[start..end]))
        } else {
            let end = rule.header_end.map_or(start, |f| f(text, start));
            // Up to four spaces in front count: `Cookie: a=bcd` is long enough.
            let spaces = text[..start]
                .chars()
                .rev()
                .take(4)
                .take_while(|&c| js::is_js_whitespace(c))
                .count();
            (end, js::utf16_len(&text[start..end]) + spaces)
        };
        if length < shortest || end <= start {
            continue;
        }
        out.push(RedactionRange::new(start, end, rule.id));
        pos = next.unwrap_or(end);
    }
}

/// Where a value ends: [`quote_close`].
struct Close {
    end: usize,
    /// The offset past the closing quote; `None` when the line ends first.
    after: Option<usize>,
    /// The quote closes a string around the value.
    outer: bool,
}

/// Where the value from `start`, opened by `quote` behind `slashes`
/// backslashes, ends. JSON inside a string escapes its quotes once for each
/// string around it: an opening `\"` is closed by a `\"`, while `\\\"` is a
/// quote of the value's own. A quote behind fewer backslashes closes a string
/// around the value, and so the value too.
fn quote_close(text: &str, start: usize, quote: u8, slashes: usize) -> Close {
    let mut run = 0;
    let mut end = text.len();
    for (at, &b) in text.as_bytes().iter().enumerate().skip(start) {
        if b == b'\n' || b == b'\r' {
            end = at;
            break;
        }
        if b == quote {
            let outer = run < slashes;
            if outer || run % (2 * (slashes + 1)) == slashes {
                return Close {
                    end: at - if outer { run } else { slashes },
                    after: Some(at + 1),
                    outer,
                };
            }
        }
        run = if b == b'\\' { run + 1 } else { 0 };
    }
    Close {
        end,
        after: None,
        outer: false,
    }
}

/// The most backslashes in front of a quote that JSON inside strings is
/// followed through.
const MAX_SLASHES: usize = 15;

/// Whether `next` follows a quoted value inside a header's value.
fn after_quoted(next: Option<char>) -> bool {
    next.is_none_or(|c| matches!(c, ';' | ',' | '"' | '\'' | '\\') || js::is_js_whitespace(c))
}

/// Whether `next` follows the quote that closes a whole header value. After
/// anything else it is a quote inside it.
fn after_value(next: Option<char>) -> bool {
    after_quoted(next) || matches!(next, Some(':' | ')' | '}' | ']'))
}

/// Where a header value from `start`, with no quote of its own around it,
/// ends: the end of the line, or a quote that closes a string around the
/// header (`-H "Cookie: a=b"`). A quoted value inside it (`theme="dark";
/// sid=...`) is part of it: its quote stands after a `=`, and a `;`, a `,`, a
/// space, a quote, a backslash or the end follows it. Its quote has
/// [`MAX_SLASHES`] backslashes at most, so that few quotes on a line are
/// looked for in vain.
fn header_end(text: &str, start: usize) -> usize {
    let bytes = text.as_bytes();
    let mut run = 0;
    let mut at = start;
    while let Some(&b) = bytes.get(at) {
        match b {
            b'\n' | b'\r' => return at,
            b'"' | b'\'' => {
                let open = at - run;
                if open == start || bytes[open - 1] != b'=' || run > MAX_SLASHES {
                    return open;
                }
                let close = quote_close(text, at + 1, b, run);
                let Some(after) = close.after else {
                    return open;
                };
                if close.outer {
                    return close.end;
                }
                if !after_quoted(text[after..].chars().next()) {
                    return open;
                }
                at = after;
                run = 0;
                continue;
            }
            b'\\' => run += 1,
            _ => run = 0,
        }
        at += 1;
    }
    text.len()
}

/// [`header_end`] for a digest. The parameters may be written in a way it does
/// not follow, so 400 UTF-16 code units of the line always go, unless a quote
/// opens and closes the value.
fn digest_end(text: &str, start: usize) -> usize {
    let limit = advance_utf16(text, start, 400);
    let line = text[start..limit]
        .find(['\n', '\r'])
        .map_or(limit, |at| start + at);
    line.max(header_end(text, start))
}

/// The byte offset `units` UTF-16 code units after `from`, or the end.
fn advance_utf16(text: &str, from: usize, units: usize) -> usize {
    let mut counted = 0;
    for (i, c) in text[from..].char_indices() {
        if counted >= units {
            return from + i;
        }
        counted += c.len_utf16();
    }
    text.len()
}

/// PEM private keys by a linear scan, however many headers appear.
fn pem_ranges(text: &str, out: &mut Vec<RedactionRange>) {
    let mut pos = 0;
    while let Some(m) = PEM_BEGIN.find_at(text, pos) {
        let start = m.start();
        let body_start = m.end();
        let close = text[body_start..].find("-----END ").and_then(|end_mark| {
            let after = body_start + end_mark + "-----END ".len();
            text[after..]
                .find("-----")
                .map(|c| after + c + "-----".len())
        });
        let end = close.unwrap_or_else(|| advance_utf16(text, body_start, PEM_OPEN_CAP));
        out.push(RedactionRange::new(start, end, "private-key"));
        if end <= pos {
            break;
        }
        pos = end;
    }
}

fn builtin_ranges(text: &str, out: &mut Vec<RedactionRange>) {
    pem_ranges(text, out);
    for rule in GROUP_RULES.iter() {
        group_ranges(text, rule, out);
    }
    for rule in SCAN_RULES.iter() {
        scan_ranges(text, rule, out);
    }
}

/// This process's environment. Bytes that are not Unicode read as U+FFFD, as
/// Node reads them; `std::env::vars` would panic on them.
fn process_env() -> Vec<(String, String)> {
    std::env::vars_os()
        .map(|(name, value)| {
            (
                name.to_string_lossy().into_owned(),
                value.to_string_lossy().into_owned(),
            )
        })
        .collect()
}

fn is_secret_env_name(name: &str) -> bool {
    let upper = name.to_uppercase();
    if ENV_DENY_NAMES.contains(&upper.as_str()) {
        return false;
    }
    let parts: Vec<&str> = ENV_NAME_SPLIT.split(&upper).collect();
    if parts
        .last()
        .is_some_and(|tail| ENV_DENY_TAILS.contains(tail))
    {
        return false;
    }
    parts.iter().any(|p| ENV_SECRET_SEGMENTS.contains(p)) || upper.contains("APIKEY")
}

/// Secret env values, longest first (a stable sort), paired with their
/// `env:<NAME>` rule id.
fn secret_env_values(env: &[(String, String)], extra: &[String]) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = env
        .iter()
        .filter(|(name, value)| {
            js::utf16_len(value) >= ENV_MIN_LENGTH
                && (extra.contains(name) || is_secret_env_name(name))
        })
        .map(|(name, value)| (value.clone(), format!("env:{name}")))
        .collect();
    out.sort_by_key(|(value, _)| std::cmp::Reverse(js::utf16_len(value)));
    out
}

/// The words of `key`, split at case changes and at anything that is not a
/// letter or a digit, in lower case.
fn key_words(key: &str) -> Vec<String> {
    let chars: Vec<char> = key.chars().collect();
    let mut words = vec![String::new()];
    for (i, &c) in chars.iter().enumerate() {
        if !c.is_ascii_alphanumeric() {
            words.push(String::new());
            continue;
        }
        let before = i.checked_sub(1).map(|j| chars[j]);
        let starts = c.is_ascii_uppercase()
            && (before.is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
                || (before.is_some_and(|b| b.is_ascii_uppercase())
                    && chars.get(i + 1).is_some_and(char::is_ascii_lowercase)));
        if starts {
            words.push(String::new());
        }
        if let Some(word) = words.last_mut() {
            word.push(c.to_ascii_lowercase());
        }
    }
    words
}

/// Whether a number under `key` is a count or a limit. Whole words only:
/// `adminPassword` holds `min`.
fn is_count_key(key: &str) -> bool {
    key_words(key).iter().any(|word| COUNT_WORD.is_match(word))
}

/// Whether an object key's value is a secret: `auth` only exactly (`author`
/// is not one), `pass` only as a whole segment (`db_pass`, not `bypass`),
/// `token` not as a plural (`input_tokens`, a count) or `tokenizer`. A
/// plural's `s` ends a word, so `tokenString`, `tokenSource` and `tokenstore`
/// are no plurals. `pwd` is left out: as a key it is usually a directory.
fn is_secret_key(key: &str) -> bool {
    if SECRET_KEY.is_match(key) {
        return true;
    }
    let bytes = key.as_bytes();
    let lower = key.to_ascii_lowercase();
    lower.match_indices("token").any(|(at, _)| {
        let after = bytes.get(at + 6);
        let plural = match (bytes[at + 4], bytes.get(at + 5)) {
            (_, Some(b's')) => !after.is_some_and(u8::is_ascii_lowercase),
            (b'N', Some(b'S')) => !after.is_some_and(u8::is_ascii_alphabetic),
            _ => false,
        };
        !plural && !lower[at + 5..].starts_with("izer")
    })
}

/// Merges overlapping or adjacent ranges; the earliest start keeps its rule.
fn merge_ranges(mut ranges: Vec<RedactionRange>) -> Vec<RedactionRange> {
    ranges.sort_by(|a, b| a.start.cmp(&b.start).then(b.end.cmp(&a.end)));
    let mut merged: Vec<RedactionRange> = Vec::new();
    for range in ranges {
        match merged.last_mut() {
            Some(last) if range.start <= last.end => last.end = last.end.max(range.end),
            _ => merged.push(range),
        }
    }
    merged
}

/// A redactor built by [`Redactor::new`]. Neither method fails: a pass that
/// fails replaces the whole text with `[REDACTED:redactor-error]`.
pub struct Redactor {
    env_values: Vec<(String, String)>,
    custom: Vec<(String, Regex)>,
    secret_rules: Option<Box<dyn SecretRules>>,
}

impl fmt::Debug for Redactor {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Redactor")
            .field("env_values", &self.env_values.len())
            .field(
                "custom",
                &self.custom.iter().map(|(r, _)| r).collect::<Vec<_>>(),
            )
            .field("secret_rules", &self.secret_rules.is_some())
            .finish()
    }
}

/// [`Redactor::new`], under the TypeScript twin's name.
///
/// # Errors
///
/// As [`Redactor::new`].
pub fn create_redactor(opts: RedactorOptions) -> Result<Redactor, RedactorError> {
    Redactor::new(opts)
}

impl Redactor {
    /// Builds a redactor. Secret-named environment values are read once, here.
    ///
    /// # Errors
    ///
    /// [`RedactorError::InvalidPattern`] naming the pattern when an extra
    /// pattern does not compile or has a shape that risks catastrophic
    /// backtracking.
    pub fn new(opts: RedactorOptions) -> Result<Self, RedactorError> {
        let env = opts.env.unwrap_or_else(process_env);
        let env_values = secret_env_values(&env, &opts.env_names);
        let custom = opts
            .extra_patterns
            .iter()
            .map(|p| {
                let invalid = |problem: String| RedactorError::InvalidPattern {
                    id: p.id.clone(),
                    problem,
                };
                if let Some(problem) = redact_pattern_problem(&p.regex) {
                    return Err(invalid(problem));
                }
                Regex::new(&p.regex)
                    .map(|re| (format!("custom:{}", p.id), re))
                    .map_err(|e| invalid(e.to_string()))
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Self {
            env_values,
            custom,
            secret_rules: opts.secret_rules,
        })
    }

    /// Whether a secret-rule pass runs. `false` for a redactor built without
    /// [`RedactorOptions::secret_rules`]: provider keys are then caught only
    /// by the built-in rules (JWTs, `sk-` and AWS access key ids), by
    /// secret-named environment values and by extra patterns.
    pub fn has_secret_rules(&self) -> bool {
        self.secret_rules.is_some()
    }

    /// Replaces each secret in `text` with `[REDACTED:<rule>]`. When a pass
    /// fails, the whole text becomes `[REDACTED:redactor-error]`.
    pub fn redact(&self, text: &str) -> RedactedText {
        self.try_redact(text).unwrap_or_else(|| {
            let mut redactions = Redactions::new();
            redactions.add("redactor-error", 1);
            RedactedText {
                text: Redacted(FAILED_CLOSED.to_string()),
                redactions,
            }
        })
    }

    fn try_redact(&self, text: &str) -> Option<RedactedText> {
        let mut ranges = match &self.secret_rules {
            Some(rules) => {
                let mut found = rules.ranges(text).ok()?;
                // As a JavaScript slice reads them: an offset past the end is the end.
                for r in &mut found {
                    r.start = r.start.min(text.len());
                    r.end = r.end.min(text.len());
                }
                let valid = found.iter().all(|r| {
                    r.start <= r.end
                        && text.is_char_boundary(r.start)
                        && text.is_char_boundary(r.end)
                });
                if !valid {
                    return None;
                }
                found
            }
            None => Vec::new(),
        };
        builtin_ranges(text, &mut ranges);
        for (value, rule) in &self.env_values {
            for (at, _) in text.match_indices(value.as_str()) {
                ranges.push(RedactionRange::new(at, at + value.len(), rule.clone()));
            }
        }
        for (rule, re) in &self.custom {
            for m in re.find_iter(text) {
                if !m.as_str().is_empty() {
                    ranges.push(RedactionRange::new(m.start(), m.end(), rule.clone()));
                }
            }
        }
        // Most lines hold no secret: skip the merge and the splice.
        if ranges.is_empty() {
            return Some(RedactedText {
                text: Redacted(text.to_string()),
                redactions: Redactions::new(),
            });
        }
        let mut redactions = Redactions::new();
        let mut out = String::with_capacity(text.len());
        let mut at = 0;
        for range in merge_ranges(ranges) {
            out.push_str(text.get(at..range.start)?);
            out.push_str("[REDACTED:");
            out.push_str(&range.rule);
            out.push(']');
            at = range.end;
            redactions.add(&range.rule, 1);
        }
        out.push_str(text.get(at..)?);
        Some(RedactedText {
            text: Redacted(out),
            redactions,
        })
    }

    /// Redacts every string in a parsed JSON value, object keys included.
    ///
    /// - Under a secret-named key (`password`, `pass`, `token`, `apiKey`,
    ///   `cookie`, `authorization`, `auth`...), a non-empty string, an object
    ///   or an array is replaced whole. So is a string under `session`.
    /// - A number under a secret-named key is replaced too, unless the key
    ///   has a word for a count or limit (`token_count`, `tokenLimit`) or is a
    ///   token plural (`input_tokens`, `tokensUsed`). Booleans are kept.
    /// - Two keys that redact to the same text are kept apart as `key`,
    ///   `key#2`...
    /// - Nesting deeper than 64 levels becomes `[MaxDepth]`.
    pub fn redact_json(&self, value: &Value) -> RedactedJson {
        let mut redactions = Redactions::new();
        let value = self.walk(value, 0, &mut redactions);
        RedactedJson { value, redactions }
    }

    fn redact_str(&self, text: &str, redactions: &mut Redactions) -> String {
        let r = self.redact(text);
        merge_redactions(redactions, &r.redactions);
        r.text.into_string()
    }

    fn walk(&self, v: &Value, depth: usize, redactions: &mut Redactions) -> Value {
        match v {
            Value::String(s) => Value::String(self.redact_str(s, redactions)),
            Value::Null | Value::Bool(_) | Value::Number(_) => v.clone(),
            _ if depth >= MAX_JSON_DEPTH => Value::String("[MaxDepth]".to_string()),
            Value::Array(items) => Value::Array(
                items
                    .iter()
                    .map(|item| self.walk(item, depth + 1, redactions))
                    .collect(),
            ),
            Value::Object(map) => {
                let mut out = Map::new();
                for (k, item) in map {
                    let key = unique_key(&out, self.redact_str(k, redactions));
                    // A per-string pass cannot see that `{"password": "hunter22"}` is a secret.
                    let blank = (is_secret_key(k)
                        && match item {
                            Value::String(s) => !s.is_empty(),
                            Value::Object(_) | Value::Array(_) => true,
                            Value::Number(_) => !is_count_key(k),
                            _ => false,
                        })
                        || (SECRET_STRING_KEY.is_match(k)
                            && matches!(item, Value::String(s) if !s.is_empty()));
                    let value = if blank {
                        redactions.add("assigned-secret", 1);
                        Value::String("[REDACTED:assigned-secret]".to_string())
                    } else {
                        self.walk(item, depth + 1, redactions)
                    };
                    out.insert(key, value);
                }
                Value::Object(out)
            }
        }
    }
}

/// `key`, or `key#2`, `key#3`... when `out` already has it: two secrets used
/// as keys redact to the same `[REDACTED:<rule>]` and must not overwrite each
/// other.
fn unique_key(out: &Map<String, Value>, key: String) -> String {
    if !out.contains_key(&key) {
        return key;
    }
    let mut n = 2;
    while out.contains_key(&format!("{key}#{n}")) {
        n += 1;
    }
    format!("{key}#{n}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn redactor() -> Redactor {
        Redactor::new(RedactorOptions::default().env(Vec::<(String, String)>::new())).unwrap()
    }

    #[test]
    fn every_built_in_rule_compiles() {
        assert_eq!(GROUP_RULES.len(), 8);
        for rule in GROUP_RULES.iter() {
            assert_ne!(rule.value, 0, "{}", rule.id);
        }
        assert_eq!(SCAN_RULES.len(), 3);
        for rule in SCAN_RULES.iter() {
            assert!(
                rule.slashes.is_some() && rule.quote.is_some(),
                "{}",
                rule.id
            );
        }
        let _ = PEM_BEGIN.as_str();
    }

    #[test]
    fn the_lookaround_stand_ins_hold() {
        let r = redactor();
        assert_eq!(
            r.redact("tokenizer=cl100k_base_x").text.as_str(),
            "tokenizer=cl100k_base_x"
        );
        assert_eq!(
            r.redact("token=abcdefgh1").text.as_str(),
            "token=[REDACTED:assigned-secret]"
        );
        assert_eq!(
            r.redact("bypass=abcdefgh1").text.as_str(),
            "bypass=abcdefgh1"
        );
        assert_eq!(
            r.redact("db pass=abcdefgh1").text.as_str(),
            "db pass=[REDACTED:assigned-secret]"
        );
    }

    #[test]
    fn a_key_after_a_refused_one_is_still_found() {
        let r = redactor();
        for (text, expected) in [
            (
                "tokenizer: token=abcdefgh1",
                "tokenizer: token=[REDACTED:assigned-secret]",
            ),
            (
                "bypass: pass: a made up phrase",
                "bypass: pass: [REDACTED:assigned-secret]",
            ),
            // `token:` has no value here, and the next key is refused.
            (
                "token:\"\ntokenizer:abcdefgh secret=abcdefgh1",
                "token:\"\ntokenizer:abcdefgh secret=[REDACTED:assigned-secret]",
            ),
        ] {
            assert_eq!(r.redact(text).text.as_str(), expected);
        }
    }

    /// Texts that make a scan for a closing quote read far, many times over.
    #[test]
    fn many_open_quotes_take_linear_time() {
        let (done, finished) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let r = redactor();
            let fill = |unit: &str| unit.repeat(200_000 / unit.len());
            // Each quote stands behind one more backslash than the one before,
            // so none closes another.
            let rising: String = (200..640)
                .map(|run| format!("cookie: a={}\"", "\\".repeat(run)))
                .collect();
            for text in [
                rising,
                fill("cookie: a=\""),
                fill("cookie: a=\"b\"; "),
                fill("cookie=\\\\\",=\""),
                fill("cookie:\"=\"\";cookie=\\\"=\"\";"),
                fill("password=\\\"token=\\\\\\\"cookie: a='"),
                fill("password=\"token='secret=\\\""),
                format!("password=\"{}", fill("\\")),
            ] {
                r.redact(&text);
            }
            let _ = done.send(());
        });
        assert!(
            finished
                .recv_timeout(std::time::Duration::from_secs(10))
                .is_ok()
        );
    }

    /// Every `tokenizer:` is a refused key whose value is the rest of the
    /// text. Reading that value for each took minutes for 200 KB.
    #[test]
    fn many_refused_keys_take_linear_time() {
        let (done, finished) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let r = redactor();
            for key in ["tokenizer:", "bypass="] {
                let text = key.repeat(200_000 / key.len());
                assert_eq!(r.redact(&text).text.as_str(), text);
            }
            let _ = done.send(());
        });
        let limit = std::time::Duration::from_secs(60);
        assert_eq!(finished.recv_timeout(limit), Ok(()));
    }

    #[test]
    fn a_bad_rule_set_range_fails_closed() {
        for range in [
            RedactionRange::new(3, 1, "x"),
            RedactionRange::new(1, 2, "x"),
        ] {
            let r = Redactor::new(
                RedactorOptions::default()
                    .env(Vec::<(String, String)>::new())
                    .secret_rules(move |_: &str| Ok(vec![range.clone()])),
            )
            .unwrap();
            let out = r.redact("\u{e9}tude");
            assert_eq!(out.text.as_str(), FAILED_CLOSED);
            assert_eq!(out.redactions.get("redactor-error"), 1);
        }
    }

    #[test]
    fn a_rule_set_range_past_the_end_stops_at_the_end() {
        let r = Redactor::new(
            RedactorOptions::default()
                .env(Vec::<(String, String)>::new())
                .secret_rules(|_: &str| Ok(vec![RedactionRange::new(2, 99, "x")])),
        )
        .unwrap();
        assert_eq!(r.redact("short").text.as_str(), "sh[REDACTED:x]");
    }
}
