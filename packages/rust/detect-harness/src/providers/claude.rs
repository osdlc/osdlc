//! The Claude Code provider: the full read.
//!
//! Settings come from four scopes, lowest precedence first: user
//! (`<config>/settings.json`), project (`.claude/settings.json`), local
//! (`.claude/settings.local.json`) and managed (`managed-settings.json` in the
//! system folder). A higher scope wins a single value (`defaultMode`, one
//! `enabledPlugins` entry); permission rules and hooks from every scope add up.
//!
//! MCP servers come from `managed-mcp.json`, the global state file
//! (`~/.claude.json`: its top-level `mcpServers` is the user scope, and
//! `projects[<root>].mcpServers` the local scope), `.mcp.json` (project) and
//! each enabled plugin. A server is `active` when Claude Code would start it
//! (see `mcp_active` for the unconfirmed rules):
//!   - a `.mcp.json` server needs approval: it is inactive when a
//!     `disabledMcpjsonServers` list names it, and otherwise active only when
//!     an `enabledMcpjsonServers` list names it or `enableAllProjectMcpServers`
//!     is true. The lists are read from every settings scope and from
//!     `projects[<root>]` of `~/.claude.json`;
//!   - when `managed-mcp.json` parses, only its servers are active;
//!   - of same-named active servers outside plugins, the one from the highest
//!     scope wins; of one plugin's same-named servers, the one declared last
//!     (`.mcp.json` first, then `plugin.json`'s `mcpServers` in order).
//!
//! Nothing else in `~/.claude.json` is reported; its `oauthAccount` key
//! counts as sign-in evidence by name only.
//!
//! Plugins come from the install registry (`plugins/installed_plugins.json`)
//! and the `enabledPlugins` of the settings; marketplaces from
//! `plugins/known_marketplaces.json` and `extraKnownMarketplaces`. A registry
//! record is reported when it applies here: user or managed scope, or a
//! project or local install for this project root or for the main checkout of
//! the linked worktree at it. When several records of one plugin apply, the
//! one from the highest scope is kept. The skills, commands, agents, hooks and
//! MCP servers of each enabled, installed plugin are read from its install
//! folder.
//!
//! `CLAUDE_CONFIG_DIR` moves the user folder.

use std::borrow::Cow;
use std::collections::HashSet;
use std::io;
use std::path::{Path, PathBuf};

use indexmap::IndexMap;
use serde_json::Value;
use typed_git::{
    CommonDirSource, DotGitKind, GitDirsFs, InvalidGitLink, ResolveGitDirsOptions, resolve_git_dirs,
};

use crate::contract::{JsonRead, ProviderContext, ProviderResult, TextRead};
use crate::harnesses::BuiltinHarness;
use crate::json::{Json, split_plugin_id, str_of, strings};
use crate::locations::{LocationRole as R, SCOPES, Scope};
use crate::path;
use crate::read::artifacts::{
    Provenance, ScanOptions, scan_instructions, scan_markdown, scan_plugin_artifacts, scan_skills,
};
use crate::read::auth::{AuthSources, auth_evidence};
use crate::read::hooks::{events_of, parse_nested_hooks};
use crate::read::manifest::{ManifestBlock, manifest_blocks, plugin_servers};
use crate::read::mcp::{Origin, mark_active, parse_json_mcp, servers_of};
use crate::read::redact::redact_url;
use crate::read::sources::{SourceLog, config_dirs, locate};
use crate::report::{
    Artifact, Hook, Marketplace, McpServer, PermissionKind, PermissionRule, Permissions, Plugin,
};

const H: BuiltinHarness = BuiltinHarness::Claude;

/// Whether two paths name the same folder, by text or by real path.
fn same_path(ctx: &ProviderContext, a: &str, b: &str) -> bool {
    if path::resolve(a) == path::resolve(b) {
        return true;
    }
    ctx.realpath(a)
        .is_some_and(|ra| Some(ra) == ctx.realpath(b))
}

