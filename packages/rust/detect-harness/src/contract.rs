//! The provider contract: the extension point, a small object per harness.
//!
//! A provider reads one harness. The built-ins are ordinary providers, so a
//! caller can add a harness by passing [`DetectOptions::providers`].
//!
//! Two rules keep providers correct and testable:
//!
//!   1. They never read the file system or spawn directly. Every read goes
//!      through the [`ProviderContext`], which enforces `project` mode (no read
//!      outside the project) and is what tests replace.
//!   2. They never report their own install. [`crate::detect`] looks the
//!      declared `binary` up, so a provider cannot misreport whether its
//!      program exists.

use std::collections::HashMap;
use std::fmt;
use std::io::ErrorKind;
use std::path::Path;
use std::sync::{Arc, Mutex};

use command_seam::{CommandRunner, ProcessGroups};
use path_guard::Guard;
use serde_json::Value;

use crate::json::{Json, js_ordered};
use crate::locations::Env;
use crate::path;
use crate::platform::Platform;
use crate::report::{
    Artifact, Auth, ConfigDir, DetectMode, Diagnostic, Hook, Instruction, Marketplace, McpServer,
    Permissions, Plugin, ReportStatus, Source, SourceStatus,
};

/// Whether a provider must run a program to do its job. A built-in is `Parse`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum ProviderKind {
    /// Reads files only.
    #[default]
    Parse,
    /// Runs a program; skipped unless `allow_exec`.
    Exec,
}

/// One entry of a folder listing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirEntry {
    /// The name.
    pub name: String,
    /// A file, or a link to one.
    pub is_file: bool,
    /// A folder, or a link to one.
    pub is_directory: bool,
}

/// A text file, read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TextRead {
    /// Not there.
    Absent,
    /// Its text. Bytes that are not UTF-8 read as U+FFFD, as Node reads them.
    Parsed(String),
    /// There, but unreadable.
    Error(String),
}

/// A JSON file, read: absent, parsed (an object), or an error with its message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JsonRead {
    /// Not there.
    Absent,
    /// The object, keys in file order (array-index keys first, as JavaScript holds them).
    Parsed(Json),
    /// Unreadable, not JSON, or not an object.
    Error(String),
}

impl TextRead {
    /// The status a [`Source`] records.
    pub fn status(&self) -> SourceStatus {
        match self {
            TextRead::Absent => SourceStatus::Absent,
            TextRead::Parsed(_) => SourceStatus::Parsed,
            TextRead::Error(_) => SourceStatus::Error,
        }
    }

    /// The error, for [`TextRead::Error`].
    pub fn error(&self) -> Option<&str> {
        match self {
            TextRead::Error(e) => Some(e),
            _ => None,
        }
    }
}

impl JsonRead {
    /// The status a [`Source`] records.
    pub fn status(&self) -> SourceStatus {
        match self {
            JsonRead::Absent => SourceStatus::Absent,
            JsonRead::Parsed(_) => SourceStatus::Parsed,
            JsonRead::Error(_) => SourceStatus::Error,
        }
    }

    /// The error, for [`JsonRead::Error`].
    pub fn error(&self) -> Option<&str> {
        match self {
            JsonRead::Error(e) => Some(e),
            _ => None,
        }
    }

    /// The object, for [`JsonRead::Parsed`].
    pub fn value(&self) -> Option<&Json> {
        match self {
            JsonRead::Parsed(v) => Some(v),
            _ => None,
        }
    }
}

/// `PATH` lookup for [`DetectOptions::which`]: the path, `None` when not
/// found, or an error, which the report keeps as a warning.
pub type WhichFn = Arc<dyn Fn(&str) -> Result<Option<String>, String> + Send + Sync>;

/// Builds the runner for a binary path, for [`DetectOptions::make_runner`].
pub type RunnerFactory = Arc<dyn Fn(&str) -> Box<dyn CommandRunner> + Send + Sync>;

/// `running <binary> needs allow_exec`: [`ProviderContext::runner`] without `allow_exec`.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("running {0} needs allowExec")]
pub struct ExecNotAllowed(pub String);

struct Shared {
    texts: Mutex<HashMap<String, TextRead>>,
    jsons: Mutex<HashMap<String, JsonRead>>,
    which: WhichFn,
    make_runner: RunnerFactory,
    abs_root: String,
}

