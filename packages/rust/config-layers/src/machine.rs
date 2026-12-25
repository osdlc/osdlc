//! The machine file: a per-machine settings file that is never committed.
//!
//! A tool keeps most settings in a project file that is committed with the
//! project. Some settings are only true on one computer, such as where the
//! repositories are checked out (`~/Developer`). Those go in the machine
//! file, which sits in the user's config directory and stays out of version
//! control. [`MachineConfigFile`] finds that file, reads it, and gives the
//! settings back as your own serde struct.
//!
//! The file is `<config home>/<tool>/config.yaml`, where the config home
//! comes from [`tiered_dirs`], or `config.yaml` in a folder the caller
//! resolved ([`MachineConfigFile::at`]). An environment variable can point
//! the tool at a different file. Reading never fails: a missing or broken
//! file gives the struct's [`Default`]. [`MachineConfigFile::read_strict`]
//! reports the problem instead, for a `doctor` or `config check` command.
//!
//! [`MachineConfigFile::set`] and [`MachineConfigFile::remove`] change one
//! setting and keep every other byte of the file, a person's comments
//! included.
//!
//! See [`MachineConfigFile`] for an example.

use std::cell::RefCell;
use std::ffi::OsString;
use std::path::{Component, Path, PathBuf};

use etag_write::WriteError;
use serde::de::DeserializeOwned;
use tiered_dirs::TieredDirs;
use yaml_splice::{EditError, EditOptions, FieldEdit, PathSegment};

use crate::file::{FileProblem, yaml_options};
use crate::value::value_at;

/// The name of the environment variable that moves a tool's machine file,
/// built from the tool's name: `tool` upper-cased, with every run of
/// characters outside `[A-Z0-9]` collapsed to a single `_`. `mytool` gives
/// `MYTOOL`, `pr-updater` gives `PR_UPDATER`.
///
/// This is only the stem. [`MachineConfigFile`] adds `_MACHINE_CONFIG` to it
/// for the default variable name.
///
/// **Stability:** stable in 0.x.
pub fn env_stem(tool: &str) -> String {
    let upper = tool.to_uppercase();
    let mut out = String::with_capacity(upper.len());
    let mut in_run = false;
    for c in upper.chars() {
        if c.is_ascii_uppercase() || c.is_ascii_digit() {
            out.push(c);
            in_run = false;
        } else if !in_run {
            out.push('_');
            in_run = true;
        }
    }
    out
}

/// Read the document into `T`. `Ok(None)` means the document is empty (no
/// content, only comments, or `null`).
fn parse_typed<T: DeserializeOwned>(text: &str) -> Result<Option<T>, serde_saphyr::Error> {
    serde_saphyr::from_str_with_options(text, yaml_options())
}

/// `T` from an empty document, read as an empty mapping: each field takes its
/// serde default. An error names the first required field that has none.
fn from_empty<T: DeserializeOwned>() -> Result<T, serde_json::Error> {
    serde_json::from_value(serde_json::Value::Object(serde_json::Map::new()))
}

/// A tool's machine file: `<config>/<tool>/config.yaml` in the standalone
/// config home of a [`TieredDirs`], which an environment variable can move,
/// or `config.yaml` in a folder the caller resolved
/// ([`at`](MachineConfigFile::at)).
///
/// `T` is your struct for the file's contents. Give every field a default, so
/// a file that sets only some settings still loads. [`MachineConfigFile::load`]
/// falls back to `T::default()` when the file is missing, unreadable,
/// malformed, or does not match `T`, and never panics doing it.
///
/// # Example
///
/// Define the settings as a serde struct whose fields have defaults, build the
/// `MachineConfigFile` with [`new`](MachineConfigFile::new), then
/// [`load`](MachineConfigFile::load) it.
///
/// ```
/// use config_layers::machine::MachineConfigFile;
/// use config_layers::tiered_dirs::{BaseDirs, TieredDirs};
/// use serde::Deserialize;
///
/// // The settings that belong to this machine. Every field has a default.
/// #[derive(Debug, Default, PartialEq, Deserialize)]
/// #[serde(default)]
/// struct Machine {
///     /// Directories that hold checkouts, such as `~/Developer`.
///     repos: Vec<String>,
///     editor: Option<String>,
/// }
///
/// # fn main() -> Result<(), Box<dyn std::error::Error>> {
/// # let scratch = tempfile::tempdir()?;
/// // A real tool resolves the config home from the environment:
/// //   TieredDirs::from_env("com.example", &tiered_dirs::env_vars!("MYTOOL"),
/// //       tiered_dirs::ResolveOptions::new())?
/// // Here the home is a scratch directory.
/// let dirs = TieredDirs::with_base_dirs("com.example", BaseDirs::rooted(scratch.path()))?;
///
/// // `new` finds where the file goes. It does not read it.
/// let machine = MachineConfigFile::<Machine>::new("mytool", &dirs)?;
///
/// // No file yet: `load` gives the defaults.
/// assert_eq!(machine.load(), Machine::default());
///
/// // Write the file. A person would create it by hand.
/// let path = machine.path();
/// std::fs::create_dir_all(path.parent().expect("a file has a parent"))?;
/// std::fs::write(&path, "repos:\n  - ~/Developer\n")?;
///
/// // `load` remembers the file's text per path. `clear_cache` makes it read again.
/// machine.clear_cache();
/// assert_eq!(machine.load().repos, vec!["~/Developer".to_string()]);
/// assert_eq!(machine.load().editor, None);
/// # Ok(())
/// # }
/// ```
///
/// [`set`](MachineConfigFile::set) and [`remove`](MachineConfigFile::remove)
/// change one setting of the file and keep its other bytes.
///
/// The text cache uses a [`RefCell`], so a `MachineConfigFile` is not `Sync`.
/// Build one per thread, or wrap it in a lock.
///
/// **Stability:** stable in 0.x.
pub struct MachineConfigFile<T> {
    dir: PathBuf,
    env: String,
    file_name: String,
    /// The last file read: its path and its text, or `None` when there was
    /// nothing readable. Holds text, not a `T`, so `T` needs no `Clone`.
    cache: RefCell<Option<(PathBuf, Option<String>)>>,
    _marker: std::marker::PhantomData<T>,
}

impl<T: DeserializeOwned + Default> MachineConfigFile<T> {
    /// Find where `tool`'s machine file goes, in the standalone config home
    /// that `dirs` resolves. Nothing is read yet.
    ///
    /// The vendor and the override variables are whatever `dirs` was built
    /// with. The environment variable that moves the file defaults to
    /// `<STEM>_MACHINE_CONFIG` (see [`env_stem`]), and the file name to
    /// `config.yaml`.
    ///
    /// # Errors
    ///
    /// [`tiered_dirs::Error`] when `tool` is not a valid single path segment.
    pub fn new(tool: &str, dirs: &TieredDirs) -> Result<Self, tiered_dirs::Error> {
        let dir = dirs.standalone(tool)?.config().into_path();
        Ok(Self {
            dir,
            env: format!("{}_MACHINE_CONFIG", env_stem(tool)),
            file_name: "config.yaml".to_string(),
            cache: RefCell::new(None),
            _marker: std::marker::PhantomData,
        })
    }

