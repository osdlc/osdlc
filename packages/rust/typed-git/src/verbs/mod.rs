//! The verbs, one file per area. Each file holds the area's verb builders,
//! its public types, and an `impl Git` block with the area's client methods.
//!
//! Areas: `config` (config reads), `history` (diff, log and history),
//! `install` (where git is installed), `objects` (objects, trees and ref
//! plumbing), `refs` (refs and names), `remotes` (remotes and transport),
//! `repo` (where the repository is), `status` (status, the index, ignore and
//! attributes), `submodules`, `worktrees` (linked worktrees) and `write`
//! (commits, config writes, branches, merge, rebase and gc).
//!
//! # Adding a verb
//!
//! The TypeScript twin's `src/verbs.ts` holds every verb's argv, absence
//! codes and parser; port from there, with its doc comment, and keep the
//! behaviour exactly (argv, flags, absence codes, trimming, edge cases).
//!
//! 1. **Pick the area file** under `src/verbs/`, or start one: create
//!    `src/verbs/<area>.rs` and add `mod <area>;` below, in alphabetical
//!    order. If the area defines public types (options structs, records,
//!    enums), also add `pub use <area>::*;`: the glob re-export puts them at
//!    the crate root, so `lib.rs` does not change. An area with methods only
//!    has no `pub use` (the glob would be unused). Those are the only shared
//!    lines a new area touches. Name public types so they cannot clash with
//!    another area's, and keep helpers private to the file (not
//!    `pub(crate)`), so the glob exports nothing else.
//! 2. **Write the verb builder**, a private `fn` returning
//!    `Result<GitVerb<T>, GitFailure>` (or a plain `GitVerb<T>` when it
//!    takes no argument it must check):
//!    ```ignore
//!    fn merge_base(a: &str, b: &str) -> Result<GitVerb<Option<String>>, GitFailure> {
//!        Ok(GitVerb::new(
//!            [
//!                OsString::from("merge-base"),
//!                positional("merge_base", "a", a)?,
//!                positional("merge_base", "b", b)?,
//!            ],
//!            &[1], // exit 1: unrelated histories, an answer
//!            |r| Ok(trimmed_or_none(r)),
//!        ))
//!    }
//!    ```
//!    - `argv` is the verb's own arguments only. The client adds its
//!      `--git-dir`/`--work-tree` and `-c` settings in front.
//!    - `absent` lists the exit codes that are answers, as the twin's
//!      `absent` does; `&[]` for a mutation. The gate (`crate::verb::gate`)
//!      fails every other exit, and also a run that never exited or whose
//!      output was cut short, whatever `absent` says. Never re-check exit
//!      codes in the parse.
//!    - `parse` sees exit 0 or an `absent` code (use `answered(r)` to tell
//!      them apart) and returns the value, or `Err(Unreadable::output())`
//!      for output it cannot read, where the twin throws a `CommandFailed`.
//!      `Unreadable::saying(text)` gives the failure a message when git's
//!      stderr is empty. Shared readers are in `crate::verb`:
//!      `trimmed_or_none`, `path_or_none`, `native_path`, `trimmed_lines`,
//!      `split_lines`, `nul_fields` (a `-z` verb's fields) and `nothing` (a
//!      mutation's parse).
//!    - Guard every ref, remote, URL, path, pattern or key positional with
//!      `positional(method, param, value)?` (`config_key` for a config key),
//!      wherever the twin calls `positional`. A refusal is a
//!      `GitFailureKind::Refused` failure, before git runs. Pass paths after
//!      `--` instead, as the twin does.
//!    - `.env(name, value)` / `.env_remove(name)` set the child's
//!      environment over the client's (the twin's `env`: `LC_ALL=C` for a
//!      verb that reads git's messages). `.input(bytes)` writes stdin.
//!    - A verb that needs a git newer than `GIT_FLOOR` declares
//!      `.needs(GitFeature::X, fallback)`. Add the feature to the table in
//!      `src/features.rs` first (minimum release, the methods that use it,
//!      and a fallback description when an older form gives the same
//!      answer). `worktrees.rs` is the example.
//! 3. **Write the client method** in the area's `impl Git` block, with the
//!    twin's doc comment, an `# Errors` section, and the verb's name in
//!    snake_case:
//!    ```ignore
//!    impl Git {
//!        /// Merge base of two revs, or `None` when the histories are unrelated.
//!        ///
//!        /// # Errors
//!        /// A rev that does not resolve (exit 128), or a refused argument.
//!        pub fn merge_base(&self, a: &str, b: &str) -> Result<Option<String>, GitFailure> {
//!            self.exec(merge_base(a, b)?)
//!        }
//!    }
//!    ```
//!    - Required arguments are parameters. A single optional one is an
//!      `Option<_>` parameter (`branches(None)`, `config_get(key, None)`).
//!      Two or more are a `<Method>Options` struct with `Default` and
//!      builder methods, taken by reference.
//!    - Per-call concerns (timeout, environment, output cap) are never
//!      parameters: the caller uses `git.with_call(&CallOptions)`.
//!    - Return the twin's absence value as `Option`, `Vec` or `bool`, so
//!      `SoftResult::soft` works on it. Return paths as `PathBuf` through
//!      `native_path`/`path_or_none`.
//!    - A method made of other methods (`has_history`, `main_checkout`)
//!      calls them; it needs no verb.
//! 4. **Test it**: a `FakeRunner` unit test in the area file for the argv,
//!    the absence codes and each parse edge case, and a test on real git in
//!    `tests/` (use `typed_git::testing` fixtures). Port the twin's tests
//!    for the verb. Its conformance cases are written on the TypeScript side
//!    (`packages/conformance/typed-git/README.md`); `tests/conformance.rs`
//!    needs an arm in `dispatch` for each method they name.
//! 5. **Document it**: add the method to the README's verb table, with its
//!    git command and its absence.

mod config;
mod history;
mod install;
mod objects;
mod refs;
mod remotes;
mod repo;
mod status;
mod submodules;
mod worktrees;
mod write;

// Areas with public types; `refs` and `repo` add methods only.
pub use config::*;
pub use history::*;
pub use install::*;
pub use objects::*;
pub use remotes::*;
pub use status::*;
pub use submodules::*;
pub use worktrees::*;
pub use write::*;