/// Everything a provider may read: the paths, the environment and the
/// file-reading functions. Reads go through here so that project mode and
/// tests can control them. Cheap to clone; clones share the memoized reads.
#[derive(Clone)]
pub struct ProviderContext {
    /// The provider's id.
    pub harness: String,
    /// Absolute.
    pub project_root: String,
    /// `None` in `project` mode.
    pub home: Option<String>,
    /// The environment.
    pub env: Env,
    /// The platform.
    pub platform: Platform,
    /// The file-system root for system paths (`/`).
    pub system_root: String,
    /// How detection runs.
    pub mode: DetectMode,
    /// Whether programs may run.
    pub allow_exec: bool,
    /// Return markdown bodies of skills, commands and agents.
    pub read_contents: bool,
    /// Keep MCP values as written: `env` and header values, URL credentials
    /// and secret-looking `args`.
    pub include_values: bool,
    /// Stops the `--version` run when stopped: the counterpart of the
    /// TypeScript package's `signal`.
    pub process_groups: ProcessGroups,
    shared: Arc<Shared>,
}

impl fmt::Debug for ProviderContext {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ProviderContext")
            .field("harness", &self.harness)
            .field("project_root", &self.project_root)
            .field("home", &self.home)
            .field("platform", &self.platform)
            .field("system_root", &self.system_root)
            .field("mode", &self.mode)
            .field("allow_exec", &self.allow_exec)
            .field("read_contents", &self.read_contents)
            .field("include_values", &self.include_values)
            .finish_non_exhaustive()
    }
}

/// What [`ProviderContext::new`] is built from.
pub struct ContextArgs {
    /// Absolute.
    pub project_root: String,
    /// `None` in `project` mode.
    pub home: Option<String>,
    /// The environment.
    pub env: Env,
    /// The platform.
    pub platform: Platform,
    /// The file-system root for system paths.
    pub system_root: String,
    /// How detection runs.
    pub mode: DetectMode,
    /// Whether programs may run.
    pub allow_exec: bool,
    /// Return markdown bodies.
    pub read_contents: bool,
    /// Keep MCP values as written.
    pub include_values: bool,
    /// `PATH` lookup.
    pub which: WhichFn,
    /// Builds a runner for a binary path.
    pub make_runner: RunnerFactory,
    /// Stops the `--version` run.
    pub process_groups: ProcessGroups,
}

/// A read error as Node words the common ones, so reports match the
/// TypeScript package's; others as the OS words them.
fn io_message(err: &std::io::Error, path: &str) -> String {
    match err.kind() {
        ErrorKind::IsADirectory => "EISDIR: illegal operation on a directory, read".into(),
        ErrorKind::PermissionDenied => format!("EACCES: permission denied, open '{path}'"),
        _ => err.to_string(),
    }
}

impl ProviderContext {
    /// The shared context; [`ProviderContext::for_harness`] gives each provider its view.
    pub fn new(args: ContextArgs) -> Self {
        let abs_root = path::resolve(&args.project_root);
        Self {
            harness: String::new(),
            project_root: args.project_root,
            home: args.home,
            env: args.env,
            platform: args.platform,
            system_root: args.system_root,
            mode: args.mode,
            allow_exec: args.allow_exec,
            read_contents: args.read_contents,
            include_values: args.include_values,
            process_groups: args.process_groups,
            shared: Arc::new(Shared {
                texts: Mutex::new(HashMap::new()),
                jsons: Mutex::new(HashMap::new()),
                which: args.which,
                make_runner: args.make_runner,
                abs_root,
            }),
        }
    }

    /// This context as the provider `harness` sees it.
    pub fn for_harness(&self, harness: &str) -> Self {
        Self {
            harness: harness.to_owned(),
            ..self.clone()
        }
    }

    /// In `project` mode a path must be inside the root once both are reduced
    /// to the real path of what exists, so a symbolic link out of the project,
    /// at the path or above it, is not followed.
    fn allowed(&self, p: &str) -> bool {
        self.mode == DetectMode::Full
            || Guard::std()
                .contains(
                    Path::new(&self.shared.abs_root),
                    Path::new(&path::resolve(p)),
                )
                .unwrap_or(false)
    }

    /// Read a text file. Memoized for one [`crate::detect`] call.
    pub fn read_text(&self, p: &str) -> TextRead {
        let key = path::resolve(p);
        if let Some(hit) = self.lock_texts().get(&key) {
            return hit.clone();
        }
        let read = if self.allowed(&key) {
            match std::fs::read(&key) {
                Ok(bytes) => TextRead::Parsed(String::from_utf8_lossy(&bytes).into_owned()),
                Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => {
                    TextRead::Absent
                }
                Err(e) => TextRead::Error(io_message(&e, &key)),
            }
        } else {
            TextRead::Absent
        };
        self.lock_texts().insert(key, read.clone());
        read
    }