    /// `config.yaml` in `dir`, a folder the caller resolved, such as a
    /// suite's app config folder from [`TieredDirs`]. Nothing is read yet,
    /// and the folder need not exist.
    ///
    /// No environment variable moves the file until
    /// [`with_env`](MachineConfigFile::with_env) names one: [`env`](MachineConfigFile::env)
    /// is empty, and [`path`](MachineConfigFile::path) reads no variable.
    ///
    /// ```
    /// use config_layers::machine::MachineConfigFile;
    /// use std::path::Path;
    ///
    /// let machine = MachineConfigFile::<config_layers::serde_json::Value>::at("/etc/myapp");
    /// assert_eq!(machine.env(), "");
    /// assert_eq!(machine.path(), Path::new("/etc/myapp").join("config.yaml"));
    /// ```
    ///
    /// **Stability:** stable in 0.x.
    pub fn at(dir: impl Into<PathBuf>) -> Self {
        Self {
            dir: dir.into(),
            env: String::new(),
            file_name: "config.yaml".to_string(),
            cache: RefCell::new(None),
            _marker: std::marker::PhantomData,
        }
    }

    /// Use a different environment variable to move the file. An empty name
    /// means no variable moves it.
    pub fn with_env(mut self, env: &str) -> Self {
        self.env = env.to_string();
        self
    }

    /// Use a different file name inside the file's folder.
    pub fn with_file_name(mut self, name: &str) -> Self {
        self.file_name = name.to_string();
        self
    }

    /// The environment variable that moves the file. Empty for a file built
    /// with [`at`](MachineConfigFile::at) until
    /// [`with_env`](MachineConfigFile::with_env) names one.
    pub fn env(&self) -> &str {
        &self.env
    }

    /// Where the machine file is: `<file_name>` in the folder
    /// ([`new`](MachineConfigFile::new)'s `<config-home>/<tool>`, or the one
    /// given to [`at`](MachineConfigFile::at)), unless the environment
    /// variable names a non-blank path, in which case that path is used as
    /// given. A value that is not valid UTF-8 is also used as given. Only the
    /// blank check reads it lossily. With no variable named, none is read.
    pub fn path(&self) -> PathBuf {
        let over = if self.env.is_empty() {
            None
        } else {
            std::env::var_os(&self.env)
        };
        self.path_with(over)
    }

    fn path_with(&self, over: Option<OsString>) -> PathBuf {
        match over {
            Some(over) if !over.to_string_lossy().trim().is_empty() => PathBuf::from(over),
            _ => self.dir.join(&self.file_name),
        }
    }

    /// Read the machine file into `T`. Any setting the file leaves out takes
    /// its serde default.
    ///
    /// This never fails and never panics. A missing file, an unreadable file,
    /// bad YAML, a document that is not a mapping, and a document that does
    /// not match `T` all give `T::default()`. Use
    /// [`read_strict`](MachineConfigFile::read_strict) to see which.
    ///
    /// The file's text is remembered per resolved path, so a second call does
    /// not read the file again. The text is parsed on every call. See
    /// [`clear_cache`](MachineConfigFile::clear_cache).
    pub fn load(&self) -> T {
        self.load_at(self.path())
    }

    fn load_at(&self, path: PathBuf) -> T {
        if let Some((cached_path, cached)) = self.cache.borrow().as_ref()
            && *cached_path == path
        {
            return materialize::<T>(cached.as_deref());
        }
        let text = if path.is_file() {
            std::fs::read_to_string(&path).ok()
        } else {
            None
        };
        let value = materialize::<T>(text.as_deref());
        *self.cache.borrow_mut() = Some((path, text));
        value
    }

    /// Read the machine file like [`load`](MachineConfigFile::load), but
    /// report what is wrong instead of falling back to the defaults. For a
    /// `doctor` or `config check` command. Always reads the file.
    ///
    /// `Ok(None)` means there is no file. That includes a link to a missing
    /// file, and a device or a pipe, which `load` does not read either. An
    /// empty file (nothing, only comments, or `null`) is an empty mapping, as
    /// in `load`: `Ok(Some(_))` with each field's serde default.
    ///
    /// # Errors
    ///
    /// [`FileProblem::Unreadable`] when the file exists but cannot be read,
    /// is a directory, or cannot be reached, such as one in a directory
    /// without search permission.
    /// [`FileProblem::Malformed`] when it is not a YAML mapping or does not
    /// match `T`, which includes an empty file when `T` has a field with no
    /// default.
    pub fn read_strict(&self) -> Result<Option<T>, FileProblem> {
        read_strict_at(&self.path())
    }

    /// Forget the file text [`load`](MachineConfigFile::load) remembered, so the next
    /// call reads the file again. Call it between test runs, or after the
    /// file is rewritten while the program is running.
    /// [`set`](MachineConfigFile::set) and [`remove`](MachineConfigFile::remove)
    /// call it themselves.
    pub fn clear_cache(&self) {
        *self.cache.borrow_mut() = None;
    }

    /// Set the setting at a dotted `key` (`library.path`) to `value` in the
    /// file in force, the one [`path`](MachineConfigFile::path) gives. Only
    /// that value's bytes change: comments, key order, quoting and every
    /// other setting stay as they were. Missing keys along the path are
    /// added, and a missing file is made, with its folder.
    ///
    /// An edit that changes nothing writes nothing. The write is atomic,
    /// and refused when the file changed on disk after it was read; the file
    /// is then read and edited once more, so a person's edit in between is
    /// kept. Afterwards the next [`load`](MachineConfigFile::load) reads
    /// the file again.
    ///
    /// Keys match exactly, as [`load`](MachineConfigFile::load) reads them.
    /// A `.` always splits the key, so a key with a `.` in its name cannot
    /// be set. Nor can a key written as a number or a boolean (`8080: web`),
    /// until it is quoted in the file.
    ///
    /// A string that [`load`](MachineConfigFile::load) would read as
    /// something else is written in quotes, such as `"1_000"`.
    ///
    /// When the file is a symbolic link, such as one into a dotfiles
    /// repository, the file it points to is edited, or made when it is
    /// missing, and the link stays.
    ///
    /// ```
    /// use config_layers::machine::MachineConfigFile;
    /// use config_layers::serde_json::{Value, json};
    ///
    /// # fn main() -> Result<(), Box<dyn std::error::Error>> {
    /// let scratch = tempfile::tempdir()?;
    /// let machine = MachineConfigFile::<Value>::at(scratch.path());
    /// std::fs::write(machine.path(), "# Where the books are.\nlibrary:\n  path: /old # moved\n")?;
    ///
    /// machine.set("library.path", json!("/new"))?;
    /// assert_eq!(
    ///     std::fs::read_to_string(machine.path())?,
    ///     "# Where the books are.\nlibrary:\n  path: /new # moved\n"
    /// );
    /// assert_eq!(machine.load()["library"]["path"], "/new");
    /// # Ok(())
    /// # }
    /// ```
    ///
    /// **Stability:** stable in 0.x.
    ///
    /// # Errors
    ///
    /// - [`FileProblem::Unreadable`] when the file exists but cannot be read.
    /// - [`FileProblem::Malformed`] when the file is not a YAML mapping, or
    ///   holds what the edit refuses (an alias or a merge key on the key's
    ///   path, a value an alias elsewhere repeats, several documents, a
    ///   scalar where the key needs a mapping, a file that is only `null` or
    ///   `{}`), when `key` is empty or has an empty segment, and when the
    ///   setting would not read back as it was given. The file is left as it
    ///   was.
    /// - [`FileProblem::Unwritable`] when the file or its folder cannot be
    ///   written, or the file changed on disk a second time.
    pub fn set(&self, key: &str, value: serde_json::Value) -> Result<(), FileProblem> {
        self.edit_with(&self.path(), key, Some(&value), |_| {})
    }

