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
use std::path::{Path, PathBuf};

use etag_write::WriteError;
use serde::de::DeserializeOwned;
use tiered_dirs::TieredDirs;
use yaml_splice::{EditError, EditOptions, FieldEdit, PathSegment};

use crate::file::{FileProblem, yaml_options};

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
    /// `Ok(None)` means there is no file. An empty file (nothing, only
    /// comments, or `null`) is an empty mapping, as in `load`: `Ok(Some(_))`
    /// with each field's serde default.
    ///
    /// # Errors
    ///
    /// [`FileProblem::Unreadable`] when the file exists but cannot be read.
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
    /// be set.
    ///
    /// When the file is a symbolic link, such as one into a dotfiles
    /// repository, the file it points to is edited and the link stays.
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
    ///   path, several documents, a scalar where the key needs a mapping),
    ///   and when `key` is empty or has an empty segment. The file is left as
    ///   it was.
    /// - [`FileProblem::Unwritable`] when the file or its folder cannot be
    ///   written, or the file changed on disk a second time.
    pub fn set(&self, key: &str, value: serde_json::Value) -> Result<(), FileProblem> {
        self.edit_with(&self.path(), key, Some(&value), |_| {})
    }

    /// Remove the setting at a dotted `key` from the file in force, so it
    /// goes back to its default. The rest of the file stays as it was, as in
    /// [`set`](MachineConfigFile::set). A missing file, a missing key and a
    /// missing parent key write nothing. Removing the only key of a mapping
    /// leaves `{}`.
    ///
    /// **Stability:** stable in 0.x.
    ///
    /// # Errors
    ///
    /// As [`set`](MachineConfigFile::set), except that a missing parent is
    /// no error.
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
        let edit = match value {
            Some(value) => FieldEdit::SetPath {
                path: segments,
                value: yaml_splice::Value::from(value),
            },
            None => FieldEdit::RemovePath { path: segments },
        };
        // A link is followed, so the file it points to gets the edit and the
        // link stays. The atomic write would otherwise replace the link with
        // a regular file.
        let is_link = std::fs::symlink_metadata(path).is_ok_and(|meta| meta.is_symlink());
        let target = if is_link {
            std::fs::canonicalize(path).map_err(|err| FileProblem::unreadable(path, err))?
        } else {
            path.to_path_buf()
        };
        let mut read_again = true;
        loop {
            let current = read_bytes(&target)?;
            let Some(bytes) = edited(path, current.as_deref(), &edit)? else {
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

/// The file's bytes, or `None` when there is no file.
fn read_bytes(path: &Path) -> Result<Option<Vec<u8>>, FileProblem> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(FileProblem::unreadable(path, err)),
    }
}

/// The bytes after `edit`, or `None` when there is nothing to write: the
/// edit changes nothing, or removes from a file or a parent that is not
/// there. A missing file is an empty text.
fn edited(
    path: &Path,
    current: Option<&[u8]>,
    edit: &FieldEdit,
) -> Result<Option<Vec<u8>>, FileProblem> {
    let removing = matches!(edit, FieldEdit::RemovePath { .. });
    if removing && current.is_none() {
        return Ok(None);
    }
    let options = EditOptions::default().case_sensitive(true);
    match yaml_splice::edit_yaml_with(
        current.unwrap_or_default(),
        std::slice::from_ref(edit),
        &options,
    ) {
        Ok(outcome) if outcome.changed => Ok(Some(outcome.bytes)),
        Ok(_) => Ok(None),
        Err(EditError::PathNotFound { .. }) if removing => Ok(None),
        Err(err) => Err(FileProblem::malformed(path, err)),
    }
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
    if !path.is_file() {
        return Ok(None);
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
    }
}
