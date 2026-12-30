//! The walk.
//!
//! For each folder: list it, sort the names, and for each name in turn:
//!
//! 1. drop it if it is in [`WalkOptions::skip_names`];
//! 2. drop a folder in [`WalkOptions::prune_dirs`];
//! 3. ask [`WalkOptions::filter`]; a folder it refuses is not entered;
//! 4. enter a folder; stat a file, apply [`WalkOptions::symlinks`] and list
//!    it.
//!
//! The starting folder is never judged, neither its name nor whether it is a
//! symlink: the caller chose it.

use std::cell::OnceCell;
use std::fmt;
use std::path::{Path, PathBuf};

use vfs_seam::{DirEntry, Metadata, Vfs, VfsError};

/// What the walk does with a symlink.
///
/// A [`Vfs`] lists a symlinked folder as a file, so under every policy the
/// walk never enters one it finds. The folder the walk starts in is the
/// caller's choice: it is entered even when it is a symlink, or is reached
/// through one, under every policy.
///
/// The stat is what tells a symlink from a file. An entry that cannot be
/// statted is not known to be a symlink, so every policy lets it through unless
/// [`Errors::Propagate`] fails the walk.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Symlinks {
    /// List it like a file, with [`Entry::is_symlink`] set. Its size and time
    /// describe the link, not its target.
    #[default]
    List,
    /// List it as [`Symlinks::List`] does when it leads to a file inside the
    /// walk's root, and leave it out otherwise: when it leads out of the root
    /// or to a folder, dangles or loops, or when the host cannot resolve links
    /// ([`Vfs::sees_links`]). [`Entry::target`] says where it leads. See
    /// [`link_target`], which also says what the root is and what this check
    /// cannot see.
    Inside,
    /// Leave it out.
    Skip,
    /// Fail the walk with [`WalkError::Symlink`].
    Refuse,
}

/// What the walk does when a folder cannot be listed or a file cannot be
/// statted.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Errors {
    /// Carry on. A folder that cannot be listed yields nothing; a file that
    /// cannot be statted is listed with size 0 and no time.
    #[default]
    Skip,
    /// As [`Errors::Skip`], and record each error in
    /// [`WalkOutcome::errors`]. [`walk_subtree`] returns them; [`walk`] drops
    /// them.
    Report,
    /// Fail the walk with [`WalkError::Io`].
    Propagate,
}

/// A file or folder the walk is about to take, as the filter sees it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Candidate<'a> {
    /// Relative to the walk's root, `/`-separated.
    pub rel: &'a str,
    /// The last segment of `rel`.
    pub name: &'a str,
    /// A folder, not a file. A symlinked folder is a file here.
    pub is_dir: bool,
}

/// The caller's test on each entry: `true` keeps it. Asked before any stat,
/// so it costs no I/O.
pub type Filter<'f> = &'f dyn Fn(&Candidate<'_>) -> bool;

/// How to walk. The default walks everything, lists symlinks and skips
/// errors.
#[derive(Clone, Default)]
pub struct WalkOptions<'f> {
    /// File and folder names dropped wherever they appear, such as
    /// `.DS_Store`. Exact, case-sensitive matches on the name alone.
    pub skip_names: Vec<String>,
    /// Folder names never entered, such as `.git` or `node_modules`. Exact,
    /// case-sensitive matches on the name alone. A file of that name stays.
    pub prune_dirs: Vec<String>,
    /// The caller's own rule, asked of every file and folder that passes the
    /// two lists. A folder it refuses is not entered.
    pub filter: Option<Filter<'f>>,
    /// What to do with a symlink.
    pub symlinks: Symlinks,
    /// What to do with an I/O error.
    pub errors: Errors,
}

impl fmt::Debug for WalkOptions<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("WalkOptions")
            .field("skip_names", &self.skip_names)
            .field("prune_dirs", &self.prune_dirs)
            .field("filter", &self.filter.map(|_| "Fn"))
            .field("symlinks", &self.symlinks)
            .field("errors", &self.errors)
            .finish()
    }
}

/// One file the walk found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    /// Relative to the walk's root, `/`-separated.
    pub rel: String,
    /// The root joined with each segment of `rel`.
    pub abs: PathBuf,
    /// Size in bytes.
    pub size: u64,
    /// Last modification in nanoseconds since the Unix epoch
    /// ([`Metadata::modified_ns`]), from the same [`Vfs::metadata`] call that
    /// produced `size`. `None` when the host could not supply one or the file
    /// could not be statted, which a cache must treat as never fresh.
    pub mtime_ns: Option<i64>,
    /// The entry is a symlink. `size` and `mtime_ns` describe the link; a
    /// cache that stamps file contents must re-stat through it.
    pub is_symlink: bool,
    /// Where a symlink leads, as [`link_target`] answers. Only filled for a
    /// symlink under [`Symlinks::Inside`].
    pub target: Option<Target>,
}