    /// Remove the setting at a dotted `key` from the file in force, so it
    /// goes back to its default. The rest of the file stays as it was, as in
    /// [`set`](MachineConfigFile::set). A missing file, a missing key and a
    /// missing parent key write nothing. Removing the only key of a nested
    /// mapping leaves `{}`.
    ///
    /// **Stability:** stable in 0.x.
    ///
    /// # Errors
    ///
    /// As [`set`](MachineConfigFile::set). It is also
    /// [`FileProblem::Malformed`] when the file would still have a setting at
    /// `key`, because the key is written as a number or a boolean.
    pub fn remove(&self, key: &str) -> Result<(), FileProblem> {
        self.edit_with(&self.path(), key, None, |_| {})
    }

    /// Set (`value` is `Some`) or remove the setting at `key` in the file at
    /// `path`. `before_write` runs on the file to be written just before each
    /// write; it does nothing outside the tests, which change the file there.
    fn edit_with(
        &self,
        path: &Path,
        key: &str,
        value: Option<&serde_json::Value>,
        mut before_write: impl FnMut(&Path),
    ) -> Result<(), FileProblem> {
        let segments = key_segments(key).map_err(|err| FileProblem::malformed(path, err))?;
        // A link is followed, so the file it points to gets the edit and the
        // link stays. The atomic write would otherwise replace the link with
        // a regular file.
        let is_link = std::fs::symlink_metadata(path).is_ok_and(|meta| meta.is_symlink());
        let target = if is_link {
            link_target(path).map_err(|err| FileProblem::unreadable(path, err))?
        } else {
            path.to_path_buf()
        };
        let mut read_again = true;
        loop {
            let current = read_bytes(&target)?;
            let Some(bytes) = edited(path, current.as_deref(), key, &segments, value)? else {
                self.clear_cache();
                return Ok(());
            };
            let tag = current.as_deref().map(etag_write::etag);
            before_write(&target);
            match etag_write::write_cas(&target, &bytes, tag.as_deref()) {
                Ok(_) => {
                    self.clear_cache();
                    return Ok(());
                }
                // The file changed (or appeared) since it was read: read and
                // edit it once more, so the change on disk is kept.
                Err(WriteError::Conflict { .. } | WriteError::ExistsWithoutEtag { .. })
                    if read_again =>
                {
                    read_again = false;
                }
                Err(err) => return Err(FileProblem::unwritable(path, err)),
            }
        }
    }
}

/// The source of a [`FileProblem::Malformed`] for a key `set` or `remove`
/// cannot address.
#[derive(Debug, thiserror::Error)]
#[error("the key {0:?} is empty or has an empty segment")]
struct BadKey(String);

/// A dotted key's path: `library.path` gives `library`, `path`.
fn key_segments(key: &str) -> Result<Vec<PathSegment>, BadKey> {
    let segments: Vec<&str> = key.split('.').collect();
    if segments.iter().any(|segment| segment.is_empty()) {
        return Err(BadKey(key.to_string()));
    }
    Ok(segments.into_iter().map(PathSegment::from).collect())
}

/// The source of a [`FileProblem::Malformed`] for a file whose key is not a
/// string.
#[derive(Debug, thiserror::Error)]
#[error("the key {0:?} is not written as a string; put it in quotes in the file to edit it")]
struct NotAStringKey(String);

/// The source of a [`FileProblem::Malformed`] for a setting `load` would read
/// as another one.
#[derive(Debug, thiserror::Error)]
#[error("{0:?} set to this value would not read back as it was given")]
struct NotReadBack(String);

/// The file the link at `path` points to, through every link in the chain. A
/// link to a missing file gives that file's path, so the write makes it.
fn link_target(path: &Path) -> std::io::Result<PathBuf> {
    match std::fs::canonicalize(path) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        found => return found,
    }
    let mut at = path.to_path_buf();
    // The kernel's own limit on a chain of links, on Linux.
    for _ in 0..=40 {
        let Ok(next) = std::fs::read_link(&at) else {
            return Ok(at);
        };
        // A relative link starts at the folder that really holds it.
        let folder = match at.parent() {
            Some(folder) if !folder.as_os_str().is_empty() => folder,
            _ => Path::new("."),
        };
        at = std::fs::canonicalize(folder)?;
        for part in next.components() {
            // Links on the way are followed, so a `..` leaves the folder a
            // link leads to. One after a missing folder goes by the text.
            at = std::fs::canonicalize(&at).unwrap_or(at);
            match part {
                Component::CurDir => {}
                Component::ParentDir => {
                    at.pop();
                }
                other => at.push(other),
            }
        }
    }
    Err(std::io::Error::other("too many levels of symbolic links"))
}

/// The file's bytes, or `None` when there is no file.
fn read_bytes(path: &Path) -> Result<Option<Vec<u8>>, FileProblem> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(FileProblem::unreadable(path, err)),
    }
}

/// The bytes after the edit at `key` (`segments`), or `None` when there is
/// nothing to write: the edit changes nothing, or removes from a file or a
/// parent that is not there. A missing file is an empty text.
///
/// yaml-splice and `load` read a few things differently. `8080` is a key like
/// any other to `load`, and none to yaml-splice, which edits string keys. And
/// `1_000` and `0b11` are numbers to `load` and strings to yaml-splice, so a
/// string such as these is written again in quotes.
fn edited(
    path: &Path,
    current: Option<&[u8]>,
    key: &str,
    segments: &[PathSegment],
    value: Option<&serde_json::Value>,
) -> Result<Option<Vec<u8>>, FileProblem> {
    if value.is_none() && current.is_none() {
        return Ok(None);
    }
    let current = current.unwrap_or_default();
    let before = read_back(current);
    if let Some(at) = before
        .as_ref()
        .and_then(|doc| not_a_string_key(current, doc, key))
    {
        return Err(FileProblem::malformed(path, NotAStringKey(at)));
    }
    let Some(value) = value else {
        let edit = FieldEdit::RemovePath {
            path: segments.to_vec(),
        };
        return match splice(current, edit) {
            Err(EditError::PathNotFound { .. }) => Ok(None),
            other => other.map_err(|err| FileProblem::malformed(path, err)),
        };
    };

    let set = |value: &serde_json::Value| {
        let edit = FieldEdit::SetPath {
            path: segments.to_vec(),
            value: yaml_splice::Value::from(value),
        };
        splice(current, edit).map_err(|err| FileProblem::malformed(path, err))
    };
    let reads_as_asked = |bytes: &[u8]| match read_back(bytes) {
        Some(doc) => value_at(&doc, key).is_some_and(|read| same(read, value)),
        // `load` could not read the file before either, for another reason.
        None => before.is_none(),
    };
    let bytes = set(value)?;
    if reads_as_asked(bytes.as_deref().unwrap_or(current)) {
        return Ok(bytes);
    }
    let mut quoted = Quoted::new(current, key, value);
    let stand_ins = quoted.stand_ins(value);
    match set(&stand_ins)?.map(|bytes| quoted.put_back(&bytes)) {
        Some(bytes) if reads_as_asked(&bytes) => Ok(Some(bytes)),
        _ => Err(FileProblem::malformed(path, NotReadBack(key.to_string()))),
    }
}

