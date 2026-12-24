//! Failure classifiers for the built-in adapters that have one. Each reads the
//! failure text only: stderr, the error events or the error envelope, and the
//! tail of stdout when it is not structured. It never reads the agent's own
//! answer, so a task that talks about rate limits is not a rate limit.
//!
//! The phrases come from published messages and issue trackers, not live
//! captures.

use std::sync::LazyLock;

use jiff::tz::TimeZone;
use regex::Regex;
use serde_json::Value;

use crate::failure::{ClassifyOptions, FailureCause, FailureOutput};
use crate::js::{self, as_num, as_str, get, parse_json_lines, try_parse_json};
use crate::reset::{iso_string, limit_label, parse_reset};

/// Characters (UTF-16 units) of an unstructured stdout read.
const UNSTRUCTURED_STDOUT_TAIL: usize = 2000;

/// A JavaScript regular expression, translated by [`js::js_regex`].
pub(crate) fn re(pattern: &str) -> Regex {
    Regex::new(&js::js_regex(pattern))
        .unwrap_or_else(|e| panic!("bad built-in pattern {pattern}: {e}"))
}

fn rate_limit(text: &str, now: f64, zone: &TimeZone) -> FailureCause {
    let at = parse_reset(text, now, zone);
    FailureCause::RateLimit {
        reset_at: at.and_then(iso_string),
        limit: limit_label(text),
    }
}

struct Envelope {
    is_error: bool,
    text: String,
    status: Option<f64>,
    turns: Option<f64>,
}

/// The result envelope claude and cursor print, read only when it has
/// `is_error: true`.
fn error_envelope(stdout: &str) -> Envelope {
    let parsed = try_parse_json(stdout);
    let lines;
    // A stream-json run prints one event per line; its last event is the result.
    let envelope: Option<&Value> = match &parsed {
        Some(Value::Array(items)) => items.last(),
        Some(Value::Null) | None => {
            lines = parse_json_lines(stdout);
            lines.last()
        }
        Some(other) => Some(other),
    };
    if !js::is_true(get(envelope, &["is_error"])) {
        return Envelope {
            is_error: false,
            text: String::new(),
            status: None,
            turns: None,
        };
    }
    Envelope {
        is_error: true,
        text: as_str(get(envelope, &["result"])).unwrap_or("").to_string(),
        status: as_num(get(envelope, &["api_error_status"])),
        turns: as_num(get(envelope, &["num_turns"])),
    }
}

/// Stderr (of a run that exited nonzero), the envelope's error text, and an
/// unstructured stdout's tail.
fn failure_text(output: &FailureOutput<'_>, envelope: &Envelope) -> String {
    let failed_exit = output.exit_code != Some(0);
    let structured =
        try_parse_json(output.stdout).is_some() || !parse_json_lines(output.stdout).is_empty();
    [
        if failed_exit { output.stderr } else { "" },
        envelope.text.as_str(),
        if failed_exit && !structured {
            js::slice_tail(output.stdout, UNSTRUCTURED_STDOUT_TAIL)
        } else {
            ""
        },
    ]
    .join("\n")
}

static CLAUDE_QUOTA: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)billing_error|credit balance is too low|insufficient credit"));
// Not a bare "usage limit": a subscription's "usage limit reached" resets, so it is a rate limit.
static CLAUDE_QUOTA_429: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)spend limit|monthly limit|specified API usage limit"));
static CLAUDE_RATE_LIMIT: LazyLock<Regex> = LazyLock::new(|| {
    re(concat!(
        r"(?i)usage limit reached|hit your (?:usage |weekly |session )?limit",
        r"|(?:[0-9]+-hour|weekly|session|opus|sonnet) limit reached|rate_limit_error",
        r"|API Error:?\s*429|(?-u:\b)429(?-u:\b)[^\n]{0,40}(?:rate|too many)",
    ))
});
static CLAUDE_AUTH: LazyLock<Regex> = LazyLock::new(|| {
    re(concat!(
        r"(?i)authentication_error|invalid x-api-key|invalid api key|please run /login",
        r"|not logged in|oauth token has expired|API Error:?\s*401",
    ))
});
static API_ERROR: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)API Error:?\s*([0-9]{3})"));