/// The file a symlink leads to. See [`link_target`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    /// Relative to the real path of the walk's root, `/`-separated.
    pub rel: String,
    /// The file's size in bytes, where [`Entry::size`] is the link's own.
    pub size: u64,
}

impl Entry {
    /// [`Entry::mtime_ns`] in whole milliseconds, rounded down.
    pub fn mtime_ms(&self) -> Option<i64> {
        self.mtime_ns.map(vfs_seam::ns_to_ms)
    }

    /// [`Entry::mtime_ns`] in fractional milliseconds, equal to node's
    /// `statSync().mtimeMs` ([`vfs_seam::ns_to_ms_f64`]).
    pub fn mtime_ms_f64(&self) -> Option<f64> {
        self.mtime_ns.map(vfs_seam::ns_to_ms_f64)
    }
}

/// A walk and the errors it skipped.
#[derive(Debug, Default)]
pub struct WalkOutcome {
    /// The files found, in walk order.
    pub entries: Vec<Entry>,
    /// The errors skipped, in the order met. Only filled under
    /// [`Errors::Report`].
    pub errors: Vec<VfsError>,
}

/// Why a walk stopped. Only returned under [`Symlinks::Refuse`] or
/// [`Errors::Propagate`].
#[derive(Debug, thiserror::Error)]
pub enum WalkError {
    /// A symlink, under [`Symlinks::Refuse`].
    #[error("{}: a symlink, and this walk refuses them", .0.display())]
    Symlink(PathBuf),
    /// A folder that could not be listed or a file that could not be
    /// statted, under [`Errors::Propagate`].
    #[error(transparent)]
    Io(#[from] VfsError),
}

/// Every file under `root` through `vfs`, in walk order.
///
/// With the default options nothing fails. [`Symlinks::Refuse`] and
/// [`Errors::Propagate`] turn a symlink or an I/O error into an error. Under
/// [`Errors::Report`], [`walk_subtree`] returns what was skipped; this
/// function drops it.
pub fn walk(vfs: &dyn Vfs, root: &Path, opts: &WalkOptions<'_>) -> Result<Vec<Entry>, WalkError> {
    Ok(walk_subtree(vfs, root, "", opts)?.entries)
}

/// Every file under the folder `sub` (relative to `root`, `/`-separated; empty
/// for `root` itself), with each entry named relative to `root`, and the
/// errors skipped under [`Errors::Report`].
///
/// Naming entries from `root` lets a caller walk several subtrees of one
/// tree and key them all the same way, and lets the filter judge the whole
/// path, folders above `sub` included. The filter and the two name lists are
/// not asked about `sub` itself or the folders above it.
///
/// Empty and `.` segments in `sub` are dropped, so `./a//b/` is `a/b`. The
/// others are kept as they are, `..` too, and nothing here keeps the walk
/// inside `root`: a caller that takes `sub` from someone else checks it first.
pub fn walk_subtree(
    vfs: &dyn Vfs,
    root: &Path,
    sub: &str,
    opts: &WalkOptions<'_>,
) -> Result<WalkOutcome, WalkError> {
    let mut walker = Walker::new(vfs, root, opts, Find::Files);
    walker.start(sub)?;
    Ok(walker.out)
}

/// Every empty folder under the folder `sub` (relative to `root`,
/// `/`-separated; empty for `root` itself), each named relative to `root`, in
/// walk order.
///
/// It enters the folders [`walk_subtree`] enters with the same arguments, so
/// the two together say what a tree holds. A folder is empty when the host
/// lists nothing in it: one that holds only names `opts` leaves out is not
/// empty. `sub` itself is reported when it is empty, but not `root`, which has
/// no name relative to itself. A symlinked folder below `sub` is never entered,
/// so it is never reported.
///
/// No file is statted, so [`WalkOptions::symlinks`] has no effect.
/// [`WalkOptions::errors`] applies to a folder that cannot be listed:
/// [`Errors::Propagate`] fails with it, and the other two leave the folder out
/// and do not say so.
///
/// # Examples
///
/// ```
/// use std::path::Path;
/// use vfs_seam::{MemVfs, Vfs};
/// use vfs_walk::{WalkOptions, empty_dirs};
///
/// let fs = MemVfs::new();
/// fs.insert("/out/a/note.md", "x").unwrap();
/// fs.create_dir_all(Path::new("/out/b/c")).unwrap();
///
/// let found = empty_dirs(&fs, Path::new("/out"), "", &WalkOptions::default()).unwrap();
/// assert_eq!(found, ["b/c"]);
/// ```
pub fn empty_dirs(
    vfs: &dyn Vfs,
    root: &Path,
    sub: &str,
    opts: &WalkOptions<'_>,
) -> Result<Vec<String>, WalkError> {
    let mut walker = Walker::new(vfs, root, opts, Find::EmptyDirs);
    walker.start(sub)?;
    Ok(walker.empty_dirs)
}

/// The file the symlink at `link` leads to, through every link on the way.
/// `None` when it does not lead to a file inside `root`: it leads out or to a folder, dangles or
/// loops, or its real path is not UTF-8. `None` too when `vfs` cannot resolve
/// links ([`Vfs::sees_links`]), because a link could then hide where it leads.
///
/// `root` may itself be a symlink or lie behind one. For a walk it is the
/// `root` given to [`walk_subtree`], not `sub`: when `sub` is a symlink to a
/// folder outside `root`, a link in there to a file beside it leads out.
///
/// The answer is a snapshot: a link changed afterwards is not seen. Nor is a
/// hard link, which no path check can tell from the file.
pub fn link_target(vfs: &dyn Vfs, root: &Path, link: &Path) -> Option<Target> {
    target_under(vfs, &real_root(vfs, root)?, link)
}

/// `root` with its links resolved, or `None` when `vfs` cannot do that.
fn real_root(vfs: &dyn Vfs, root: &Path) -> Option<PathBuf> {
    if !vfs.sees_links() {
        return None;
    }
    vfs.canonicalize(root).ok()
}

/// [`link_target`] with the root already resolved.
fn target_under(vfs: &dyn Vfs, real_root: &Path, link: &Path) -> Option<Target> {
    let real = vfs.canonicalize(link).ok()?;
    let below: Vec<&str> = real
        .strip_prefix(real_root)
        .ok()?
        .components()
        .map(|c| c.as_os_str().to_str())
        .collect::<Option<_>>()?;
    let meta = vfs.metadata(&real).ok()?;
    (!meta.is_dir && !meta.is_symlink).then(|| Target {
        rel: below.join("/"),
        size: meta.len,
    })
}

/// What a [`Walker`] collects.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Find {
    /// The files, in [`Walker::out`].
    Files,
    /// The empty folders, in [`Walker::empty_dirs`]. Files are not statted.
    EmptyDirs,
}