/// The first part of `key` that `doc`, the file as `load` reads it, holds and
/// yaml-splice does not find: a key written as a number or a boolean.
fn not_a_string_key(current: &[u8], doc: &serde_json::Value, key: &str) -> Option<String> {
    let ends = key.match_indices('.').map(|(at, _)| at).chain([key.len()]);
    ends.map(|end| &key[..end])
        .take_while(|part| value_at(doc, part).is_some())
        .find(|part| {
            // A rename to the name it has changes nothing, and says when
            // there is no such key.
            let edit = FieldEdit::RenamePath {
                path: part.split('.').map(PathSegment::from).collect(),
                to: part.rsplit('.').next().unwrap_or(part).to_string(),
            };
            matches!(
                splice(current, edit),
                Err(EditError::MissingKey { .. } | EditError::PathNotFound { .. })
            )
        })
        .map(str::to_string)
}

/// One edit through yaml-splice: the new bytes, or `None` when none changed.
fn splice(current: &[u8], edit: FieldEdit) -> Result<Option<Vec<u8>>, EditError> {
    let options = EditOptions::default().case_sensitive(true);
    let outcome = yaml_splice::edit_yaml_with(current, &[edit], &options)?;
    Ok(outcome.changed.then_some(outcome.bytes))
}

/// The document as `load` reads it, or `None` when it cannot.
fn read_back(bytes: &[u8]) -> Option<serde_json::Value> {
    let text = std::str::from_utf8(bytes).ok()?;
    let doc = parse_typed(text).ok()?;
    Some(doc.unwrap_or_default())
}

/// Whether two values are equal, where `1` and `1.0` are the same number: a
/// whole float is written without its `.0`.
fn same(a: &serde_json::Value, b: &serde_json::Value) -> bool {
    use serde_json::Value;
    match (a, b) {
        (Value::Number(a), Value::Number(b)) => a == b || a.as_f64() == b.as_f64(),
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b))
        }
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && a.iter()
                    .all(|(key, a)| b.get(key).is_some_and(|b| same(a, b)))
        }
        _ => a == b,
    }
}

/// Strings to write in quotes. yaml-splice picks the quotes and has no way to
/// ask for them, so each string goes in as a plain word that is nowhere else
/// in the text, and is put back in quotes after the edit.
struct Quoted {
    /// What each stand-in starts with.
    word: String,
    strings: Vec<String>,
}

impl Quoted {
    fn new(current: &[u8], key: &str, value: &serde_json::Value) -> Self {
        let text = format!("{}\n{key}\n{value}", String::from_utf8_lossy(current));
        let mut word = "quoted".to_string();
        while text.contains(&word) {
            word.push('q');
        }
        Self {
            word,
            strings: Vec::new(),
        }
    }

    fn stand_in(&self, index: usize) -> String {
        format!("{}{index}z", self.word)
    }

    /// `value` with a stand-in for each string that `load` reads as something
    /// else when it is written without quotes.
    fn stand_ins(&mut self, value: &serde_json::Value) -> serde_json::Value {
        use serde_json::Value;
        match value {
            Value::String(text) if misread(text) => {
                self.strings.push(text.clone());
                Value::String(self.stand_in(self.strings.len() - 1))
            }
            Value::Array(items) => items.iter().map(|item| self.stand_ins(item)).collect(),
            Value::Object(map) => map
                .iter()
                .map(|(key, item)| (key.clone(), self.stand_ins(item)))
                .collect(),
            other => other.clone(),
        }
    }

    fn put_back(&self, bytes: &[u8]) -> Vec<u8> {
        let mut text = String::from_utf8_lossy(bytes).into_owned();
        for (index, string) in self.strings.iter().enumerate() {
            text = text.replace(&self.stand_in(index), &format!("\"{string}\""));
        }
        text.into_bytes()
    }
}

/// Whether `load` reads `text`, written without quotes, as something else: a
/// number, a boolean, null, or another string, as `-.nan` reads as `.nan` and
/// `.iNf` as `.inf`. Those hold no character that needs an escape in double
/// quotes.
fn misread(text: &str) -> bool {
    text.bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || b"+-._".contains(&byte))
        && read_back(text.as_bytes()).is_some_and(|read| read != text)
}

/// `T` from the file's text, or `T::default()` for no text or any problem.
fn materialize<T: DeserializeOwned + Default>(text: Option<&str>) -> T {
    let Some(text) = text else {
        return T::default();
    };
    match parse_typed::<T>(text) {
        Ok(Some(value)) => value,
        // An empty document is an empty mapping: field defaults apply.
        Ok(None) => from_empty().unwrap_or_default(),
        Err(_) => T::default(),
    }
}