    /// Read a JSON file that must hold an object. Memoized for one [`crate::detect`] call.
    pub fn read_json(&self, p: &str) -> JsonRead {
        let key = path::resolve(p);
        if let Some(hit) = self.lock_jsons().get(&key) {
            return hit.clone();
        }
        let read = match self.read_text(&key) {
            TextRead::Absent => JsonRead::Absent,
            TextRead::Error(e) => JsonRead::Error(e),
            TextRead::Parsed(text) => match serde_json::from_str::<Value>(&text) {
                Ok(v) => match js_ordered(v) {
                    Value::Object(map) => JsonRead::Parsed(map),
                    _ => JsonRead::Error("not a JSON object".into()),
                },
                Err(e) => JsonRead::Error(format!("not valid JSON ({e})")),
            },
        };
        self.lock_jsons().insert(key, read.clone());
        read
    }

    fn lock_texts(&self) -> std::sync::MutexGuard<'_, HashMap<String, TextRead>> {
        self.shared
            .texts
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn lock_jsons(&self) -> std::sync::MutexGuard<'_, HashMap<String, JsonRead>> {
        self.shared
            .jsons
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Whether `p` exists (following links).
    pub fn exists(&self, p: &str) -> bool {
        self.allowed(p) && Path::new(p).exists()
    }

    /// Whether `p` is a folder (following links).
    pub fn is_directory(&self, p: &str) -> bool {
        self.allowed(p) && Path::new(p).is_dir()
    }

    /// A folder's entries, sorted by name; empty when it cannot be listed.
    pub fn list_dir(&self, p: &str) -> Vec<DirEntry> {
        if !self.allowed(p) {
            return Vec::new();
        }
        list_dir(p).unwrap_or_default()
    }

    /// The real path, or `None` when it does not resolve.
    pub fn realpath(&self, p: &str) -> Option<String> {
        if !self.allowed(p) {
            return None;
        }
        realpath(p)
    }

    /// `PATH` lookup, no subprocess.
    ///
    /// # Errors
    ///
    /// What a [`DetectOptions::which`] returns.
    pub fn which(&self, binary: &str) -> Result<Option<String>, String> {
        (self.shared.which)(binary)
    }

    /// A runner for `binary`.
    ///
    /// # Errors
    ///
    /// Unless `allow_exec` is set.
    pub fn runner(&self, binary: &str) -> Result<Box<dyn CommandRunner>, ExecNotAllowed> {
        if !self.allow_exec {
            return Err(ExecNotAllowed(binary.to_owned()));
        }
        Ok((self.shared.make_runner)(binary))
    }
}

/// The real path of `p`, or `None`.
pub(crate) fn realpath(p: &str) -> Option<String> {
    std::fs::canonicalize(p)
        .ok()
        .map(|r| r.to_string_lossy().into_owned())
}

/// A folder's entries, following links, sorted by name.
pub(crate) fn list_dir(p: &str) -> std::io::Result<Vec<DirEntry>> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(p)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let ft = entry.file_type()?;
        let (mut is_file, mut is_directory) = (ft.is_file(), ft.is_dir());
        if ft.is_symlink() {
            // Follow a link to learn what it points at; a dangling one is neither.
            match std::fs::metadata(entry.path()) {
                Ok(m) => {
                    is_file = m.is_file();
                    is_directory = m.is_dir();
                }
                Err(_) => {
                    is_file = false;
                    is_directory = false;
                }
            }
        }
        out.push(DirEntry {
            name,
            is_file,
            is_directory,
        });
    }
    out.sort_by(|a, b| crate::collate::locale_cmp(&a.name, &b.name));
    Ok(out)
}

/// What a provider returns; [`crate::detect`] fills every field it leaves
/// out with an empty value.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
#[allow(missing_docs)]
pub struct ProviderResult {
    /// `None`: `ok` when the program, a folder or a parsed file was found.
    pub status: Option<ReportStatus>,
    pub config_dirs: Option<Vec<ConfigDir>>,
    pub sources: Option<Vec<Source>>,
    pub plugins: Option<Vec<Plugin>>,
    pub marketplaces: Option<Vec<Marketplace>>,
    pub skills: Option<Vec<Artifact>>,
    pub commands: Option<Vec<Artifact>>,
    pub agents: Option<Vec<Artifact>>,
    pub hooks: Option<Vec<Hook>>,
    pub mcp_servers: Option<Vec<McpServer>>,
    pub permissions: Option<Permissions>,
    pub instructions: Option<Vec<Instruction>>,
    pub auth: Option<Auth>,
    pub diagnostics: Option<Vec<Diagnostic>>,
}

