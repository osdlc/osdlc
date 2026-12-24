//! Scan skill, command and agent folders, and instruction files, into report
//! entries. Names, front matter descriptions and argument hints only; a body
//! only when the caller set `read_contents`.

use std::collections::HashSet;

use serde_json::Value;

use super::manifest::contains;
use super::sources::Located;
use crate::contract::{DirEntry, ProviderContext, TextRead};
use crate::frontmatter::{argument_hint_of, parse_frontmatter, split_frontmatter};
use crate::locations::{LocationKind, Scope};
use crate::path;
use crate::report::{Artifact, Instruction};

/// The reads the scanners make. A [`ProviderContext`] is one; the
/// [`crate::model`] plugin reader passes its own over the file system, so
/// both read a plugin the same way.
pub trait ArtifactReader {
    /// Read a text file.
    fn read_text(&self, path: &str) -> TextRead;
    /// A folder's entries, sorted by name; empty when it cannot be listed.
    fn list_dir(&self, path: &str) -> Vec<DirEntry>;
    /// The real path, or `None` when it does not resolve.
    fn realpath(&self, path: &str) -> Option<String>;
    /// Whether to return markdown bodies.
    fn read_contents(&self) -> bool;
}

impl ArtifactReader for ProviderContext {
    fn read_text(&self, path: &str) -> TextRead {
        ProviderContext::read_text(self, path)
    }
    fn list_dir(&self, path: &str) -> Vec<DirEntry> {
        ProviderContext::list_dir(self, path)
    }
    fn realpath(&self, path: &str) -> Option<String> {
        ProviderContext::realpath(self, path)
    }
    fn read_contents(&self) -> bool {
        self.read_contents
    }
}

/// Where an artifact came from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Provenance {
    /// The scope.
    pub scope: Scope,
    /// `user`, `project`, or `plugin:<id>`.
    pub origin: String,
    /// Whether a plugin manager put it there.
    pub manager_owned: bool,
}

impl Provenance {
    /// A harness's own artifact in `scope`.
    pub fn own(scope: Scope) -> Self {
        Self {
            scope,
            origin: scope.as_str().to_owned(),
            manager_owned: false,
        }
    }
}

/// Options shared by the scanners.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ScanOptions {
    /// A real path. A file whose real path is not inside it is not read or
    /// listed, so a symbolic link cannot carry a file from outside it into
    /// the report.
    pub within: Option<String>,
    /// Walk sub-folders too (Claude Code namespaces commands by sub-folder
    /// but invokes them by file name).
    pub recursive: bool,
    /// `false`: name a markdown file by its file name, whatever its front matter says.
    pub use_frontmatter_name: bool,
}

impl ScanOptions {
    /// The defaults: not recursive, named by front matter, no `within`.
    pub fn new() -> Self {
        Self {
            within: None,
            recursive: false,
            use_frontmatter_name: true,
        }
    }
}

fn artifact_of(
    ctx: &dyn ArtifactReader,
    p: &str,
    fallback_name: &str,
    from: &Provenance,
    options: &ScanOptions,
) -> Option<Artifact> {
    if let Some(within) = &options.within {
        let real = ctx.realpath(p)?;
        if !contains(within, &real) {
            return None;
        }
    }
    let TextRead::Parsed(text) = ctx.read_text(p) else {
        return None;
    };
    let fm = parse_frontmatter(&text).unwrap_or_default();
    let name = match fm.get("name") {
        Some(Value::String(n)) if !n.trim().is_empty() => n.trim().to_owned(),
        _ => fallback_name.to_owned(),
    };
    let description = fm
        .get("description")
        .and_then(Value::as_str)
        .map(|d| d.trim().to_owned());
    Some(Artifact {
        name,
        description,
        argument_hint: argument_hint_of(&fm),
        path: p.to_owned(),
        scope: from.scope,
        origin: from.origin.clone(),
        manager_owned: from.manager_owned,
        body: ctx.read_contents().then(|| {
            split_frontmatter(&text)
                .1
                .trim_start_matches('\n')
                .to_owned()
        }),
    })
}

/// Every `<dir>/<name>/SKILL.md`, named by its front matter `name`, else the folder name.
pub fn scan_skills(
    ctx: &dyn ArtifactReader,
    dir: &str,
    from: &Provenance,
    options: &ScanOptions,
) -> Vec<Artifact> {
    ctx.list_dir(dir)
        .into_iter()
        .filter(|e| e.is_directory)
        .filter_map(|e| {
            artifact_of(
                ctx,
                &path::join(dir, &[&e.name, "SKILL.md"]),
                &e.name,
                from,
                options,
            )
        })
        .collect()
}