fn read_strict_at<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, FileProblem> {
    match std::fs::metadata(path) {
        Ok(meta) if meta.is_file() || meta.is_dir() => {}
        Ok(_) => return Ok(None),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(FileProblem::unreadable(path, err)),
    }
    let text = std::fs::read_to_string(path).map_err(|err| FileProblem::unreadable(path, err))?;
    match parse_typed::<T>(&text) {
        Ok(Some(value)) => Ok(Some(value)),
        Ok(None) => from_empty()
            .map(Some)
            .map_err(|err| FileProblem::malformed(path, err)),
        Err(err) => Err(FileProblem::malformed(path, err)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::fs;

    use serde::{Deserialize, Serialize};
    use tiered_dirs::BaseDirs;

    #[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize, Default)]
    #[serde(deny_unknown_fields)]
    struct Checkout {
        #[serde(default)]
        layout: Option<String>,
    }

    #[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize, Default)]
    #[serde(deny_unknown_fields)]
    struct TestMachineConfig {
        #[serde(default)]
        repos: Vec<String>,
        #[serde(default)]
        paths: BTreeMap<String, String>,
        #[serde(default)]
        checkout: Checkout,
    }

    fn dirs(root: &Path) -> TieredDirs {
        TieredDirs::with_base_dirs("com.example", BaseDirs::rooted(root)).unwrap()
    }

    fn file(root: &Path) -> MachineConfigFile<TestMachineConfig> {
        MachineConfigFile::new("tooly", &dirs(root)).unwrap()
    }

    mod env_stem_tests {
        use super::*;

        #[test]
        fn upper_cases_and_joins_on_underscores() {
            assert_eq!(env_stem("mytool"), "MYTOOL");
            assert_eq!(env_stem("pr-updater"), "PR_UPDATER");
            assert_eq!(env_stem("a..b"), "A_B");
        }
    }

    mod machine_config_file_tests {
        use super::*;

        #[test]
        fn lives_under_the_standalone_config_home_and_a_non_blank_override_wins() {
            let tmp = tempfile::tempdir().unwrap();
            let expected = dirs(tmp.path())
                .standalone("tooly")
                .unwrap()
                .config()
                .path()
                .join("config.yaml");
            let m = file(tmp.path());

            assert_eq!(m.env(), "TOOLY_MACHINE_CONFIG");
            assert_eq!(m.path_with(None), expected);
            assert!(m.path_with(None).starts_with(tmp.path()));
            assert_eq!(
                m.path_with(Some("/x/config.yaml".into())),
                PathBuf::from("/x/config.yaml")
            );
            assert_eq!(m.path_with(Some("  ".into())), expected);
        }

        #[test]
        fn an_invalid_tool_name_is_an_error() {
            let tmp = tempfile::tempdir().unwrap();
            assert!(MachineConfigFile::<TestMachineConfig>::new("a/b", &dirs(tmp.path())).is_err());
        }

        #[test]
        fn env_name_and_file_name_are_configurable() {
            let tmp = tempfile::tempdir().unwrap();
            let m = file(tmp.path())
                .with_env("TOOLY_CFG")
                .with_file_name("machine.yaml");

            assert_eq!(m.env(), "TOOLY_CFG");
            let path = m.path_with(None);
            assert_eq!(path.file_name().unwrap(), "machine.yaml");
            assert_eq!(path.parent().unwrap().file_name().unwrap(), "tooly");
        }

        #[test]
        fn missing_file_returns_defaults() {
            let tmp = tempfile::tempdir().unwrap();
            let m = file(tmp.path());
            assert_eq!(
                m.load_at(tmp.path().join("absent.yaml")),
                TestMachineConfig::default()
            );
        }

        #[test]
        fn a_valid_file_is_read_and_re_read_when_the_path_changes() {
            let tmp = tempfile::tempdir().unwrap();
            let m = file(tmp.path());

            let a = tmp.path().join("a.yaml");
            fs::write(&a, "repos:\n  - ~/Developer\n  - /srv/repos\n").unwrap();
            assert_eq!(
                m.load_at(a).repos,
                vec!["~/Developer".to_string(), "/srv/repos".to_string()]
            );

            let b = tmp.path().join("b.yaml");
            fs::write(&b, "repos: []\n").unwrap();
            assert_eq!(m.load_at(b).repos, Vec::<String>::new());
        }

        #[test]
        fn the_text_is_remembered_per_path_until_clear_cache() {
            let tmp = tempfile::tempdir().unwrap();
            let m = file(tmp.path());

            let p = tmp.path().join("p.yaml");
            fs::write(&p, "repos: [/one]\n").unwrap();
            assert_eq!(m.load_at(p.clone()).repos, vec!["/one".to_string()]);

            fs::write(&p, "repos: [/two]\n").unwrap();
            assert_eq!(m.load_at(p.clone()).repos, vec!["/one".to_string()]);

            m.clear_cache();
            assert_eq!(m.load_at(p).repos, vec!["/two".to_string()]);
        }

        #[test]
        fn an_empty_file_gives_defaults_for_a_type_with_required_fields() {
            #[derive(Debug, Default, PartialEq, serde::Deserialize)]
            struct Strict {
                name: String,
            }
            let tmp = tempfile::tempdir().unwrap();
            let p = tmp.path().join("empty.yaml");
            fs::write(&p, "# nothing\n").unwrap();
            // `{}` cannot fill the required field, so `load` falls back to
            // `Default`, and `read_strict` names the missing field.
            assert_eq!(
                materialize::<Strict>(Some("# nothing\n")),
                Strict::default()
            );
            let err = read_strict_at::<Strict>(&p).unwrap_err();
            assert!(matches!(err, FileProblem::Malformed { .. }));
            let cause = std::error::Error::source(&err).expect("a cause");
            assert!(cause.downcast_ref::<serde_json::Error>().is_some());
            let cause = cause.to_string();
            assert!(cause.contains("missing field `name`"), "{cause}");
        }

        #[test]
        fn an_invalid_document_degrades_to_defaults_rather_than_throwing() {
            let tmp = tempfile::tempdir().unwrap();
            let m = file(tmp.path());
            let p = tmp.path().join("bad.yaml");

            for text in ["repos: 3\n", "nope: 1\n", "- a\n", ": : :\n", ""] {
                fs::write(&p, text).unwrap();
                m.clear_cache();
                assert_eq!(
                    m.load_at(p.clone()),
                    TestMachineConfig::default(),
                    "text: {text:?}"
                );
            }
        }

        #[test]
        fn an_empty_or_comment_only_file_gives_the_field_defaults() {
            // A field default that differs from `Default::default()`.
            #[derive(Debug, PartialEq, Deserialize)]
            struct Custom {
                #[serde(default = "eight")]
                port: u16,
            }
            fn eight() -> u16 {
                8
            }
            impl Default for Custom {
                fn default() -> Self {
                    Self { port: 1 }
                }
            }

            let tmp = tempfile::tempdir().unwrap();
            let m = MachineConfigFile::<Custom>::new("tooly", &dirs(tmp.path())).unwrap();
            let p = tmp.path().join("empty.yaml");
            for text in ["", "# nothing here\n", "~\n"] {
                fs::write(&p, text).unwrap();
                m.clear_cache();
                assert_eq!(m.load_at(p.clone()), Custom { port: 8 }, "text: {text:?}");
                assert_eq!(
                    read_strict_at::<Custom>(&p).unwrap(),
                    Some(Custom { port: 8 }),
                    "text: {text:?}"
                );
            }
        }

        #[test]
        fn only_true_and_false_are_booleans() {
            #[derive(Debug, Default, PartialEq, Deserialize)]
            #[serde(default)]
            struct Flags {
                on: bool,
                name: String,
            }
            let tmp = tempfile::tempdir().unwrap();
            let p = tmp.path().join("flags.yaml");

            fs::write(&p, "on: true\nname: yes\n").unwrap();
            let read = read_strict_at::<Flags>(&p).unwrap().unwrap();
            assert_eq!(
                read,
                Flags {
                    on: true,
                    name: "yes".to_string()
                }
            );

            // `yes` is not a boolean, so it cannot fill a `bool`.
            fs::write(&p, "on: yes\n").unwrap();
            assert!(matches!(
                read_strict_at::<Flags>(&p),
                Err(FileProblem::Malformed { .. })
            ));
        }

        #[test]
        fn read_strict_carries_its_source() {
            let tmp = tempfile::tempdir().unwrap();
            let p = tmp.path().join("bad.yaml");
            fs::write(&p, "nope: 1\n").unwrap();
            let err = read_strict_at::<TestMachineConfig>(&p).unwrap_err();
            let source = std::error::Error::source(&err).unwrap();
            assert!(source.downcast_ref::<serde_saphyr::Error>().is_some());
        }

        #[test]
        fn read_strict_reports_a_path_it_cannot_read() {
            let tmp = tempfile::tempdir().unwrap();
            let folder = tmp.path().join("folder.yaml");
            fs::create_dir(&folder).unwrap();
            assert!(matches!(
                read_strict_at::<TestMachineConfig>(&folder),
                Err(FileProblem::Unreadable { .. })
            ));
            assert_eq!(
                file(tmp.path()).load_at(folder),
                TestMachineConfig::default()
            );
        }

        #[cfg(unix)]
        #[test]
        fn read_strict_tells_an_unreachable_file_from_a_missing_one() {
            let tmp = tempfile::tempdir().unwrap();
            let not_a_folder = tmp.path().join("file");
            fs::write(&not_a_folder, "").unwrap();
            let ring = tmp.path().join("ring.yaml");
            std::os::unix::fs::symlink(&ring, &ring).unwrap();
            for path in [not_a_folder.join("config.yaml"), ring] {
                assert!(
                    matches!(
                        read_strict_at::<TestMachineConfig>(&path),
                        Err(FileProblem::Unreadable { .. })
                    ),
                    "{path:?}"
                );
            }

            let dangling = tmp.path().join("dangling.yaml");
            std::os::unix::fs::symlink(tmp.path().join("nowhere"), &dangling).unwrap();
            for path in [dangling, "/dev/null".into()] {
                assert_eq!(
                    read_strict_at::<TestMachineConfig>(&path).unwrap(),
                    None,
                    "{path:?}"
                );
            }
        }

        #[test]
        fn read_strict_reports_what_load_hides() {
            let tmp = tempfile::tempdir().unwrap();
            let p = tmp.path().join("strict.yaml");

            assert_eq!(read_strict_at::<TestMachineConfig>(&p).unwrap(), None);

            fs::write(&p, "repos: [/one]\n").unwrap();
            let read = read_strict_at::<TestMachineConfig>(&p).unwrap().unwrap();
            assert_eq!(read.repos, vec!["/one".to_string()]);

            fs::write(&p, "nope: 1\n").unwrap();
            assert!(matches!(
                read_strict_at::<TestMachineConfig>(&p),
                Err(FileProblem::Malformed { .. })
            ));

            fs::write(&p, "- a\n").unwrap();
            assert!(matches!(
                read_strict_at::<TestMachineConfig>(&p),
                Err(FileProblem::Malformed { .. })
            ));
        }
    }

    mod write_tests {
        use super::*;
        use std::time::{Duration, SystemTime};

        use serde_json::json;

        #[derive(Debug, Default, PartialEq, Deserialize)]
        #[serde(default)]
        struct Library {
            path: Option<String>,
        }

        #[derive(Debug, Default, PartialEq, Deserialize)]
        #[serde(default)]
        struct App {
            library: Library,
        }

        fn app(dir: &Path) -> MachineConfigFile<App> {
            MachineConfigFile::at(dir)
        }

        /// Set the file's modification time an hour back, so a rewrite shows.
        fn age(path: &Path) -> SystemTime {
            let old = SystemTime::now() - Duration::from_secs(3600);
            fs::File::options()
                .write(true)
                .open(path)
                .unwrap()
                .set_modified(old)
                .unwrap();
            fs::metadata(path).unwrap().modified().unwrap()
        }

        fn modified(path: &Path) -> SystemTime {
            fs::metadata(path).unwrap().modified().unwrap()
        }

        #[test]
        fn at_uses_the_folder_given() {
            let tmp = tempfile::tempdir().unwrap();
            let folder = tmp.path().join("suite").join("app");
            let m = app(&folder);

            assert_eq!(m.env(), "");
            assert_eq!(m.path(), folder.join("config.yaml"));
            assert_eq!(
                m.with_file_name("machine.yaml").path(),
                folder.join("machine.yaml")
            );
        }

        #[test]
        fn with_env_moves_the_file_at() {
            let tmp = tempfile::tempdir().unwrap();
            let folder = tmp.path().join("app");
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join("config.yaml"), "library:\n  path: /mine\n").unwrap();

            // Cargo sets this variable for the test, to the crate's folder,
            // so `set` and `remove` must aim at that path. A folder cannot be
            // read as a file, so each stops at the read and writes nothing
            // there.
            let m = app(&folder).with_env("CARGO_MANIFEST_DIR");
            let moved = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
            assert_eq!(m.path(), moved);
            for err in [
                m.set("library.path", json!("/books")).unwrap_err(),
                m.remove("library.path").unwrap_err(),
            ] {
                match err {
                    FileProblem::Unreadable { path, .. } => assert_eq!(path, moved),
                    other => panic!("expected Unreadable, got {other:?}"),
                }
            }
            assert!(!moved.join("library").exists());
            assert_eq!(
                fs::read_to_string(folder.join("config.yaml")).unwrap(),
                "library:\n  path: /mine\n",
                "the folder's file is left alone"
            );
        }

        #[test]
        fn a_load_after_set_reads_the_change() {
            let tmp = tempfile::tempdir().unwrap();
            let m = app(tmp.path());
            fs::write(m.path(), "library:\n  path: /old\n").unwrap();

            assert_eq!(m.load().library.path.as_deref(), Some("/old"));
            m.set("library.path", json!("/new")).unwrap();
            assert_eq!(m.load().library.path.as_deref(), Some("/new"));
            m.remove("library.path").unwrap();
            assert_eq!(m.load().library.path, None);
        }

        #[test]
        fn set_keeps_a_comment_and_other_keys() {
            let tmp = tempfile::tempdir().unwrap();
            let m = app(tmp.path());
            fs::write(
                m.path(),
                "# The app's settings.\nlibrary:\n  path: /old # where the books are\ntheme: dark\n",
            )
            .unwrap();

            m.set("library.path", json!("/new")).unwrap();
            assert_eq!(
                fs::read_to_string(m.path()).unwrap(),
                "# The app's settings.\nlibrary:\n  path: /new # where the books are\ntheme: dark\n"
            );
        }

        #[test]
        fn set_makes_a_missing_file() {
            let tmp = tempfile::tempdir().unwrap();
            let folder = tmp.path().join("not").join("yet");
            let m = app(&folder);

            m.set("library.path", json!("/books")).unwrap();
            assert_eq!(
                fs::read_to_string(m.path()).unwrap(),
                "library:\n  path: /books\n"
            );
            assert_eq!(m.load().library.path.as_deref(), Some("/books"));
        }

        #[test]
        fn set_with_no_change_writes_nothing() {
            let tmp = tempfile::tempdir().unwrap();
            let m = app(tmp.path());
            fs::write(m.path(), "library:\n  path: /same # kept\n").unwrap();
            let before = age(&m.path());

            m.set("library.path", json!("/same")).unwrap();
            assert_eq!(modified(&m.path()), before);
            assert_eq!(
                fs::read_to_string(m.path()).unwrap(),
                "library:\n  path: /same # kept\n"
            );
        }

        #[test]
        fn remove_keeps_the_rest_of_the_file() {
            let tmp = tempfile::tempdir().unwrap();
            let m = app(tmp.path());
            fs::write(
                m.path(),
                "# notes\nlibrary:\n  path: /old # gone with it\n  shelf: 2\ntheme: dark\n",
            )
            .unwrap();

            m.remove("library.path").unwrap();
            assert_eq!(
                fs::read_to_string(m.path()).unwrap(),
                "# notes\nlibrary:\n  shelf: 2\ntheme: dark\n"
            );
        }

        #[test]
        fn keys_match_exactly() {
            let tmp = tempfile::tempdir().unwrap();
            let m = app(tmp.path());
            fs::write(m.path(), "Library:\n  path: /other\n").unwrap();

            m.set("library.path", json!("/books")).unwrap();
            assert_eq!(
                fs::read_to_string(m.path()).unwrap(),
                "Library:\n  path: /other\nlibrary:\n  path: /books\n"
            );
        }

        /// What `load` gives for the whole file.
        fn tree(dir: &Path) -> MachineConfigFile<serde_json::Value> {
            MachineConfigFile::at(dir)
        }

        #[test]
        fn a_string_load_reads_as_something_else_is_quoted() {
            let tmp = tempfile::tempdir().unwrap();
            let m = tree(tmp.path());
            assert!(misread("1_000") && misread("0b11"));
            for text in [
                "1_000", "0b11", "0B11", "0O17", "0X1f", "-0x1f", "+0b1", "0x1_F", "tRue", "nUll",
                "-.nan", ".iNf",
            ] {
                // Which of these it misreads depends on the serde-saphyr release: 2.2
                // reads `0B11` as the string.
                let quoted = if misread(text) {
                    format!("\"{text}\"")
                } else {
                    text.to_string()
                };
                fs::write(m.path(), "a:\n  k: 1 # why\nz: 2\n").unwrap();
                m.set("a.k", json!(text)).unwrap();
                assert_eq!(
                    fs::read_to_string(m.path()).unwrap(),
                    format!("a:\n  k: {quoted} # why\nz: 2\n")
                );
                assert_eq!(m.load()["a"]["k"], json!(text));
                // Again: the value is there, so nothing is written.
                let before = age(&m.path());
                m.set("a.k", json!(text)).unwrap();
                assert_eq!(modified(&m.path()), before, "{text}");

                // The file holds the text without quotes, which is not the string.
                fs::write(m.path(), format!("a: {{k: {text}, z: 2}}\n")).unwrap();
                m.set("a.k", json!(text)).unwrap();
                assert_eq!(
                    fs::read_to_string(m.path()).unwrap(),
                    format!("a: {{k: {quoted}, z: 2}}\n")
                );

                // Inside a collection, beside strings that keep their form.
                let value = json!([text, { "x": text, "y": "plain" }, 3]);
                m.set("a.k", value.clone()).unwrap();
                assert_eq!(m.load()["a"]["k"], value);
                fs::write(m.path(), "").unwrap();
                m.set("k", value.clone()).unwrap();
                assert_eq!(
                    fs::read_to_string(m.path()).unwrap(),
                    format!("k:\n  - {quoted}\n  - x: {quoted}\n    y: plain\n  - 3\n")
                );
            }
        }

        #[test]
        fn quoting_leaves_text_that_looks_like_a_stand_in() {
            let tmp = tempfile::tempdir().unwrap();
            let m = tree(tmp.path());
            fs::write(m.path(), "a: quoted0z\nb: 1\n").unwrap();
            let value = json!(["0b11", "quotedq0z"]);
            m.set("b", value.clone()).unwrap();
            assert_eq!(m.load(), json!({ "a": "quoted0z", "b": value }));

            fs::write(m.path(), "a: 1\n").unwrap();
            m.set("quoted0z", json!("0b11")).unwrap();
            assert_eq!(m.load(), json!({ "a": 1, "quoted0z": "0b11" }));
        }

        #[test]
        fn set_through_a_flow_key_with_no_value_does_not_panic() {
            let tmp = tempfile::tempdir().unwrap();
            let m = tree(tmp.path());
            let text = "a: {b}\n";
            fs::write(m.path(), text).unwrap();
            // yaml-splice may refuse these or make them.
            for key in ["a.b", "a.b.c"] {
                match m.set(key, json!("v")) {
                    Ok(()) => assert_eq!(value_at(&m.load(), key), Some(&json!("v"))),
                    Err(err) => assert!(matches!(err, FileProblem::Malformed { .. }), "{err:?}"),
                }
                fs::write(m.path(), text).unwrap();
            }
        }

        #[test]
        fn a_whole_float_is_written_and_reads_as_the_same_number() {
            let tmp = tempfile::tempdir().unwrap();
            let m = tree(tmp.path());
            for (value, text) in [
                (json!(1.0), "k: 1\n"),
                (json!([2.0, { "x": -0.0 }]), "k:\n  - 2\n  - x: -0\n"),
            ] {
                fs::write(m.path(), "").unwrap();
                m.set("k", value).unwrap();
                assert_eq!(fs::read_to_string(m.path()).unwrap(), text);
            }
        }

        #[test]
        fn set_edits_a_file_load_cannot_read() {
            let tmp = tempfile::tempdir().unwrap();
            let m = app(tmp.path());
            // `load` reads no `yes` as a boolean, tagged or not.
            fs::write(m.path(), "on: !!bool yes\n").unwrap();
            assert!(matches!(
                m.read_strict(),
                Err(FileProblem::Malformed { .. })
            ));
            m.set("library.path", json!("/books")).unwrap();
            assert_eq!(
                fs::read_to_string(m.path()).unwrap(),
                "on: !!bool yes\nlibrary:\n  path: /books\n"
            );
        }

        #[test]
        fn a_value_that_would_not_read_back_is_refused() {
            let tmp = tempfile::tempdir().unwrap();
            let m = app(tmp.path());
            fs::write(m.path(), "theme: dark\n").unwrap();
            // serde-saphyr 2.0 reads the key `nUll` as null, and then the file as
            // malformed. 2.2 reads it as the string, so there `set` writes it.
            if parse_typed::<serde_json::Value>("nUll: 1\n").is_ok() {
                m.set("library", json!({ "nUll": 1 })).unwrap();
                assert_eq!(
                    fs::read_to_string(m.path()).unwrap(),
                    "theme: dark\nlibrary:\n  nUll: 1\n"
                );
                return;
            }
            let err = m.set("library", json!({ "nUll": 1 })).unwrap_err();
            assert!(matches!(err, FileProblem::Malformed { .. }), "{err:?}");
            assert_eq!(fs::read_to_string(m.path()).unwrap(), "theme: dark\n");
        }

        #[test]
        fn a_key_written_as_a_number_is_refused_until_it_is_quoted() {
            let tmp = tempfile::tempdir().unwrap();
            let m = tree(tmp.path());
            for (text, key, at) in [
                ("ports:\n  8080: web\n", "ports.8080", "ports.8080"),
                ("ports: {8080: web}\n", "ports.8080", "ports.8080"),
                ("0x1F: {a: 1}\n", "0x1F.b", "0x1F"),
                ("0x1F: {a: 1}\n", "0x1F.a", "0x1F"),
                ("true: 1\n", "true", "true"),
            ] {
                fs::write(m.path(), text).unwrap();
                for err in [
                    m.set(key, json!("x")).unwrap_err(),
                    m.remove(key).unwrap_err(),
                ] {
                    assert!(matches!(err, FileProblem::Malformed { .. }), "{err:?}");
                    let source = std::error::Error::source(&err).unwrap().to_string();
                    assert!(source.contains(&format!("{at:?}")), "{source}");
                }
                assert_eq!(fs::read_to_string(m.path()).unwrap(), text);
            }

            fs::write(m.path(), "ports:\n  '8080': web\n  9: x\n").unwrap();
            m.set("ports.8080", json!("api")).unwrap();
            m.set("ports.70", json!("new")).unwrap();
            assert_eq!(
                m.load(),
                json!({ "ports": { "8080": "api", "9": "x", "70": "new" } })
            );
            m.remove("ports.8080").unwrap();
            m.remove("ports.1").unwrap();
            assert_eq!(m.load(), json!({ "ports": { "9": "x", "70": "new" } }));
        }

        #[test]
        fn set_refuses_a_list() {
            let tmp = tempfile::tempdir().unwrap();
            let m = app(tmp.path());
            fs::write(m.path(), "- a\n- b\n").unwrap();

            let err = m.set("library.path", json!("/books")).unwrap_err();
            assert!(matches!(err, FileProblem::Malformed { .. }), "{err:?}");
            let source = std::error::Error::source(&err).unwrap();
            assert!(source.downcast_ref::<EditError>().is_some());
            assert_eq!(fs::read_to_string(m.path()).unwrap(), "- a\n- b\n");
        }

        #[test]
        fn set_refuses_an_alias() {
            let tmp = tempfile::tempdir().unwrap();
            let m = app(tmp.path());
            let text = "defaults: &d\n  path: /x\nlibrary: *d\n";
            fs::write(m.path(), text).unwrap();

            let err = m.set("library.path", json!("/books")).unwrap_err();
            assert!(matches!(err, FileProblem::Malformed { .. }), "{err:?}");
            assert_eq!(fs::read_to_string(m.path()).unwrap(), text);
        }

        #[test]
        fn set_refuses_several_documents() {
            let tmp = tempfile::tempdir().unwrap();
            let m = app(tmp.path());
            let text = "a: 1\n---\nb: 2\n";
            fs::write(m.path(), text).unwrap();

            let err = m.set("library.path", json!("/books")).unwrap_err();
            assert!(matches!(err, FileProblem::Malformed { .. }), "{err:?}");
            assert_eq!(fs::read_to_string(m.path()).unwrap(), text);
        }

        #[test]
        fn a_key_with_an_empty_segment_is_malformed() {
            let tmp = tempfile::tempdir().unwrap();
            let m = app(tmp.path());
            for key in ["", ".", "library.", ".path", "library..path"] {
                let err = m.set(key, json!("/books")).unwrap_err();
                assert!(matches!(err, FileProblem::Malformed { .. }), "{key:?}");
                let err = m.remove(key).unwrap_err();
                assert!(matches!(err, FileProblem::Malformed { .. }), "{key:?}");
            }
            assert!(!m.path().exists());
        }

        #[test]
        fn remove_of_a_missing_parent_writes_nothing() {
            let tmp = tempfile::tempdir().unwrap();
            let m = app(tmp.path());

            // No file: nothing is made.
            m.remove("library.path").unwrap();
            assert!(!m.path().exists());

            fs::write(m.path(), "theme: dark\n").unwrap();
            let before = age(&m.path());
            m.remove("library.path").unwrap();
            assert_eq!(modified(&m.path()), before);
            assert_eq!(fs::read_to_string(m.path()).unwrap(), "theme: dark\n");
        }

        #[test]
        fn a_change_between_read_and_write_is_read_again() {
            let tmp = tempfile::tempdir().unwrap();
            let m = app(tmp.path());
            let path = m.path();
            fs::write(&path, "library:\n  path: /old\n").unwrap();

            let mut calls = 0;
            m.edit_with(&path, "library.path", Some(&json!("/new")), |p| {
                calls += 1;
                if calls == 1 {
                    // A person saves the file after the read.
                    fs::write(p, "library:\n  path: /old\ntheme: dark\n").unwrap();
                }
            })
            .unwrap();

            assert_eq!(calls, 2);
            assert_eq!(
                fs::read_to_string(&path).unwrap(),
                "library:\n  path: /new\ntheme: dark\n"
            );
        }

        #[test]
        fn a_second_change_is_unwritable() {
            let tmp = tempfile::tempdir().unwrap();
            let m = app(tmp.path());
            let path = m.path();
            fs::write(&path, "library:\n  path: /old\n").unwrap();

            let mut calls = 0;
            let err = m
                .edit_with(&path, "library.path", Some(&json!("/new")), |p| {
                    calls += 1;
                    fs::write(p, format!("library:\n  path: /old\nedit: {calls}\n")).unwrap();
                })
                .unwrap_err();

            assert_eq!(calls, 2);
            assert!(matches!(err, FileProblem::Unwritable { .. }), "{err:?}");
            // The message names the file and quotes none of its contents.
            assert_eq!(err.to_string(), format!("cannot write {}", path.display()));
            let source = std::error::Error::source(&err).unwrap();
            assert!(matches!(
                source.downcast_ref::<WriteError>(),
                Some(WriteError::Conflict { .. })
            ));
            assert_eq!(
                fs::read_to_string(&path).unwrap(),
                "library:\n  path: /old\nedit: 2\n"
            );
        }

        #[test]
        fn a_file_that_appears_after_the_read_is_read_again() {
            let tmp = tempfile::tempdir().unwrap();
            let m = app(tmp.path());
            let path = m.path();

            let mut calls = 0;
            m.edit_with(&path, "library.path", Some(&json!("/new")), |p| {
                calls += 1;
                if calls == 1 {
                    fs::write(p, "# made by hand\ntheme: dark\n").unwrap();
                }
            })
            .unwrap();

            assert_eq!(calls, 2);
            assert_eq!(
                fs::read_to_string(&path).unwrap(),
                "# made by hand\ntheme: dark\nlibrary:\n  path: /new\n"
            );
        }

        // Making a link on Windows needs a privilege CI may not have.
        #[cfg(unix)]
        #[test]
        fn set_writes_through_a_link() {
            let tmp = tempfile::tempdir().unwrap();
            let dotfiles = tmp.path().join("dotfiles");
            fs::create_dir_all(&dotfiles).unwrap();
            let target = dotfiles.join("app.yaml");
            fs::write(&target, "# mine\nlibrary:\n  path: /old\n").unwrap();
            let folder = tmp.path().join("app");
            fs::create_dir_all(&folder).unwrap();
            let m = app(&folder);
            std::os::unix::fs::symlink(&target, m.path()).unwrap();

            m.set("library.path", json!("/new")).unwrap();
            assert!(fs::symlink_metadata(m.path()).unwrap().is_symlink());
            assert_eq!(
                fs::read_to_string(&target).unwrap(),
                "# mine\nlibrary:\n  path: /new\n"
            );
            m.remove("library.path").unwrap();
            assert!(fs::symlink_metadata(m.path()).unwrap().is_symlink());
            assert_eq!(
                fs::read_to_string(&target).unwrap(),
                "# mine\nlibrary: {}\n"
            );
        }

        #[cfg(unix)]
        #[test]
        fn set_makes_the_missing_file_a_link_points_to() {
            use std::os::unix::fs::symlink;

            let tmp = tempfile::tempdir().unwrap();
            let folder = tmp.path().join("dotfiles").join("app");
            fs::create_dir_all(&folder).unwrap();
            // The app's folder is a link too, so the relative link starts in `dotfiles/app`.
            symlink(&folder, tmp.path().join("app")).unwrap();
            let m = app(&tmp.path().join("app"));
            symlink("../next.yaml", m.path()).unwrap();
            let next = tmp.path().join("dotfiles").join("next.yaml");
            symlink("new/app.yaml", &next).unwrap();

            m.remove("library.path").unwrap();
            assert!(!tmp.path().join("dotfiles").join("new").exists());

            m.set("library.path", json!("/books")).unwrap();
            for link in [&m.path(), &next] {
                assert!(fs::symlink_metadata(link).unwrap().is_symlink());
            }
            assert_eq!(
                fs::read_to_string(tmp.path().join("dotfiles/new/app.yaml")).unwrap(),
                "library:\n  path: /books\n"
            );
            assert_eq!(m.load().library.path.as_deref(), Some("/books"));
        }

        #[cfg(unix)]
        #[test]
        fn a_link_to_a_missing_file_is_followed_part_by_part() {
            use std::os::unix::fs::symlink;

            let tmp = tempfile::tempdir().unwrap();
            let m = app(tmp.path());
            symlink("missing/../made.yaml", m.path()).unwrap();
            m.set("library.path", json!("/books")).unwrap();
            assert!(tmp.path().join("made.yaml").is_file());
            assert!(!tmp.path().join("missing").exists());

            // `..` after a linked folder is the parent of where that link leads.
            fs::create_dir_all(tmp.path().join("else/deep")).unwrap();
            symlink("else/deep", tmp.path().join("linked")).unwrap();
            fs::remove_file(m.path()).unwrap();
            symlink("linked/../new/made.yaml", m.path()).unwrap();
            m.set("library.path", json!("/books")).unwrap();
            assert!(tmp.path().join("else/new/made.yaml").is_file());
            assert!(!tmp.path().join("new").exists());

            // A link back to itself is refused, and stays a link.
            fs::remove_file(m.path()).unwrap();
            symlink("missing/../config.yaml", m.path()).unwrap();
            let err = m.set("library.path", json!("/books")).unwrap_err();
            assert!(matches!(err, FileProblem::Unreadable { .. }), "{err:?}");
            assert!(fs::symlink_metadata(m.path()).unwrap().is_symlink());
        }
    }
}
