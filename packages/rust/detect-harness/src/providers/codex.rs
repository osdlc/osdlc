//! The Codex provider: MCP servers, hooks with their trust, skill folders,
//! instruction files and sign-in evidence.
//!
//! The Codex home is `$CODEX_HOME` (absolute) or `~/.codex`. MCP servers are
//! the `[mcp_servers.<name>]` tables of the user and project `config.toml`; a
//! project server replaces a same-named user one, and `enabled = false` makes
//! a server inactive. Hooks come from the user and project `hooks.json`; each
//! carries the trust Codex recorded for it under `[hooks.state]` in the user
//! `config.toml` (see [`crate::read::hooks`]). Plugins, marketplaces and
//! permissions are not read yet.

use std::collections::HashMap;

use serde_json::Value;

use crate::contract::{JsonRead, ProviderContext, ProviderResult, TextRead};
use crate::harnesses::BuiltinHarness;
use crate::json::{Json, js_ordered};
use crate::locations::{LocationRole as R, Scope};
use crate::read::artifacts::{Provenance, ScanOptions, scan_instructions, scan_skills};
use crate::read::auth::{AuthSources, auth_evidence};
use crate::read::hooks::{
    codex_hook_hash, codex_hook_state, codex_trust, parse_nested_hooks, snake_event,
};
use crate::read::mcp::{Origin, mark_active, parse_codex_mcp};
use crate::read::sources::{Located, SourceLog, config_dirs, locate};
use crate::report::DetectMode;

const H: BuiltinHarness = BuiltinHarness::Codex;

/// A TOML value as JSON: a date-time as its text, a non-finite float as `null`.
pub(crate) fn toml_to_json(value: toml::Value) -> Value {
    match value {
        toml::Value::String(s) => Value::String(s),
        toml::Value::Integer(i) => Value::from(i),
        toml::Value::Float(f) => serde_json::Number::from_f64(f).map_or(Value::Null, Value::Number),
        toml::Value::Boolean(b) => Value::Bool(b),
        toml::Value::Datetime(d) => Value::String(d.to_string()),
        toml::Value::Array(items) => Value::Array(items.into_iter().map(toml_to_json).collect()),
        toml::Value::Table(t) => {
            Value::Object(t.into_iter().map(|(k, v)| (k, toml_to_json(v))).collect())
        }
    }
}

/// Parse TOML text into a JSON object.
///
/// # Errors
///
/// The parser's message, for text that is not TOML.
pub(crate) fn parse_toml(text: &str) -> Result<Json, String> {
    let table: toml::Table = toml::from_str(text).map_err(|e| e.message().to_owned())?;
    match js_ordered(toml_to_json(toml::Value::Table(table))) {
        Value::Object(map) => Ok(map),
        _ => Ok(Json::new()),
    }
}

/// Read and parse a TOML location, recording it.
fn read_toml(ctx: &ProviderContext, log: &mut SourceLog, loc: &Located) -> Option<Json> {
    let rank = Some(loc.scope.rank());
    let read = ctx.read_text(&loc.resolved);
    let TextRead::Parsed(text) = &read else {
        log.record(&loc.resolved, loc.scope, "config", &read, rank);
        return None;
    };
    match parse_toml(text) {
        Ok(value) => {
            log.record(&loc.resolved, loc.scope, "config", &read, rank);
            Some(value)
        }
        Err(e) => {
            let read = JsonRead::Error(format!("not valid TOML ({e})"));
            log.record(&loc.resolved, loc.scope, "config", &read, rank);
            None
        }
    }
}

pub(super) fn collect(ctx: &ProviderContext) -> ProviderResult {
    let mut log = SourceLog::default();
    let redact = !ctx.include_values;

    let mut configs: HashMap<Scope, Option<Json>> = HashMap::new();
    for loc in locate(ctx, H, R::Config) {
        let value = read_toml(ctx, &mut log, &loc);
        configs.insert(loc.scope, value);
    }

    let mut servers = Vec::new();
    for loc in locate(ctx, H, R::Mcp) {
        let config = configs.get(&loc.scope).and_then(Option::as_ref);
        let from = Origin {
            scope: loc.scope,
            origin: loc.scope.as_str().into(),
            source: loc.resolved.clone(),
        };
        servers.extend(parse_codex_mcp(
            config.and_then(|c| c.get("mcp_servers")),
            &from,
            redact,
        ));
    }

    // Trust is recorded in the user config, for user and project hooks alike.
    // In project mode that file is not read, so trust is unknown (`None`).
    let state = (ctx.mode == DetectMode::Full)
        .then(|| codex_hook_state(configs.get(&Scope::User).and_then(Option::as_ref)));
    let mut hooks = Vec::new();
    for loc in locate(ctx, H, R::Hooks) {
        let Some(doc) = log.json(ctx, &loc, Some(loc.scope.rank())) else {
            continue;
        };
        // Codex keys trust by the path it read, and by the real path behind a link.
        let paths: Vec<String> = match ctx.realpath(&loc.resolved) {
            Some(real) if real != loc.resolved => vec![loc.resolved.clone(), real],
            _ => vec![loc.resolved.clone()],
        };
        let from = Origin {
            scope: loc.scope,
            origin: loc.scope.as_str().into(),
            source: loc.resolved.clone(),
        };
        let trust = state.as_ref().map(|state| {
            move |event: &str, g: usize, h: usize, group: &Json, hook: &Json| {
                let keys: Vec<String> = paths
                    .iter()
                    .map(|p| format!("{p}:{}:{g}:{h}", snake_event(event)))
                    .collect();
                codex_trust(state, &keys, &codex_hook_hash(event, group, hook))
            }
        });
        hooks.extend(parse_nested_hooks(
            doc.get("hooks"),
            &from,
            trust
                .as_ref()
                .map(|f| f as &dyn Fn(&str, usize, usize, &Json, &Json) -> _),
        ));
    }

    let skills = locate(ctx, H, R::Skills)
        .iter()
        .flat_map(|l| {
            scan_skills(
                ctx,
                &l.resolved,
                &Provenance::own(l.scope),
                &ScanOptions::new(),
            )
        })
        .collect();

    ProviderResult {
        config_dirs: Some(config_dirs(ctx, H)),
        sources: Some(log.sources),
        skills: Some(skills),
        hooks: Some(hooks),
        mcp_servers: Some(mark_active(servers, |s| s.scope.rank(), true)),
        instructions: Some(scan_instructions(ctx, &locate(ctx, H, R::Instructions))),
        auth: Some(auth_evidence(
            ctx,
            &AuthSources {
                files: locate(ctx, H, R::Credentials)
                    .into_iter()
                    .map(|l| l.resolved)
                    .collect(),
                env: vec!["OPENAI_API_KEY".into(), "CODEX_API_KEY".into()],
                ..AuthSources::default()
            },
        )),
        diagnostics: Some(log.diagnostics),
        ..ProviderResult::default()
    }
}