/// Reads through the detection context, so project mode's limits hold. A
/// file that cannot be read is an error, which `main_checkout_of` answers as
/// `None`, as it does a missing one.
struct ContextFs<'a>(&'a ProviderContext);

fn as_str(p: &Path) -> Cow<'_, str> {
    p.to_string_lossy()
}

impl GitDirsFs for ContextFs<'_> {
    fn read_text(&self, p: &Path) -> io::Result<Option<String>> {
        match self.0.read_text(&as_str(p)) {
            TextRead::Parsed(text) => Ok(Some(text)),
            TextRead::Absent => Ok(None),
            TextRead::Error(error) => Err(io::Error::other(error)),
        }
    }

    fn is_directory(&self, p: &Path) -> io::Result<bool> {
        Ok(self.0.is_directory(&as_str(p)))
    }

    fn exists(&self, p: &Path) -> io::Result<bool> {
        Ok(self.0.exists(&as_str(p)))
    }

    fn realpath(&self, p: &Path) -> io::Result<Option<PathBuf>> {
        Ok(self.0.realpath(&as_str(p)).map(PathBuf::from))
    }
}

/// The main checkout, when `root` is a linked git worktree, else `None`. Read
/// from the `.git` file (`gitdir: <main>/.git/worktrees/<name>`) and that
/// folder's `commondir`, through the context's reads, by typed-git's
/// `resolve_git_dirs`, without running git. A file that cannot be read gives
/// `None`, as a missing one does.
fn main_checkout_of(ctx: &ProviderContext, root: &str) -> Option<String> {
    let fs = ContextFs(ctx);
    let opts = ResolveGitDirsOptions::new()
        .fs(&fs)
        .invalid(InvalidGitLink::None);
    let dirs = resolve_git_dirs(root, &opts).ok()??;
    if dirs.dot_git_kind != DotGitKind::File || dirs.common_dir_source != CommonDirSource::Commondir
    {
        return None;
    }
    dirs.main_checkout
        .map(|main| main.to_string_lossy().into_owned())
}

fn marketplace_of(
    name: &str,
    entry: Option<&Json>,
    scope: Scope,
    source: &str,
    redact: bool,
) -> Marketplace {
    let src = entry
        .and_then(|e| e.get("source"))
        .and_then(Value::as_object);
    let get = |key: &str| str_of(src.and_then(|s| s.get(key)));
    let url = get("url");
    Marketplace {
        name: name.to_owned(),
        source_kind: get("source"),
        path: get("path"),
        url: url.map(|u| if redact { redact_url(&u) } else { u }),
        repo: get("repo"),
        install_location: str_of(entry.and_then(|e| e.get("installLocation"))),
        scope,
        source: source.to_owned(),
    }
}

#[derive(Default)]
struct Contents {
    skills: Vec<Artifact>,
    commands: Vec<Artifact>,
    agents: Vec<Artifact>,
    hooks: Vec<Hook>,
    mcp_servers: Vec<McpServer>,
}

/// The objects among `blocks`, each with the file it came from: the file it
/// names, or the manifest for an inline one. A file is recorded in `log`.
fn record_blocks(
    log: &mut SourceLog,
    plugin: &Plugin,
    kind: &str,
    blocks: Vec<ManifestBlock>,
    manifest_path: &str,
) -> Vec<(Json, String)> {
    let mut out = Vec::new();
    for ManifestBlock { file, read } in blocks {
        if let Some(file) = &file {
            log.record(file, plugin.scope, kind, &read, None);
        }
        if let JsonRead::Parsed(object) = read {
            out.push((object, file.unwrap_or_else(|| manifest_path.to_owned())));
        }
    }
    out
}

