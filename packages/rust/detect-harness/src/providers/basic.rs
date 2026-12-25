//! The opencode, pi, Antigravity and Grok Build providers: install, folders and sign-in
//! evidence only. Their config, skills and MCP servers are not read yet.
//!
//! Sign-in sources:
//!   - opencode: `<data>/auth.json` exists (`$XDG_DATA_HOME/opencode`, else
//!     `~/.local/share/opencode`);
//!   - pi: the top-level key names of `<agent dir>/auth.json` are its
//!     configured providers (`$PI_CODING_AGENT_DIR`, else `~/.pi/agent`);
//!     values are never kept;
//!   - Antigravity keeps its login in the OS keyring, so there is no offline
//!     evidence and the answer is always `unknown`;
//!   - Grok Build: `auth.json` exists in its folder (`$GROK_HOME`, else
//!     `~/.grok`).

use crate::contract::{JsonRead, ProviderContext, ProviderResult};
use crate::harnesses::BuiltinHarness;
use crate::locations::LocationRole;
use crate::read::auth::{AuthSources, auth_evidence, unknown_auth};
use crate::read::sources::{config_dirs, locate};
use crate::report::{Auth, DetectMode, SignedIn};

fn basic(ctx: &ProviderContext, harness: BuiltinHarness, auth: Auth) -> ProviderResult {
    ProviderResult {
        config_dirs: Some(config_dirs(ctx, harness)),
        auth: Some(auth),
        ..ProviderResult::default()
    }
}

/// Signed in when the harness's credentials file is there.
fn with_auth_file(ctx: &ProviderContext, h: BuiltinHarness) -> ProviderResult {
    let files = locate(ctx, h, LocationRole::Credentials)
        .into_iter()
        .map(|l| l.resolved)
        .collect();
    let auth = auth_evidence(
        ctx,
        &AuthSources {
            files,
            ..AuthSources::default()
        },
    );
    basic(ctx, h, auth)
}

pub(super) fn opencode(ctx: &ProviderContext) -> ProviderResult {
    with_auth_file(ctx, BuiltinHarness::Opencode)
}

pub(super) fn grok(ctx: &ProviderContext) -> ProviderResult {
    with_auth_file(ctx, BuiltinHarness::Grok)
}

/// pi: configured providers are the key names of its auth file.
fn pi_auth(ctx: &ProviderContext) -> Auth {
    if ctx.mode == DetectMode::Project {
        return unknown_auth();
    }
    let Some(file) = locate(ctx, BuiltinHarness::Pi, LocationRole::Credentials)
        .into_iter()
        .next()
        .map(|l| l.resolved)
    else {
        return unknown_auth();
    };
    // A missing or unreadable file stays `None`: "could not tell" is not "no providers".
    let providers = match ctx.read_json(&file) {
        JsonRead::Parsed(v) => Some(v.keys().cloned().collect::<Vec<_>>()),
        _ => None,
    };
    match providers {
        Some(p) if !p.is_empty() => Auth {
            signed_in: SignedIn::Yes,
            evidence: Some(file),
            providers: Some(p),
        },
        providers => Auth {
            providers,
            ..unknown_auth()
        },
    }
}

pub(super) fn pi(ctx: &ProviderContext) -> ProviderResult {
    basic(ctx, BuiltinHarness::Pi, pi_auth(ctx))
}

pub(super) fn antigravity(ctx: &ProviderContext) -> ProviderResult {
    basic(ctx, BuiltinHarness::Antigravity, unknown_auth())
}