/// One walk's state.
struct Walker<'a, 'f> {
    vfs: &'a dyn Vfs,
    opts: &'a WalkOptions<'f>,
    root: &'a Path,
    /// [`real_root`] of `root`, asked at the first symlink.
    real_root: OnceCell<Option<PathBuf>>,
    find: Find,
    out: WalkOutcome,
    empty_dirs: Vec<String>,
}

/// A folder the walk is in, with its entries still to visit.
struct Folder {
    path: PathBuf,
    /// Relative to the walk's root, empty for the root.
    rel: String,
    entries: std::vec::IntoIter<DirEntry>,
}

impl<'a, 'f> Walker<'a, 'f> {
    fn new(vfs: &'a dyn Vfs, root: &'a Path, opts: &'a WalkOptions<'f>, find: Find) -> Self {
        Walker {
            vfs,
            opts,
            root,
            real_root: OnceCell::new(),
            find,
            out: WalkOutcome::default(),
            empty_dirs: Vec::new(),
        }
    }

    /// Walks the folder `sub`, as [`walk_subtree`] reads it.
    fn start(&mut self, sub: &str) -> Result<(), WalkError> {
        let rel: String = sub
            .split('/')
            .filter(|seg| !seg.is_empty() && *seg != ".")
            .collect::<Vec<_>>()
            .join("/");
        self.run(join_rel(self.root, &rel), rel)
    }