/// What one installed plugin folder contributes.
fn read_plugin_folder(
    ctx: &ProviderContext,
    log: &mut SourceLog,
    plugin: &Plugin,
    root: &str,
) -> Contents {
    let origin = format!("plugin:{}", plugin.id);
    let from = Provenance {
        scope: plugin.scope,
        origin: origin.clone(),
        manager_owned: true,
    };
    let redact = !ctx.include_values;
    let origin_at = |source: &str| Origin {
        scope: plugin.scope,
        origin: origin.clone(),
        source: source.to_owned(),
    };

    let manifest_path = path::join(root, &[".claude-plugin", "plugin.json"]);
    let manifest_read = ctx.read_json(&manifest_path);
    log.record(
        &manifest_path,
        plugin.scope,
        "plugin-manifest",
        &manifest_read,
        None,
    );
    let manifest = manifest_read.value().cloned().unwrap_or_default();

    let hooks_path = path::join(root, &["hooks", "hooks.json"]);
    let hooks_read = ctx.read_json(&hooks_path);
    if hooks_read != JsonRead::Absent {
        log.record(&hooks_path, plugin.scope, "hooks", &hooks_read, None);
    }
    let mut hook_blocks: Vec<(Json, String)> = Vec::new();
    if let JsonRead::Parsed(v) = hooks_read {
        hook_blocks.push((v, hooks_path.clone()));
    }
    let named = manifest_blocks(ctx, root, manifest.get("hooks"), &hooks_path);
    hook_blocks.extend(record_blocks(log, plugin, "hooks", named, &manifest_path));
    let hooks = hook_blocks
        .iter()
        .flat_map(|(block, source)| {
            parse_nested_hooks(Some(&events_of(block)), &origin_at(source), None)
        })
        .collect();

    let mcp_path = path::join(root, &[".mcp.json"]);
    let mcp_read = ctx.read_json(&mcp_path);
    if mcp_read != JsonRead::Absent {
        log.record(&mcp_path, plugin.scope, "mcp", &mcp_read, None);
    }
    let mut mcp_servers = Vec::new();
    if let JsonRead::Parsed(v) = &mcp_read {
        let servers = plugin_servers(ctx, root, &mcp_path, v);
        mcp_servers.extend(parse_json_mcp(
            servers.as_ref(),
            &origin_at(&mcp_path),
            redact,
        ));
    }
    let named = manifest_blocks(ctx, root, manifest.get("mcpServers"), &mcp_path);
    for (block, source) in record_blocks(log, plugin, "mcp", named, &manifest_path) {
        mcp_servers.extend(parse_json_mcp(
            Some(&servers_of(&block)),
            &origin_at(&source),
            redact,
        ));
    }
    // Of one plugin's same-named servers, Claude Code keeps the one declared last.
    let mut names = HashSet::new();
    for s in mcp_servers.iter_mut().rev() {
        s.active = names.insert(s.name.clone());
    }

    let found = scan_plugin_artifacts(ctx, root, &from);
    Contents {
        skills: found.skills,
        commands: found.commands,
        agents: found.agents,
        hooks,
        mcp_servers,
    }
}

/// What decides whether Claude Code starts an MCP server.
struct McpGate {
    /// `.mcp.json` servers named in an `enabledMcpjsonServers` list.
    approved: HashSet<String>,
    /// `.mcp.json` servers named in a `disabledMcpjsonServers` list.
    rejected: HashSet<String>,
    /// The effective `enableAllProjectMcpServers`.
    approve_all: bool,
    /// Whether `managed-mcp.json` parsed.
    managed_only: bool,
}

/// Set `active` on the scoped servers and the plugin servers. The settings
/// follow Claude Code's documentation. Not confirmed against its code: that a
/// rejection beats an approval, that a server not approved does not hide a
/// same-named one from a lower scope, and that `managed-mcp.json` turns off
/// plugin servers too.
fn mcp_active(scoped: Vec<McpServer>, plugin: Vec<McpServer>, gate: &McpGate) -> Vec<McpServer> {
    let approval = |s: &McpServer| {
        if s.scope != Scope::Project {
            return s.active;
        }
        if gate.rejected.contains(&s.name) {
            return false;
        }
        gate.approve_all || gate.approved.contains(&s.name)
    };
    let gated = scoped
        .into_iter()
        .map(|s| McpServer {
            active: if gate.managed_only && s.scope != Scope::Managed {
                false
            } else {
                approval(&s)
            },
            ..s
        })
        .collect();
    let mut out = mark_active(gated, |s| s.scope.rank(), false);
    // Plugin servers are namespaced by their plugin, so they never replace another scope's.
    out.extend(plugin.into_iter().map(|s| McpServer {
        active: s.active && !gate.managed_only,
        ..s
    }));
    out
}

