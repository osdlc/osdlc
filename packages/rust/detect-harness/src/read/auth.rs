//! Offline sign-in evidence.
//!
//! Only evidence on this machine counts: a credentials file exists, a JSON
//! file has a key, or an API-key variable is set. No value is read into the
//! report: the evidence names a path, `path#key` or a variable name. Only
//! positive evidence is reported. A missing file proves nothing, because a
//! login can live in a keychain, so everything else is `unknown`.

use crate::contract::{JsonRead, ProviderContext};
use crate::report::{Auth, DetectMode, SignedIn};

/// No positive evidence.
pub fn unknown_auth() -> Auth {
    Auth::default()
}

/// Where to look, in order.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AuthSources {
    /// Credential files whose existence counts. Absolute.
    pub files: Vec<String>,
    /// JSON files and the top-level key whose presence counts: `(path, key)`.
    pub keys: Vec<(String, String)>,
    /// Variables whose being set counts.
    pub env: Vec<String>,
}

fn yes(evidence: String) -> Auth {
    Auth {
        signed_in: SignedIn::Yes,
        evidence: Some(evidence),
        providers: None,
    }
}

/// The first positive evidence among `sources`; `unknown` in `project` mode
/// or when there is none.
pub fn auth_evidence(ctx: &ProviderContext, sources: &AuthSources) -> Auth {
    if ctx.mode == DetectMode::Project {
        return unknown_auth();
    }
    if let Some(file) = sources
        .files
        .iter()
        .find(|f| ctx.exists(f) && !ctx.is_directory(f))
    {
        return yes(file.clone());
    }
    for (path, key) in &sources.keys {
        if let JsonRead::Parsed(value) = ctx.read_json(path)
            && value.contains_key(key)
        {
            return yes(format!("{path}#{key}"));
        }
    }
    if let Some(variable) = sources
        .env
        .iter()
        .find(|name| ctx.env.get(name.as_str()).is_some_and(|v| !v.is_empty()))
    {
        return yes(variable.clone());
    }
    unknown_auth()
}
