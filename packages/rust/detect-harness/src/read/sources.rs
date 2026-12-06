//! Location lookup and source bookkeeping shared by the built-in providers.

use std::collections::HashSet;

use crate::contract::{JsonRead, ProviderContext, TextRead};
use crate::harnesses::BuiltinHarness;
use crate::json::Json;
use crate::locations::{
    LocationContext, LocationKind, LocationRole, Scope, resolve_bases, resolve_locations,
};
use crate::report::{ConfigDir, DetectMode, Diagnostic, Source, SourceStatus};

/// The scopes `ctx.mode` may read.
pub fn scopes_for(ctx: &ProviderContext) -> &'static [Scope] {
    match ctx.mode {
        DetectMode::Project => &[Scope::Project, Scope::Local],
        DetectMode::Full => &[Scope::Managed, Scope::User, Scope::Project, Scope::Local],
    }
}

/// The [`LocationContext`] of `ctx`.
pub fn location_context(ctx: &ProviderContext) -> LocationContext {
    LocationContext {
        home: ctx.home.clone(),
        env: ctx.env.clone(),
        platform: Some(ctx.platform.clone()),
        system_root: Some(ctx.system_root.clone()),
        project_root: Some(ctx.project_root.clone()),
    }
}

/// A resolved location with its path known.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Located {
    /// What it holds.
    pub role: LocationRole,
    /// Its scope.
    pub scope: Scope,
    /// A file or a folder.
    pub kind: LocationKind,
    /// The path.
    pub resolved: String,
}

/// The locations of `harness` with `role` that this mode may read, resolved,
/// in table order.
pub fn locate(ctx: &ProviderContext, harness: BuiltinHarness, role: LocationRole) -> Vec<Located> {
    let scopes = scopes_for(ctx);
    resolve_locations(harness, &location_context(ctx))
        .unwrap_or_default()
        .into_iter()
        .filter_map(|l| {
            let resolved = l.resolved?;
            (l.location.role == role && scopes.contains(&l.location.scope)).then_some(Located {
                role,
                scope: l.location.scope,
                kind: l.location.kind,
                resolved,
            })
        })
        .collect()
}

/// The harness's base folders, with existence; none in `project` mode.
pub fn config_dirs(ctx: &ProviderContext, harness: BuiltinHarness) -> Vec<ConfigDir> {
    if ctx.mode == DetectMode::Project {
        return Vec::new();
    }
    resolve_bases(harness, &location_context(ctx))
        .unwrap_or_default()
        .into_iter()
        .filter_map(|b| {
            let path = b.path?;
            Some(ConfigDir {
                exists: ctx.is_directory(&path),
                name: b.name,
                path,
                env_var: b.env_var,
            })
        })
        .collect()
}

/// A read, as [`SourceLog::record`] takes it.
pub trait Read {
    /// The status.
    fn status(&self) -> SourceStatus;
    /// The error, if any.
    fn error(&self) -> Option<&str>;
}

impl Read for TextRead {
    fn status(&self) -> SourceStatus {
        TextRead::status(self)
    }
    fn error(&self) -> Option<&str> {
        TextRead::error(self)
    }
}

impl Read for JsonRead {
    fn status(&self) -> SourceStatus {
        JsonRead::status(self)
    }
    fn error(&self) -> Option<&str> {
        JsonRead::error(self)
    }
}

/// Collects the sources and diagnostics of one provider run.
#[derive(Debug, Default)]
pub struct SourceLog {
    /// The sources, in the order read.
    pub sources: Vec<Source>,
    /// The diagnostics.
    pub diagnostics: Vec<Diagnostic>,
    seen: HashSet<(String, String)>,
}

impl SourceLog {
    /// Record a read once per path and kind; an error also becomes a warning.
    pub fn record(
        &mut self,
        path: &str,
        scope: Scope,
        kind: &str,
        read: &dyn Read,
        rank: Option<i64>,
    ) {
        if !self.seen.insert((kind.to_owned(), path.to_owned())) {
            return;
        }
        let error = read.error().map(str::to_owned);
        self.sources.push(Source {
            path: path.to_owned(),
            scope,
            kind: kind.to_owned(),
            status: read.status(),
            error: error.clone(),
            rank,
        });
        if let Some(error) = error {
            self.warn(format!("{path}: {error}"), Some(path.to_owned()));
        }
    }

    /// Add a warning.
    pub fn warn(&mut self, message: String, source: Option<String>) {
        self.diagnostics.push(Diagnostic::warning(message, source));
    }

    /// Read a JSON location and record it. The value when it parsed, else `None`.
    pub fn json(
        &mut self,
        ctx: &ProviderContext,
        loc: &Located,
        rank: Option<i64>,
    ) -> Option<Json> {
        let read = ctx.read_json(&loc.resolved);
        self.record(&loc.resolved, loc.scope, loc.role.as_str(), &read, rank);
        match read {
            JsonRead::Parsed(v) => Some(v),
            _ => None,
        }
    }
}