    /// Walks the folder `path` (relative `rel`, empty for the root), depth
    /// first and in name order.
    ///
    /// The folders the walk is in are a `Vec` and not calls of this function,
    /// so a deep tree cannot overflow the thread's stack, which would abort
    /// the process.
    fn run(&mut self, path: PathBuf, rel: String) -> Result<(), WalkError> {
        let mut open = Vec::new();
        open.extend(self.list(path, rel)?);
        while let Some(folder) = open.last_mut() {
            let Some(entry) = folder.entries.next() else {
                open.pop();
                continue;
            };
            let name = entry.name;
            if self.opts.skip_names.contains(&name) {
                continue;
            }
            if entry.is_dir && self.opts.prune_dirs.contains(&name) {
                continue;
            }
            let child_rel = if folder.rel.is_empty() {
                name.clone()
            } else {
                format!("{}/{name}", folder.rel)
            };
            if let Some(filter) = self.opts.filter {
                let candidate = Candidate {
                    rel: &child_rel,
                    name: &name,
                    is_dir: entry.is_dir,
                };
                if !filter(&candidate) {
                    continue;
                }
            }
            let path = folder.path.join(&name);
            if entry.is_dir {
                open.extend(self.list(path, child_rel)?);
            } else if self.find == Find::Files {
                self.file(path, child_rel)?;
            }
        }
        Ok(())
    }

    /// Lists the folder `path` and sorts its entries by name. `None` when it
    /// cannot be listed and the error policy carries on.
    fn list(&mut self, path: PathBuf, rel: String) -> Result<Option<Folder>, WalkError> {
        let mut entries = match self.vfs.read_dir(&path) {
            Ok(entries) => entries,
            Err(e) => return self.error(e).map(|()| None),
        };
        if entries.is_empty() && self.find == Find::EmptyDirs && !rel.is_empty() {
            self.empty_dirs.push(rel.clone());
        }
        entries.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(Some(Folder {
            path,
            rel,
            entries: entries.into_iter(),
        }))
    }

    /// Stats the file `path` (relative `rel`), applies the symlink policy and
    /// lists it.
    fn file(&mut self, path: PathBuf, rel: String) -> Result<(), WalkError> {
        let meta = match self.vfs.metadata(&path) {
            Ok(m) => Some(m),
            Err(e) => {
                self.error(e)?;
                None
            }
        };
        let (size, mtime_ns, is_symlink) = meta
            .map(|m: Metadata| (m.len, m.modified_ns, m.is_symlink))
            .unwrap_or((0, None, false));
        let mut target = None;
        if is_symlink {
            match self.opts.symlinks {
                Symlinks::List => {}
                Symlinks::Inside => {
                    let root = self
                        .real_root
                        .get_or_init(|| real_root(self.vfs, self.root));
                    target = root
                        .as_deref()
                        .and_then(|root| target_under(self.vfs, root, &path));
                    if target.is_none() {
                        return Ok(());
                    }
                }
                Symlinks::Skip => return Ok(()),
                Symlinks::Refuse => return Err(WalkError::Symlink(path)),
            }
        }
        self.out.entries.push(Entry {
            rel,
            abs: path,
            size,
            mtime_ns,
            is_symlink,
            target,
        });
        Ok(())
    }

    /// Applies the error policy: `Err` under [`Errors::Propagate`], `Ok`
    /// otherwise.
    fn error(&mut self, e: VfsError) -> Result<(), WalkError> {
        match self.opts.errors {
            Errors::Skip => Ok(()),
            Errors::Report => {
                self.out.errors.push(e);
                Ok(())
            }
            Errors::Propagate => Err(e.into()),
        }
    }
}

/// `root` joined with each segment of a `/`-separated relative path.
fn join_rel(root: &Path, rel: &str) -> PathBuf {
    let mut path = root.to_path_buf();
    for seg in rel.split('/').filter(|s| !s.is_empty()) {
        path.push(seg);
    }
    path
}

#[cfg(test)]
mod tests {
    use super::*;
    use vfs_seam::MemVfs;

    const R: &str = "/r";

    fn tree(files: &[&str]) -> MemVfs {
        let d = MemVfs::new();
        for rel in files {
            d.insert(Path::new(R).join(rel), "x").unwrap();
        }
        d
    }

    fn rels(entries: Vec<Entry>) -> Vec<String> {
        entries.into_iter().map(|e| e.rel).collect()
    }

    fn w(d: &MemVfs, opts: &WalkOptions<'_>) -> Vec<String> {
        rels(walk(d, Path::new(R), opts).unwrap())
    }

    #[test]
    fn the_default_walk_lists_every_file_in_tree_order() {
        // Names sort as `String`s, by bytes, so `Zed` precedes `apple` and `z`
        // precedes `é`. Dot names are ordinary names here.
        let d = tree(&["apple/note.md", "Zed/note.md", "é.md", "z.md", ".hidden"]);
        assert_eq!(
            w(&d, &WalkOptions::default()),
            vec![".hidden", "Zed/note.md", "apple/note.md", "z.md", "é.md"]
        );
    }