/// claude: a 402 or a credit message is `quota`, and so is a 429 that names a
/// spend or monthly limit; other usage limits and 429s are `rate-limit`. On a
/// run of more than one turn the envelope's `result` is usually the agent's
/// own text, so credit, rate-limit and auth words in it do not decide the cause.
/// The envelope's `api_error_status` still does, and a rate limit's reset time
/// and label are read from all of the text.
pub(crate) fn classify_claude(
    output: &FailureOutput<'_>,
    options: &ClassifyOptions,
) -> Option<FailureCause> {
    let envelope = error_envelope(output.stdout);
    if output.exit_code == Some(0) && !envelope.is_error {
        return None;
    }
    let text = failure_text(output, &envelope);
    let short = envelope.turns.is_none_or(|t| t <= 1.0);
    let outside_answer = if short {
        text.clone()
    } else {
        text.replacen(&envelope.text, "", 1)
    };
    let status = envelope.status.or_else(|| {
        API_ERROR
            .captures(&outside_answer)
            .and_then(|m| m[1].parse::<f64>().ok())
    });
    if status == Some(402.0) || CLAUDE_QUOTA.is_match(&outside_answer) {
        return Some(FailureCause::Quota);
    }
    if status == Some(429.0) && CLAUDE_QUOTA_429.is_match(&outside_answer) {
        return Some(FailureCause::Quota);
    }
    if CLAUDE_RATE_LIMIT.is_match(&outside_answer) || status == Some(429.0) {
        return Some(rate_limit(&text, options.now_ms(), &options.zone()));
    }
    if status == Some(401.0) || CLAUDE_AUTH.is_match(&outside_answer) {
        return Some(FailureCause::Auth);
    }
    None
}

static CODEX_QUOTA: LazyLock<Regex> = LazyLock::new(|| {
    re(concat!(
        r"(?i)insufficient_quota|exceeded your current quota|billing_hard_limit",
        r"|billing hard limit|402 Payment Required",
    ))
});
static CODEX_RATE_LIMIT: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)usage limit|rate_limit_exceeded|rate limit (?:reached|exceeded)|too many requests")
});
static CODEX_AUTH: LazyLock<Regex> = LazyLock::new(|| {
    re(concat!(
        r"(?i)401 unauthorized|invalid_api_key|incorrect api key|missing bearer|not logged in",
        r"|please log in|invalid api key|refresh token|authentication (?:error|failed)",
    ))
});
static ERROR_TYPE: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)error|fail"));

/// Messages of the JSONL stream's `error` and `turn.failed` events.
fn codex_failure_messages(stdout: &str) -> Vec<String> {
    let mut out = Vec::new();
    for event in parse_json_lines(stdout) {
        let kind = as_str(get(Some(&event), &["type"])).unwrap_or("");
        if !ERROR_TYPE.is_match(kind) {
            continue;
        }
        let error = get(Some(&event), &["error"]);
        for m in [
            get(Some(&event), &["message"]),
            error,
            get(error, &["message"]),
        ] {
            if let Some(s) = as_str(m) {
                out.push(s.to_string());
            }
        }
    }
    out
}

/// codex: reads only the stream's error events, and stderr when the run
/// exited nonzero.
pub(crate) fn classify_codex(
    output: &FailureOutput<'_>,
    options: &ClassifyOptions,
) -> Option<FailureCause> {
    // An error event followed by a completed turn was retried and succeeded.
    if output.exit_code == Some(0)
        && parse_json_lines(output.stdout)
            .iter()
            .any(|e| js::is_str(get(Some(e), &["type"]), "turn.completed"))
    {
        return None;
    }
    let mut parts = vec![if output.exit_code == Some(0) {
        String::new()
    } else {
        output.stderr.to_string()
    }];
    parts.extend(codex_failure_messages(output.stdout));
    let text = parts.join("\n");
    if CODEX_QUOTA.is_match(&text) {
        return Some(FailureCause::Quota);
    }
    if CODEX_RATE_LIMIT.is_match(&text) {
        return Some(rate_limit(&text, options.now_ms(), &options.zone()));
    }
    if CODEX_AUTH.is_match(&text) {
        return Some(FailureCause::Auth);
    }
    None
}

static CURSOR_AUTH: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"(?i)API key is invalid|invalid API key|not logged in|not authenticated|Authentication required",
    )
});
// UNVERIFIED: cursor's real out-of-credit message was not found. These words
// are a conservative guess, to be replaced when a run is captured.
static CURSOR_QUOTA: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)usage limit|out of credits|quota (?:exceeded|exhausted)"));

/// cursor: a bad key exits 1 with plain text ("The API key is invalid").
/// There is no rate-limit classification.
pub(crate) fn classify_cursor(
    output: &FailureOutput<'_>,
    _options: &ClassifyOptions,
) -> Option<FailureCause> {
    let envelope = error_envelope(output.stdout);
    if output.exit_code == Some(0) && !envelope.is_error {
        return None;
    }
    let text = failure_text(output, &envelope);
    if CURSOR_AUTH.is_match(&text) {
        return Some(FailureCause::Auth);
    }
    if CURSOR_QUOTA.is_match(&text) {
        return Some(FailureCause::Quota);
    }
    None
}
