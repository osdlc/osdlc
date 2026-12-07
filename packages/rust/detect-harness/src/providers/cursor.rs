//! The Cursor provider: MCP servers, hooks, skill folders, instruction files
//! and sign-in evidence.
//!
//! Cursor's user folder is `~/.cursor`; it has no environment override. MCP
//! servers are the `mcpServers` of the user and project `mcp.json`; a project
//! server replaces a same-named user one. Hooks are the flat `hooks.json`
//! layout; Cursor has no approval step, so their trust is `None`. Plugins,
//! marketplaces and permissions are not read yet.

use crate::contract::{ProviderContext, ProviderResult};
use crate::harnesses::BuiltinHarness;
use crate::locations::LocationRole as R;
use crate::read::artifacts::{Provenance, ScanOptions, scan_instructions, scan_skills};
use crate::read::auth::{AuthSources, auth_evidence};
use crate::read::hooks::parse_flat_hooks;
use crate::read::mcp::{Origin, mark_active, parse_json_mcp};
use crate::read::sources::{SourceLog, config_dirs, locate};

const H: BuiltinHarness = BuiltinHarness::Cursor;

pub(super) fn collect(ctx: &ProviderContext) -> ProviderResult {
    let mut log = SourceLog::default();
    let redact = !ctx.include_values;

    let mut servers = Vec::new();
    for loc in locate(ctx, H, R::Mcp) {
        let doc = log.json(ctx, &loc, Some(loc.scope.rank()));
        let from = Origin {
            scope: loc.scope,
            origin: loc.scope.as_str().into(),
            source: loc.resolved.clone(),
        };
        servers.extend(parse_json_mcp(
            doc.as_ref().and_then(|d| d.get("mcpServers")),
            &from,
            redact,
        ));
    }

    let mut hooks = Vec::new();
    for loc in locate(ctx, H, R::Hooks) {
        let Some(doc) = log.json(ctx, &loc, Some(loc.scope.rank())) else {
            continue;
        };
        let from = Origin {
            scope: loc.scope,
            origin: loc.scope.as_str().into(),
            source: loc.resolved.clone(),
        };
        hooks.extend(parse_flat_hooks(doc.get("hooks"), &from));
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
                env: vec!["CURSOR_API_KEY".into()],
                ..AuthSources::default()
            },
        )),
        diagnostics: Some(log.diagnostics),
        ..ProviderResult::default()
    }
}