/// The error a provider's [`HarnessProvider::collect`] returns; its message
/// becomes the report's error diagnostic.
pub type ProviderError = Box<dyn std::error::Error + Send + Sync>;

/// A reader for one harness. Pass your own in [`DetectOptions::providers`]
/// to add a harness or replace a built-in one.
pub trait HarnessProvider: Send + Sync {
    /// Stable id; becomes [`crate::HarnessReport::harness`]. The built-ins use
    /// the ids of [`crate::BUILTIN_HARNESSES`].
    fn id(&self) -> &str;
    /// The display name.
    fn label(&self) -> &str;
    /// Whether it must run a program.
    fn kind(&self) -> ProviderKind {
        ProviderKind::Parse
    }
    /// The CLI to look for on `PATH`. [`crate::detect`] probes it; the provider never does.
    fn binary(&self) -> Option<&str> {
        None
    }
    /// App bundles that also count as an install, as templates (`~/…`,
    /// `{system}/…`, `{project}/…`). A `{<base>}` template needs a built-in id.
    fn app_bundles(&self) -> &[String] {
        &[]
    }
    /// Read the harness. Return status `Absent` when nothing is there; or
    /// leave it `None`, and [`crate::detect`] reports `ok` when the program,
    /// a folder or a parsed file was found.
    ///
    /// # Errors
    ///
    /// Any; the report becomes an `error` report and the others are kept.
    fn collect(&self, ctx: &ProviderContext) -> Result<ProviderResult, ProviderError>;
}

/// Options for [`crate::detect`]. Every option has a default.
#[derive(Clone, Default)]
pub struct DetectOptions {
    /// Default the current folder.
    pub project_root: Option<String>,
    /// Default `HOME` (`USERPROFILE` on Windows) when it is absolute, else
    /// the OS account's home; with neither, home-based paths do not resolve.
    /// Ignored in `project` mode.
    pub home: Option<String>,
    /// Default this process's environment.
    pub env: Option<Env>,
    /// `Full` (default) reads the machine and the project. `Project` reads
    /// the project's files only: no home folder, no system folder, no install
    /// probe and no sign-in evidence.
    pub mode: DetectMode,
    /// Default [`crate::builtin_providers`]. Pass your own to add or replace.
    pub providers: Option<Vec<Arc<dyn HarnessProvider>>>,
    /// Only these harness ids.
    pub only: Option<Vec<String>>,
    /// Skip these harness ids.
    pub exclude: Option<Vec<String>>,
    /// Binary names per harness id, replacing the provider's.
    pub binaries: HashMap<String, String>,
    /// Permit subprocesses: `<binary> --version` for the install version.
    /// Default `false`, so pointing [`crate::detect`] at a machine or a
    /// project runs nothing.
    pub allow_exec: bool,
    /// Return skill, command and agent bodies.
    pub read_contents: bool,
    /// Keep MCP values as written; see the README, Secrets.
    pub include_values: bool,
    /// `PATH` lookup. Default [`crate::which`] over the absolute entries of
    /// the environment's `PATH`. Tests inject this.
    pub which: Option<WhichFn>,
    /// Build the runner for a binary path. Default `command_seam::SpawnRunner`.
    /// Tests inject this.
    pub make_runner: Option<RunnerFactory>,
    /// Default [`Platform::current`]. Decides the managed-settings folder.
    pub platform: Option<Platform>,
    /// The root for system paths (`/Library/…`, `/etc/…`). Default `/`, or
    /// `%SystemDrive%\` (default `C:\`) on win32. Tests point it at a temp folder.
    pub system_root: Option<String>,
    /// Stopping these stops the `--version` run; providers see them as
    /// [`ProviderContext::process_groups`]. Default: never stopped.
    pub process_groups: Option<ProcessGroups>,
}

impl fmt::Debug for DetectOptions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DetectOptions")
            .field("project_root", &self.project_root)
            .field("home", &self.home)
            .field("mode", &self.mode)
            .field("only", &self.only)
            .field("exclude", &self.exclude)
            .field("binaries", &self.binaries)
            .field("allow_exec", &self.allow_exec)
            .field("read_contents", &self.read_contents)
            .field("include_values", &self.include_values)
            .field("platform", &self.platform)
            .field("system_root", &self.system_root)
            .finish_non_exhaustive()
    }
}