    #[test]
    fn skip_names_and_prune_dirs_drop_entries_by_name() {
        let d = tree(&[
            "a/.DS_Store",
            "a/b.txt",
            "node_modules/pkg/readme.md",
            ".git/HEAD",
        ]);
        let opts = WalkOptions {
            skip_names: vec![".DS_Store".into()],
            prune_dirs: vec!["node_modules".into(), ".git".into()],
            ..Default::default()
        };
        assert_eq!(w(&d, &opts), vec!["a/b.txt"]);
        // A pruned name is a folder rule: a file of that name stays.
        d.insert(Path::new(R).join("a/node_modules"), "x").unwrap();
        assert_eq!(w(&d, &opts), vec!["a/b.txt", "a/node_modules"]);
    }

    #[test]
    fn the_filter_drops_files_and_prunes_folders() {
        let d = tree(&["keep/a.md", "keep/b.png", "drop/c.md"]);
        let asked = std::cell::RefCell::new(Vec::new());
        let filter = |c: &Candidate<'_>| {
            asked.borrow_mut().push((c.rel.to_owned(), c.is_dir));
            c.rel != "drop" && !c.name.ends_with(".png")
        };
        let opts = WalkOptions {
            filter: Some(&filter),
            ..Default::default()
        };
        assert_eq!(w(&d, &opts), vec!["keep/a.md"]);
        // A refused folder is not entered, so nothing below it is asked.
        assert!(!asked.borrow().iter().any(|(rel, _)| rel == "drop/c.md"));
        assert!(asked.borrow().contains(&("keep".to_owned(), true)));
    }

    #[test]
    fn a_subtree_walk_names_entries_from_the_root() {
        let d = tree(&["a/b/c.md", "a/d.md", "e.md"]);
        let filter = |c: &Candidate<'_>| c.rel.starts_with("a/b");
        let opts = WalkOptions {
            filter: Some(&filter),
            ..Default::default()
        };
        let out = walk_subtree(&d, Path::new(R), "a/b", &opts).unwrap();
        assert_eq!(rels(out.entries.clone()), vec!["a/b/c.md"]);
        assert_eq!(
            out.entries[0].abs,
            Path::new(R).join("a").join("b").join("c.md")
        );
        // Empty and `.` segments are dropped, so each of these is `a/b`, for
        // the filter too.
        for sub in ["a//b/", "./a/b", "a/./b/."] {
            let same = walk_subtree(&d, Path::new(R), sub, &opts).unwrap();
            assert_eq!(same.entries, out.entries, "{sub}");
        }
        let dot = walk_subtree(&d, Path::new(R), ".", &opts).unwrap();
        assert!(dot.entries.is_empty(), "the filter refuses the folder `a`");
    }

    #[test]
    fn empty_dirs_are_the_folders_that_hold_nothing() {
        let d = tree(&["a/x.md", "ds/.DS_Store", "node_modules/p/x.js"]);
        for rel in ["b/c", "b/a", "z", "node_modules/q", "no/deep"] {
            d.create_dir_all(&Path::new(R).join(rel)).unwrap();
        }
        let found = |sub: &str, opts: &WalkOptions<'_>| empty_dirs(&d, Path::new(R), sub, opts);
        assert_eq!(
            found("", &WalkOptions::default()).unwrap(),
            ["b/a", "b/c", "no/deep", "node_modules/q", "z"]
        );
        // `ds` holds a name the options leave out, so it is not empty. A
        // folder the walk does not enter is not looked at.
        let filter = |c: &Candidate<'_>| c.rel != "no";
        let opts = WalkOptions {
            skip_names: vec![".DS_Store".into()],
            prune_dirs: vec!["node_modules".into()],
            filter: Some(&filter),
            ..Default::default()
        };
        assert_eq!(found("", &opts).unwrap(), ["b/a", "b/c", "z"]);
        // Named from the root, the start included.
        assert_eq!(
            found("./b/", &WalkOptions::default()).unwrap(),
            ["b/a", "b/c"]
        );
        assert_eq!(found("b/c", &WalkOptions::default()).unwrap(), ["b/c"]);
        // One that cannot be listed is not known to be empty.
        assert!(
            found("missing", &WalkOptions::default())
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn an_empty_root_is_not_named_and_a_missing_one_follows_the_error_policy() {
        let d = MemVfs::new();
        let strict = WalkOptions {
            errors: Errors::Propagate,
            ..Default::default()
        };
        let found = |opts: &WalkOptions<'_>| empty_dirs(&d, Path::new(R), "", opts);
        assert!(found(&WalkOptions::default()).unwrap().is_empty());
        assert!(matches!(found(&strict), Err(WalkError::Io(e)) if e.is_not_found()));
        d.create_dir_all(Path::new(R)).unwrap();
        assert!(found(&strict).unwrap().is_empty());
    }

    /// A tree of `levels` nested folders named `a`, each with a file `z`
    /// after it. `MemVfs` takes too long to build one this deep.
    #[derive(Debug)]
    struct Deep {
        levels: usize,
    }

    impl Vfs for Deep {
        fn read_dir(&self, path: &Path) -> Result<Vec<DirEntry>, VfsError> {
            // `/r` is level 0 and each `/a` adds one.
            let level = (path.as_os_str().len() - R.len()) / 2;
            let entry = |name: &str, is_dir| DirEntry {
                name: name.to_owned(),
                is_dir,
            };
            let mut entries = vec![entry("z", false)];
            if level < self.levels {
                entries.push(entry("a", true));
            }
            Ok(entries)
        }
        fn metadata(&self, _: &Path) -> Result<Metadata, VfsError> {
            Ok(Metadata::file_ns(1, None))
        }
        fn exists(&self, _: &Path) -> bool {
            true
        }
        fn is_executable(&self, _: &Path) -> bool {
            false
        }
        fn read_file(&self, _: &Path) -> Result<Vec<u8>, VfsError> {
            unimplemented!("the walk only lists and stats")
        }
        fn write_file(&self, _: &Path, _: &[u8]) -> Result<(), VfsError> {
            unimplemented!("the walk only lists and stats")
        }
        fn create_dir_all(&self, _: &Path) -> Result<(), VfsError> {
            unimplemented!("the walk only lists and stats")
        }
        fn set_executable(&self, _: &Path, _: bool) -> Result<(), VfsError> {
            unimplemented!("the walk only lists and stats")
        }
        fn rename(&self, _: &Path, _: &Path) -> Result<(), VfsError> {
            unimplemented!("the walk only lists and stats")
        }
        fn remove(&self, _: &Path) -> Result<(), VfsError> {
            unimplemented!("the walk only lists and stats")
        }
        fn write_if(
            &self,
            _: &Path,
            _: &[u8],
            _: vfs_seam::Expect<'_>,
        ) -> Result<vfs_seam::WriteOutcome, VfsError> {
            unimplemented!("the walk only lists and stats")
        }
        fn write_if_guarantee(&self) -> vfs_seam::WriteIfGuarantee {
            unimplemented!("the walk only lists and stats")
        }
    }

    #[test]
    fn a_deep_tree_does_not_overflow_the_stack() {
        // A walk that called itself for each folder aborted the process here.
        // The small stack makes it do so in a release build too.
        let entries = std::thread::Builder::new()
            .stack_size(256 * 1024)
            .spawn(|| {
                let deep = Deep { levels: 4_000 };
                walk(&deep, Path::new(R), &WalkOptions::default()).unwrap()
            })
            .unwrap()
            .join()
            .unwrap();
        assert_eq!(entries.len(), 4_001);
        // `a` sorts before `z`, so the deepest file comes first and the
        // root's own comes last.
        assert_eq!(entries[0].rel.len(), 2 * 4_000 + 1);
        assert_eq!(entries[4_000].rel, "z");
    }

    #[test]
    fn entries_carry_the_vfs_size_and_time() {
        let d = MemVfs::new();
        d.insert(Path::new(R).join("a.md"), "abc").unwrap();
        d.set_modified_ns(&Path::new(R).join("a.md"), Some(1_234_000_567))
            .unwrap();
        let entry = walk(&d, Path::new(R), &WalkOptions::default())
            .unwrap()
            .remove(0);
        assert_eq!(entry.size, 3);
        assert_eq!(entry.mtime_ns, Some(1_234_000_567));
        assert_eq!(entry.mtime_ms(), Some(1234));
        assert_eq!(entry.mtime_ms_f64(), Some(1_234.000_567));
        assert_eq!(entry.abs, Path::new(R).join("a.md"));
        assert!(!entry.is_symlink);
    }

    #[test]
    fn a_missing_root_is_empty_reported_or_an_error_as_asked() {
        let d = MemVfs::new();
        assert!(w(&d, &WalkOptions::default()).is_empty());

        let report = WalkOptions {
            errors: Errors::Report,
            ..Default::default()
        };
        let out = walk_subtree(&d, Path::new(R), "", &report).unwrap();
        assert!(out.entries.is_empty());
        assert_eq!(out.errors.len(), 1);
        assert!(out.errors[0].is_not_found());

        let strict = WalkOptions {
            errors: Errors::Propagate,
            ..Default::default()
        };
        assert!(matches!(
            walk(&d, Path::new(R), &strict),
            Err(WalkError::Io(e)) if e.is_not_found()
        ));
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_is_listed_skipped_or_refused() {
        use vfs_seam::NativeVfs;

        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("real.md"), "x").unwrap();
        std::os::unix::fs::symlink(d.path().join("real.md"), d.path().join("link.md")).unwrap();
        std::fs::create_dir(d.path().join("dir")).unwrap();
        std::fs::write(d.path().join("dir/inner.md"), "x").unwrap();
        std::os::unix::fs::symlink(d.path().join("dir"), d.path().join("dirlink")).unwrap();

        let listed = walk(&NativeVfs, d.path(), &WalkOptions::default()).unwrap();
        let link = listed.iter().find(|e| e.rel == "link.md").unwrap();
        assert!(link.is_symlink);
        // A linked folder is listed as a file and never entered.
        assert!(listed.iter().any(|e| e.rel == "dirlink" && e.is_symlink));
        assert!(!listed.iter().any(|e| e.rel.starts_with("dirlink/")));

        let skip = WalkOptions {
            symlinks: Symlinks::Skip,
            ..Default::default()
        };
        assert_eq!(
            rels(walk(&NativeVfs, d.path(), &skip).unwrap()),
            vec!["dir/inner.md", "real.md"]
        );

        let refuse = WalkOptions {
            symlinks: Symlinks::Refuse,
            ..Default::default()
        };
        let err = walk(&NativeVfs, d.path(), &refuse).unwrap_err();
        assert!(matches!(err, WalkError::Symlink(_)), "{err}");

        let inside = WalkOptions {
            symlinks: Symlinks::Inside,
            ..Default::default()
        };
        // The starting folder is the caller's choice, a symlink or not.
        for opts in [WalkOptions::default(), inside, skip, refuse] {
            let out = walk_subtree(&NativeVfs, d.path(), "dirlink", &opts).unwrap();
            assert_eq!(rels(out.entries), vec!["dirlink/inner.md"], "{opts:?}");
        }
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn empty_dirs_enters_no_symlink_and_minds_none() {
        use vfs_seam::NativeVfs;

        let d = tempfile::tempdir().unwrap();
        for rel in ["empty", "links"] {
            std::fs::create_dir(d.path().join(rel)).unwrap();
        }
        symlink("../empty", d.path().join("links/to-empty")).unwrap();
        // `Refuse` fails a walk of files at the link. This one stats no file.
        let opts = WalkOptions {
            symlinks: Symlinks::Refuse,
            errors: Errors::Propagate,
            ..Default::default()
        };
        let found = empty_dirs(&NativeVfs, d.path(), "", &opts).unwrap();
        assert_eq!(found, ["empty"]);
    }

    /// A symlink at `link` to `target`. On Windows it is a directory link when
    /// the target is a directory, else a file link, with `\\` in the target.
    #[cfg(any(unix, windows))]
    fn symlink(target: impl AsRef<Path>, link: impl AsRef<Path>) -> std::io::Result<()> {
        #[cfg(unix)]
        return std::os::unix::fs::symlink(target, link);
        #[cfg(windows)]
        {
            let target = PathBuf::from(target.as_ref().to_str().unwrap().replace('/', "\\"));
            let link = link.as_ref();
            if link.parent().unwrap().join(&target).is_dir() {
                std::os::windows::fs::symlink_dir(target, link)
            } else {
                std::os::windows::fs::symlink_file(target, link)
            }
        }
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn inside_keeps_the_links_that_lead_to_a_file_in_the_root() {
        use vfs_seam::NativeVfs;

        let d = tempfile::tempdir().unwrap();
        let (root, out) = (d.path().join("root"), d.path().join("root-2"));
        std::fs::create_dir_all(root.join("dir")).unwrap();
        std::fs::create_dir(&out).unwrap();
        std::fs::write(root.join("dir/real.md"), "x").unwrap();
        std::fs::write(out.join("secret.md"), "x").unwrap();

        // Kept: a relative link, an absolute one, a link to a link, and one
        // that leaves the root on its way back in.
        symlink("dir/real.md", root.join("in.md")).unwrap();
        symlink(root.join("dir/real.md"), root.join("in-abs.md")).unwrap();
        symlink("in.md", root.join("in-chain.md")).unwrap();
        symlink("../root/dir/real.md", root.join("in-round.md")).unwrap();
        // Left out: outside, also in a folder whose name starts with the
        // root's, also by way of a link in the root; a folder; no file at all.
        symlink(out.join("secret.md"), root.join("out.md")).unwrap();
        symlink(&out, root.join("out-dir")).unwrap();
        symlink("out-dir/secret.md", root.join("out-chain.md")).unwrap();
        symlink("dir", root.join("folder.md")).unwrap();
        symlink("gone.md", root.join("dangling.md")).unwrap();
        symlink("loop.md", root.join("loop.md")).unwrap();

        let opts = WalkOptions {
            symlinks: Symlinks::Inside,
            errors: Errors::Propagate,
            ..Default::default()
        };
        let kept = [
            "dir/real.md",
            "in-abs.md",
            "in-chain.md",
            "in-round.md",
            "in.md",
        ];
        // The root may be reached through a link too.
        let alias = d.path().join("alias");
        symlink(&root, &alias).unwrap();
        for root in [&root, &alias] {
            let entries = walk(&NativeVfs, root, &opts).unwrap();
            for e in &entries {
                let target = e.is_symlink.then(|| Target {
                    rel: "dir/real.md".into(),
                    size: 1,
                });
                assert_eq!(e.target, target, "{}", e.rel);
            }
            assert_eq!(rels(entries), kept);
        }

        // In a subtree, the root still decides what is inside.
        symlink("../in.md", root.join("dir/up.md")).unwrap();
        let sub = walk_subtree(&NativeVfs, &root, "dir", &opts).unwrap();
        assert_eq!(rels(sub.entries), ["dir/real.md", "dir/up.md"]);
        // A start that is a link out of the root is entered, but a link in it
        // to a file beside it leads out of the root.
        symlink("secret.md", out.join("beside.md")).unwrap();
        let away = walk_subtree(&NativeVfs, &root, "out-dir", &opts).unwrap();
        assert_eq!(rels(away.entries), ["out-dir/secret.md"]);
    }

    /// A host that reports a symlink and cannot say where it leads.
    struct Blind;

    impl Vfs for Blind {
        fn read_dir(&self, _: &Path) -> Result<Vec<DirEntry>, VfsError> {
            Ok(vec![DirEntry {
                name: "link.md".into(),
                is_dir: false,
            }])
        }
        fn metadata(&self, _: &Path) -> Result<Metadata, VfsError> {
            Ok(Metadata {
                is_symlink: true,
                ..Metadata::file_ns(1, None)
            })
        }
        fn exists(&self, _: &Path) -> bool {
            true
        }
        fn is_executable(&self, _: &Path) -> bool {
            false
        }
        fn read_file(&self, _: &Path) -> Result<Vec<u8>, VfsError> {
            unimplemented!("the walk only lists and stats")
        }
        fn write_file(&self, _: &Path, _: &[u8]) -> Result<(), VfsError> {
            unimplemented!("the walk only lists and stats")
        }
        fn create_dir_all(&self, _: &Path) -> Result<(), VfsError> {
            unimplemented!("the walk only lists and stats")
        }
        fn set_executable(&self, _: &Path, _: bool) -> Result<(), VfsError> {
            unimplemented!("the walk only lists and stats")
        }
        fn rename(&self, _: &Path, _: &Path) -> Result<(), VfsError> {
            unimplemented!("the walk only lists and stats")
        }
        fn remove(&self, _: &Path) -> Result<(), VfsError> {
            unimplemented!("the walk only lists and stats")
        }
        fn write_if(
            &self,
            _: &Path,
            _: &[u8],
            _: vfs_seam::Expect<'_>,
        ) -> Result<vfs_seam::WriteOutcome, VfsError> {
            unimplemented!("the walk only lists and stats")
        }
        fn write_if_guarantee(&self) -> vfs_seam::WriteIfGuarantee {
            unimplemented!("the walk only lists and stats")
        }
    }

    #[test]
    fn inside_leaves_out_every_link_when_the_host_cannot_resolve_one() {
        let with = |symlinks| WalkOptions {
            symlinks,
            ..Default::default()
        };
        let root = Path::new(R);
        assert_eq!(walk(&Blind, root, &with(Symlinks::List)).unwrap().len(), 1);
        assert!(
            walk(&Blind, root, &with(Symlinks::Inside))
                .unwrap()
                .is_empty()
        );
    }
}