/// One `enabledPlugins` entry: its value and the settings file that set it.
struct Enabled {
    enabled: bool,
    scope: Scope,
    source: String,
}

#[allow(clippy::too_many_lines)]
pub(super) fn collect(ctx: &ProviderContext) -> ProviderResult {
    let mut log = SourceLog::default();
    let redact = !ctx.include_values;

    // Settings, lowest precedence first.
    let mut setting_locs = locate(ctx, H, R::Settings);
    setting_locs.sort_by_key(|l| l.scope.rank());
    let settings: Vec<(Scope, String, Json)> = setting_locs
        .iter()
        .filter_map(|loc| {
            let value = log.json(ctx, loc, Some(loc.scope.rank()))?;
            Some((loc.scope, loc.resolved.clone(), value))
        })
        .collect();

    let mut rules = Vec::new();
    let mut default_mode = None;
    let mut default_mode_source = None;
    let mut enabled: IndexMap<String, Enabled> = IndexMap::new();
    let mut marketplaces = Vec::new();
    let mut hooks = Vec::new();
    // `.mcp.json` approval, from every scope; the global state file adds its own below.
    let mut approved = HashSet::new();
    let mut rejected = HashSet::new();
    let mut approve_all = false;
    for (scope, source, value) in &settings {
        let perms = value.get("permissions").and_then(Value::as_object);
        for (kind, key) in [
            (PermissionKind::Allow, "allow"),
            (PermissionKind::Deny, "deny"),
            (PermissionKind::Ask, "ask"),
        ] {
            for rule in strings(perms.and_then(|p| p.get(key))) {
                rules.push(PermissionRule {
                    kind,
                    rule,
                    scope: *scope,
                    source: source.clone(),
                });
            }
        }
        if let Some(mode) = str_of(perms.and_then(|p| p.get("defaultMode")))
            .or_else(|| str_of(value.get("defaultMode")))
        {
            default_mode = Some(mode);
            default_mode_source = Some(source.clone());
        }
        if let Some(Value::Object(map)) = value.get("enabledPlugins") {
            for (id, on) in map {
                if let Value::Bool(on) = on {
                    enabled.insert(
                        id.clone(),
                        Enabled {
                            enabled: *on,
                            scope: *scope,
                            source: source.clone(),
                        },
                    );
                }
            }
        }
        if let Some(Value::Object(map)) = value.get("extraKnownMarketplaces") {
            for (name, raw) in map {
                marketplaces.push(marketplace_of(
                    name,
                    raw.as_object(),
                    *scope,
                    source,
                    redact,
                ));
            }
        }
        let from = Origin {
            scope: *scope,
            origin: scope.as_str().into(),
            source: source.clone(),
        };
        hooks.extend(parse_nested_hooks(value.get("hooks"), &from, None));
        approved.extend(strings(value.get("enabledMcpjsonServers")));
        rejected.extend(strings(value.get("disabledMcpjsonServers")));
        // The highest scope that sets it wins.
        if let Some(Value::Bool(all)) = value.get("enableAllProjectMcpServers") {
            approve_all = *all;
        }
    }

    // The global state file holds user and local MCP servers and the sign-in key.
    let global_loc = locate(ctx, H, R::GlobalState).into_iter().next();
    let global = global_loc.as_ref().and_then(|l| log.json(ctx, l, None));
    let projects = global
        .as_ref()
        .and_then(|g| g.get("projects"))
        .and_then(Value::as_object);
    // The file can name hundreds of projects, so match by text against the root and its real path.
    let roots = [
        ctx.project_root.clone(),
        ctx.realpath(&ctx.project_root)
            .unwrap_or_else(|| ctx.project_root.clone()),
    ];
    let project_entry = projects.and_then(|p| {
        p.iter()
            .find(|(k, _)| roots.contains(&path::resolve(k)))
            .and_then(|(_, v)| v.as_object())
    });

    let mut servers = Vec::new();
    let mut managed_mcp = false;
    for loc in locate(ctx, H, R::Mcp) {
        let from = Origin {
            scope: loc.scope,
            origin: loc.scope.as_str().into(),
            source: loc.resolved.clone(),
        };
        match loc.scope {
            Scope::User => servers.extend(parse_json_mcp(
                global.as_ref().and_then(|g| g.get("mcpServers")),
                &from,
                redact,
            )),
            Scope::Local => servers.extend(parse_json_mcp(
                project_entry.and_then(|p| p.get("mcpServers")),
                &from,
                redact,
            )),
            _ => {
                let value = log.json(ctx, &loc, Some(loc.scope.rank()));
                if loc.scope == Scope::Managed && value.is_some() {
                    managed_mcp = true;
                }
                servers.extend(parse_json_mcp(
                    value.as_ref().and_then(|v| v.get("mcpServers")),
                    &from,
                    redact,
                ));
            }
        }
    }

    // Plugins: the install registry, joined to the effective `enabledPlugins`.
    let mut plugins: Vec<Plugin> = Vec::new();
    let registry_loc = locate(ctx, H, R::PluginRegistry).into_iter().next();
    let registry_read = registry_loc.as_ref().map(|l| ctx.read_json(&l.resolved));
    if let (Some(loc), Some(read)) = (&registry_loc, &registry_read) {
        log.record(&loc.resolved, loc.scope, loc.role.as_str(), read, None);
    }
    let registry = registry_read.as_ref().and_then(JsonRead::value);
    // A project-scoped install made in the main checkout also applies in its linked worktrees.
    let main_checkout = main_checkout_of(ctx, &ctx.project_root);
    if let (Some(Value::Object(entries)), Some(registry_loc)) =
        (registry.and_then(|r| r.get("plugins")), &registry_loc)
    {
        for (id, value) in entries {
            // One row per plugin: of the records that apply here, the highest scope's.
            let records: Vec<&Value> = match value {
                Value::Array(items) => items.iter().collect(),
                v => vec![v],
            };
            let mut best: Option<(&Json, Scope, Option<String>)> = None;
            for raw in records {
                let Some(rec) = raw.as_object() else {
                    continue;
                };
                let scope = SCOPES
                    .into_iter()
                    .find(|s| rec.get("scope").and_then(Value::as_str) == Some(s.as_str()))
                    .unwrap_or(Scope::User);
                let project_path = str_of(rec.get("projectPath"));
                let applies_here = matches!(scope, Scope::User | Scope::Managed)
                    || project_path.as_deref().is_some_and(|pp| {
                        same_path(ctx, pp, &ctx.project_root)
                            || main_checkout
                                .as_deref()
                                .is_some_and(|main| same_path(ctx, pp, main))
                    });
                if !applies_here {
                    continue;
                }
                if best
                    .as_ref()
                    .is_none_or(|(_, b, _)| scope.rank() > b.rank())
                {
                    best = Some((rec, scope, project_path));
                }
            }
            let Some((rec, scope, project_path)) = best else {
                continue;
            };
            let on = enabled.get(id);
            let (name, marketplace) = split_plugin_id(id);
            plugins.push(Plugin {
                id: id.clone(),
                name,
                marketplace,
                scope,
                project_path,
                version: str_of(rec.get("version")),
                install_path: str_of(rec.get("installPath")),
                git_commit_sha: str_of(rec.get("gitCommitSha")),
                installed: Some(true),
                enabled: on.map(|o| o.enabled),
                enabled_source: on.map(|o| o.source.clone()),
                source: registry_loc.resolved.clone(),
            });
        }
    }
    // Plugins named in settings with no install record that applies here.
    let registry_known = registry_read
        .as_ref()
        .is_some_and(|r| !matches!(r, JsonRead::Error(_)));
    for (id, on) in &enabled {
        if plugins.iter().any(|p| &p.id == id) {
            continue;
        }
        let (name, marketplace) = split_plugin_id(id);
        plugins.push(Plugin {
            id: id.clone(),
            name,
            marketplace,
            scope: on.scope,
            project_path: None,
            version: None,
            install_path: None,
            git_commit_sha: None,
            installed: registry_known.then_some(false),
            enabled: Some(on.enabled),
            enabled_source: Some(on.source.clone()),
            source: on.source.clone(),
        });
    }

    if let Some(market_loc) = locate(ctx, H, R::MarketplaceRegistry).into_iter().next()
        && let Some(known) = log.json(ctx, &market_loc, None)
    {
        for (name, raw) in &known {
            marketplaces.push(marketplace_of(
                name,
                raw.as_object(),
                Scope::User,
                &market_loc.resolved,
                redact,
            ));
        }
    }

    // Skills, commands and agents: user and project folders, then each enabled plugin.
    let mut skills: Vec<Artifact> = locate(ctx, H, R::Skills)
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
    let command_options = ScanOptions {
        recursive: true,
        use_frontmatter_name: false,
        within: None,
    };
    let mut commands: Vec<Artifact> = locate(ctx, H, R::Commands)
        .iter()
        .flat_map(|l| {
            scan_markdown(
                ctx,
                &l.resolved,
                &Provenance::own(l.scope),
                &command_options,
            )
        })
        .collect();
    let mut agents: Vec<Artifact> = locate(ctx, H, R::Agents)
        .iter()
        .flat_map(|l| {
            scan_markdown(
                ctx,
                &l.resolved,
                &Provenance::own(l.scope),
                &ScanOptions::new(),
            )
        })
        .collect();
    let mut plugin_servers = Vec::new();
    for plugin in &plugins {
        let (Some(true), Some(install_path)) = (plugin.enabled, &plugin.install_path) else {
            continue;
        };
        if !ctx.is_directory(install_path) {
            log.warn(
                format!("{}: install folder is missing", plugin.id),
                Some(install_path.clone()),
            );
            continue;
        }
        let c = read_plugin_folder(ctx, &mut log, plugin, install_path);
        skills.extend(c.skills);
        commands.extend(c.commands);
        agents.extend(c.agents);
        hooks.extend(c.hooks);
        plugin_servers.extend(c.mcp_servers);
    }

    let mut keys = Vec::new();
    if let Some(l) = &global_loc {
        keys.push((l.resolved.clone(), "oauthAccount".to_owned()));
    }
    let auth = auth_evidence(
        ctx,
        &AuthSources {
            files: locate(ctx, H, R::Credentials)
                .into_iter()
                .map(|l| l.resolved)
                .collect(),
            keys,
            env: vec!["ANTHROPIC_API_KEY".into(), "CLAUDE_CODE_OAUTH_TOKEN".into()],
        },
    );
    approved.extend(strings(
        project_entry.and_then(|p| p.get("enabledMcpjsonServers")),
    ));
    rejected.extend(strings(
        project_entry.and_then(|p| p.get("disabledMcpjsonServers")),
    ));
    let gate = McpGate {
        approved,
        rejected,
        approve_all,
        managed_only: managed_mcp,
    };

    ProviderResult {
        config_dirs: Some(config_dirs(ctx, H)),
        sources: Some(log.sources),
        plugins: Some(plugins),
        marketplaces: Some(marketplaces),
        skills: Some(skills),
        commands: Some(commands),
        agents: Some(agents),
        hooks: Some(hooks),
        mcp_servers: Some(mcp_active(servers, plugin_servers, &gate)),
        permissions: Some(Permissions {
            rules,
            default_mode,
            default_mode_source,
        }),
        instructions: Some(scan_instructions(ctx, &locate(ctx, H, R::Instructions))),
        auth: Some(auth),
        diagnostics: Some(log.diagnostics),
        ..ProviderResult::default()
    }
}