/// True the first time a folder is seen, by real path. A symbolic link back
/// to a folder already walked would otherwise repeat its files, or never end.
fn first_visit(ctx: &dyn ArtifactReader, seen: &mut HashSet<String>, dir: &str) -> bool {
    seen.insert(ctx.realpath(dir).unwrap_or_else(|| dir.to_owned()))
}

/// Every `*.md` under `dir`, named by its front matter `name`, else the file
/// name without `.md`.
pub fn scan_markdown(
    ctx: &dyn ArtifactReader,
    dir: &str,
    from: &Provenance,
    options: &ScanOptions,
) -> Vec<Artifact> {
    fn walk(
        ctx: &dyn ArtifactReader,
        d: &str,
        from: &Provenance,
        options: &ScanOptions,
        seen: &mut HashSet<String>,
        out: &mut Vec<Artifact>,
    ) {
        if !first_visit(ctx, seen, d) {
            return;
        }
        for e in ctx.list_dir(d) {
            let abs = path::join(d, &[&e.name]);
            if e.is_directory && options.recursive {
                walk(ctx, &abs, from, options, seen, out);
            } else if e.is_file
                && let Some(fallback) = e.name.strip_suffix(".md")
            {
                let Some(mut a) = artifact_of(ctx, &abs, fallback, from, options) else {
                    continue;
                };
                if !options.use_frontmatter_name {
                    a.name = fallback.to_owned();
                }
                out.push(a);
            }
        }
    }
    let mut out = Vec::new();
    walk(ctx, dir, from, options, &mut HashSet::new(), &mut out);
    out
}

/// What one plugin folder holds.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PluginArtifacts {
    /// Skills.
    pub skills: Vec<Artifact>,
    /// Commands.
    pub commands: Vec<Artifact>,
    /// Agents.
    pub agents: Vec<Artifact>,
}

/// `artifacts` without any whose name an earlier one has.
fn first_by_name(artifacts: Vec<Artifact>) -> Vec<Artifact> {
    let mut seen = HashSet::new();
    artifacts
        .into_iter()
        .filter(|a| seen.insert(a.name.clone()))
        .collect()
}

/// The skills, commands and agents of the plugin folder at `root`: every
/// `skills/<name>/SKILL.md`; every `commands/<name>/SKILL.md` and flat
/// `commands/<name>.md` (not recursive); every `agents/*.md`. Skills, folder
/// commands and agents are named by their front matter `name`, else the
/// folder or file name; a flat command by its file name. Of skills, or of
/// commands, with one name the first is kept (by folder name; a folder
/// command before a flat one). A symbolic link is followed only while its
/// real path stays inside the real plugin root.
pub fn scan_plugin_artifacts(
    ctx: &dyn ArtifactReader,
    root: &str,
    from: &Provenance,
) -> PluginArtifacts {
    let within = ScanOptions {
        within: Some(ctx.realpath(root).unwrap_or_else(|| root.to_owned())),
        ..ScanOptions::new()
    };
    let commands_dir = path::join(root, &["commands"]);
    let mut commands = scan_skills(ctx, &commands_dir, from, &within);
    commands.extend(scan_markdown(
        ctx,
        &commands_dir,
        from,
        &ScanOptions {
            use_frontmatter_name: false,
            ..within.clone()
        },
    ));
    PluginArtifacts {
        skills: first_by_name(scan_skills(
            ctx,
            &path::join(root, &["skills"]),
            from,
            &within,
        )),
        commands: first_by_name(commands),
        agents: scan_markdown(ctx, &path::join(root, &["agents"]), from, &within),
    }
}

/// Instruction files at `locs`: a file location when it exists, a folder's
/// `.md` and `.mdc` files. In project mode a file whose link leads out of the
/// project is not listed.
pub fn scan_instructions(ctx: &ProviderContext, locs: &[Located]) -> Vec<Instruction> {
    fn walk(
        ctx: &ProviderContext,
        d: &str,
        scope: Scope,
        seen: &mut HashSet<String>,
        out: &mut Vec<Instruction>,
    ) {
        if !first_visit(ctx, seen, d) {
            return;
        }
        for e in ctx.list_dir(d) {
            let abs = path::join(d, &[&e.name]);
            if e.is_directory {
                walk(ctx, &abs, scope, seen, out);
            } else if e.is_file
                && (e.name.ends_with(".md") || e.name.ends_with(".mdc"))
                && ctx.exists(&abs)
            {
                out.push(Instruction { path: abs, scope });
            }
        }
    }
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for loc in locs {
        if loc.kind == LocationKind::Dir {
            walk(ctx, &loc.resolved, loc.scope, &mut seen, &mut out);
        } else if ctx.exists(&loc.resolved) && !ctx.is_directory(&loc.resolved) {
            out.push(Instruction {
                path: loc.resolved.clone(),
                scope: loc.scope,
            });
        }
    }
    out
}
