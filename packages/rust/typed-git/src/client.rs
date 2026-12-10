//! [`Git`]: the client, bound to one working directory and one runner, and
//! [`CallOptions`], what every call carries.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use command_seam::{
    CommandResult, CommandRunner, EnvMode, ProcessGroups, RunOptions, SpawnProblem, StopReason,
};

use crate::failure::GitFailure;
use crate::features::versioned_verb;
use crate::runner::AbsolutePathRunner;
use crate::verb::{GitVerb, gate, setting_key};
use crate::version::{GitVersion, PROBE_TIMEOUT, VersionCache, path_key, version_verb};

/// What a call carries besides the operation itself: environment changes,
/// `-c` settings, a timeout, an output cap, a process group, and stdin for
/// the `raw` methods.
///
/// A [`Git`] holds one as its defaults (set with its `with_*` methods), and
/// [`Git::with_call`] lays another over them for the calls made through the
/// client it returns. Over the defaults, a call's environment entries win
/// key by key, its `-c` settings come after the client's (git reads the last
/// one), and each limit it sets replaces the client's.
#[derive(Clone, Default)]
pub struct CallOptions {
    env: BTreeMap<OsString, Option<OsString>>,
    config: Vec<(OsString, OsString)>,
    timeout: Option<Duration>,
    max_output_bytes: Option<usize>,
    process_group: Option<ProcessGroups>,
    kill_grace: Option<Duration>,
    input: Option<Vec<u8>>,
}

// Values are left out: the environment can hold tokens.
impl fmt::Debug for CallOptions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CallOptions")
            .field("env", &self.env.keys().collect::<Vec<_>>())
            .field(
                "config",
                &self.config.iter().map(|(k, _)| k).collect::<Vec<_>>(),
            )
            .field("timeout", &self.timeout)
            .field("max_output_bytes", &self.max_output_bytes)
            .field("process_group", &self.process_group.is_some())
            .field("kill_grace", &self.kill_grace)
            .field("input", &self.input.as_ref().map(Vec::len))
            .finish()
    }
}

impl CallOptions {
    /// No changes: the parent's environment, no settings, no timeout, the
    /// runner's output cap.
    pub fn new() -> Self {
        Self::default()
    }

    /// Sets `name` to `value` in git's environment.
    #[must_use]
    pub fn env(mut self, name: impl Into<OsString>, value: impl Into<OsString>) -> Self {
        self.env.insert(name.into(), Some(value.into()));
        self
    }

    /// Removes `name` from the environment git inherits.
    #[must_use]
    pub fn env_remove(mut self, name: impl Into<OsString>) -> Self {
        self.env.insert(name.into(), None);
        self
    }

    /// Sets each `(name, value)` in git's environment, such as the map
    /// [`git_config_env`](crate::git_config_env) returns.
    #[must_use]
    pub fn envs<I, K, V>(mut self, vars: I) -> Self
    where
        I: IntoIterator<Item = (K, V)>,
        K: Into<OsString>,
        V: Into<OsString>,
    {
        for (name, value) in vars {
            self.env.insert(name.into(), Some(value.into()));
        }
        self
    }

    /// Passes `-c <key>=<value>` before the verb, on every git the call runs.
    /// A `-c` beats every config file and the environment's settings. A
    /// later setting of the same key wins.
    #[must_use]
    pub fn config(mut self, key: impl Into<OsString>, value: impl Into<OsString>) -> Self {
        self.config.push((key.into(), value.into()));
        self
    }

    /// Stops git after `timeout`; the call fails as `timeout`. There is no
    /// timeout unless one is set.
    #[must_use]
    pub fn timeout(mut self, timeout: Duration) -> Self {
        self.timeout = Some(timeout);
        self
    }

    /// Caps each of stdout and stderr at `max` bytes; past it git is stopped
    /// and the call fails as `output-cap`. Without it, command-seam's default
    /// (256 MiB) applies.
    #[must_use]
    pub fn max_output_bytes(mut self, max: usize) -> Self {
        self.max_output_bytes = Some(max);
        self
    }

    /// Runs git as the leader of its own process group, tracked in `groups`:
    /// a timeout or `groups.stop_all()` stops the whole group (on unix).
    #[must_use]
    pub fn process_group(mut self, groups: &ProcessGroups) -> Self {
        self.process_group = Some(groups.clone());
        self
    }

    /// With a process group: the time between SIGTERM and SIGKILL.
    #[must_use]
    pub fn kill_grace(mut self, grace: Duration) -> Self {
        self.kill_grace = Some(grace);
        self
    }

    /// Writes `input` to git's stdin, for [`Git::raw`] and
    /// [`Git::raw_checked`]. A verb writes its own stdin, or none, and
    /// ignores this.
    #[must_use]
    pub fn input(mut self, input: impl Into<Vec<u8>>) -> Self {
        self.input = Some(input.into());
        self
    }

    /// `call` laid over these options.
    fn over(&self, call: &CallOptions) -> CallOptions {
        let mut env = self.env.clone();
        env.extend(call.env.iter().map(|(k, v)| (k.clone(), v.clone())));
        CallOptions {
            env,
            config: self.config.iter().chain(&call.config).cloned().collect(),
            timeout: call.timeout.or(self.timeout),
            max_output_bytes: call.max_output_bytes.or(self.max_output_bytes),
            process_group: call
                .process_group
                .clone()
                .or_else(|| self.process_group.clone()),
            kill_grace: call.kill_grace.or(self.kill_grace),
            input: call.input.clone().or_else(|| self.input.clone()),
        }
    }
}

/// A typed git client bound to one working directory.
///
/// Every verb is a method: it runs one git command (or a few) through the
/// client's [`CommandRunner`], and returns the answer, a declared absence as
/// a value (`Ok(None)`, `Ok(vec![])`, `Ok(false)`), or a classified
/// [`GitFailure`]. See the crate docs for the contract.
///
/// The default runner is [`AbsolutePathRunner::git`]: `git` found on an
/// absolute `PATH` entry, so a `git` file in the checkout cannot run in its
/// place. A runner is given the arguments without the binary name.
///
/// A client is cheap to clone, and a clone shares the runner and its cached
/// git version. `with_*` methods set what every call carries;
/// [`with_call`](Self::with_call) and [`at`](Self::at) return a client for
/// some calls without changing this one.
#[derive(Clone)]
pub struct Git {
    cwd: PathBuf,
    runner: Arc<dyn CommandRunner>,
    versions: Arc<VersionCache>,
    pinned: Option<GitVersion>,
    git_dir: Option<PathBuf>,
    work_tree: Option<PathBuf>,
    call: CallOptions,
}

// The runner is left out; the options print without their values.
impl fmt::Debug for Git {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Git")
            .field("cwd", &self.cwd)
            .field("git_dir", &self.git_dir)
            .field("work_tree", &self.work_tree)
            .field("pinned", &self.pinned)
            .field("call", &self.call)
            .finish_non_exhaustive()
    }
}

impl Git {
    /// A client that runs git in `cwd`, with the default runner, the
    /// parent's environment, no `-c` settings and no timeout.
    pub fn new(cwd: impl Into<PathBuf>) -> Self {
        Self {
            cwd: cwd.into(),
            runner: Arc::new(AbsolutePathRunner::git()),
            versions: Arc::default(),
            pinned: None,
            git_dir: None,
            work_tree: None,
            call: CallOptions::default(),
        }
    }

    /// Runs git through `runner`: a fake in tests, a supervised or wrapped
    /// runner (such as [`WithoutRepositoryVars`](crate::WithoutRepositoryVars))
    /// elsewhere. The client gets a fresh version cache with it. A real
    /// runner you build yourself should find git on absolute `PATH` entries
    /// only, as [`AbsolutePathRunner`] does.
    #[must_use]
    pub fn with_runner(mut self, runner: Arc<dyn CommandRunner>) -> Self {
        self.runner = runner;
        self.versions = Arc::default();
        self
    }

    /// Binds the client to the repository at `git_dir`: every call passes
    /// `--git-dir=<git_dir>`. Use it for a bare store, or a checkout whose
    /// `.git` lives elsewhere.
    #[must_use]
    pub fn with_git_dir(mut self, git_dir: impl Into<PathBuf>) -> Self {
        self.git_dir = Some(git_dir.into());
        self
    }

    /// Binds the client to the work tree at `work_tree`: every call passes
    /// `--work-tree=<work_tree>`.
    #[must_use]
    pub fn with_work_tree(mut self, work_tree: impl Into<PathBuf>) -> Self {
        self.work_tree = Some(work_tree.into());
        self
    }

    /// Pins the git version: version-gated verbs use it and never run `git
    /// --version`, and [`version`](Self::version) returns it. Set it with a
    /// fake runner, so the fake answers only the verbs under test, or to test
    /// either side of a feature. Parse one with `"2.55.0".parse()`.
    #[must_use]
    pub fn with_git_version(mut self, version: GitVersion) -> Self {
        self.pinned = Some(version);
        self
    }

    /// Sets `name` to `value` in every call's environment.
    #[must_use]
    pub fn with_env(mut self, name: impl Into<OsString>, value: impl Into<OsString>) -> Self {
        self.call = self.call.env(name, value);
        self
    }

    /// Removes `name` from the environment every call inherits.
    #[must_use]
    pub fn with_env_removed(mut self, name: impl Into<OsString>) -> Self {
        self.call = self.call.env_remove(name);
        self
    }

    /// Sets each `(name, value)` in every call's environment.
    #[must_use]
    pub fn with_envs<I, K, V>(mut self, vars: I) -> Self
    where
        I: IntoIterator<Item = (K, V)>,
        K: Into<OsString>,
        V: Into<OsString>,
    {
        self.call = self.call.envs(vars);
        self
    }

    /// Passes `-c <key>=<value>` on every call, such as `color.ui=never` or
    /// `core.quotePath=false`.
    #[must_use]
    pub fn with_config(mut self, key: impl Into<OsString>, value: impl Into<OsString>) -> Self {
        self.call = self.call.config(key, value);
        self
    }

    /// Stops each call after `timeout`. No call has a timeout unless one is
    /// set.
    #[must_use]
    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.call = self.call.timeout(timeout);
        self
    }

    /// Caps each call's stdout and stderr at `max` bytes each.
    #[must_use]
    pub fn with_max_output_bytes(mut self, max: usize) -> Self {
        self.call = self.call.max_output_bytes(max);
        self
    }

    /// Runs each call in its own process group, tracked in `groups`.
    #[must_use]
    pub fn with_process_group(mut self, groups: &ProcessGroups) -> Self {
        self.call = self.call.process_group(groups);
        self
    }

    /// With a process group: the time between SIGTERM and SIGKILL.
    #[must_use]
    pub fn with_kill_grace(mut self, grace: Duration) -> Self {
        self.call = self.call.kill_grace(grace);
        self
    }

    /// This client with `call` laid over its defaults, for one call or a
    /// few: `git.with_call(&CallOptions::new().timeout(d)).top_level()`. The
    /// runner and its version cache are shared.
    #[must_use]
    pub fn with_call(&self, call: &CallOptions) -> Git {
        Git {
            call: self.call.over(call),
            ..self.clone()
        }
    }

    /// The same client in another directory, with the same runner,
    /// repository binding, defaults and pinned version.
    #[must_use]
    pub fn at(&self, cwd: impl Into<PathBuf>) -> Git {
        Git {
            cwd: cwd.into(),
            ..self.clone()
        }
    }

    /// The same client in another directory without the repository binding:
    /// no `with_git_dir` or `with_work_tree`, and every one of
    /// [`REPOSITORY_VARS`](crate::REPOSITORY_VARS) unset in its environment, so
    /// a `GIT_DIR` from `with_env` or the parent's environment does not pick
    /// the repository either. The runner, the rest of the environment, the
    /// defaults and the pinned version are kept. The composed helpers that
    /// act on another folder
    /// ([`worktree_is_healthy`](Self::worktree_is_healthy),
    /// [`clone_at_ref`](Self::clone_at_ref),
    /// [`cached_checkout`](Self::cached_checkout)) run through it, so a bound
    /// client does not act on its bound repository there.
    pub(crate) fn unbound_at(&self, cwd: impl Into<PathBuf>) -> Git {
        let mut git = Git {
            cwd: cwd.into(),
            git_dir: None,
            work_tree: None,
            ..self.clone()
        };
        git.call.env.extend(crate::env::unset_repository_vars());
        git
    }

    /// The directory git runs in.
    pub fn cwd(&self) -> &Path {
        &self.cwd
    }

    /// The output cap the client's defaults or a [`with_call`](Self::with_call)
    /// set, or `None` for the runner's own. A verb that sizes a cap to its
    /// answer (`cat_file_batch`) uses its own only where this is `None`.
    pub(crate) fn output_cap(&self) -> Option<usize> {
        self.call.max_output_bytes
    }

    // ── running ─────────────────────────────────────────────────────────────

    /// What every git argv starts with: the repository flags, then the `-c`
    /// settings (the client's, then the call's), in the twin's order. A
    /// setting whose key is not `<section>.<name>` is refused.
    fn prefix(&self) -> Result<Vec<OsString>, GitFailure> {
        let mut prefix = Vec::new();
        if let Some(dir) = &self.git_dir {
            let mut flag = OsString::from("--git-dir=");
            flag.push(dir);
            prefix.push(flag);
        }
        if let Some(tree) = &self.work_tree {
            let mut flag = OsString::from("--work-tree=");
            flag.push(tree);
            prefix.push(flag);
        }
        for (key, value) in &self.call.config {
            setting_key(key)?;
            let mut setting = key.clone();
            setting.push("=");
            setting.push(value);
            prefix.push(OsString::from("-c"));
            prefix.push(setting);
        }
        Ok(prefix)
    }

    /// `argv` after the client's prefix: what runs, and what a composed
    /// method's own refusal names, as the twin's `argv` does.
    pub(crate) fn full_argv(&self, argv: &[OsString]) -> Result<Vec<OsString>, GitFailure> {
        let mut full = self.prefix()?;
        full.extend_from_slice(argv);
        Ok(full)
    }

    /// The run options for a call: the client's cwd and limits, and its
    /// environment with `verb_env` over it.
    fn run_options(
        &self,
        verb_env: &[(OsString, Option<OsString>)],
        input: Option<Vec<u8>>,
    ) -> RunOptions {
        let mut env = self.call.env.clone();
        env.extend(verb_env.iter().cloned());
        RunOptions {
            cwd: Some(self.cwd.clone()),
            env: if env.is_empty() {
                EnvMode::Inherit
            } else {
                EnvMode::Extend(env)
            },
            input,
            timeout: self.call.timeout,
            max_output_bytes: self.call.max_output_bytes,
            process_group: self.call.process_group.clone(),
            kill_grace: self.call.kill_grace,
        }
    }

    /// Runs one verb and checks its result with [`gate`]. A verb that needs a
    /// git feature first gets the form this git can run, which may probe the
    /// version once.
    pub(crate) fn exec<T>(&self, verb: GitVerb<T>) -> Result<T, GitFailure> {
        let mut verb = verb;
        if verb.needs.is_some() {
            let have = match &self.pinned {
                Some(pinned) => pinned.clone(),
                None => self.probe(self.full_argv(&verb.argv)?)?,
            };
            verb = versioned_verb(verb, &have, &self.prefix()?)?;
        }
        let argv = self.full_argv(&verb.argv)?;
        let opts = self.run_options(&verb.env, verb.input.take());
        let result = self.runner.run(&argv, &opts);
        gate(verb, result, &argv, self.runner.binary())
    }

    /// The git version this runner runs for this client's `PATH`: cached, or
    /// probed now. A failure names `report`, the argv that asked.
    fn probe(&self, report: Vec<OsString>) -> Result<GitVersion, GitFailure> {
        let key = path_key(&self.call.env);
        if let Some(known) = self.versions.get(&key) {
            return Ok(known);
        }
        let verb = version_verb();
        let mut env = self.call.env.clone();
        env.extend(verb.env.iter().cloned());
        // The probe runs in the temp directory, which always exists: the
        // answer is cached per runner and PATH, so a caller's cwd must not
        // decide it, and a missing cwd must not fail it. The verb that asked
        // still runs in its own cwd.
        let opts = RunOptions {
            cwd: Some(std::env::temp_dir()),
            env: EnvMode::Extend(env),
            timeout: Some(
                self.call
                    .timeout
                    .map_or(PROBE_TIMEOUT, |t| t.min(PROBE_TIMEOUT)),
            ),
            ..RunOptions::default()
        };
        let result = self.runner.run(&verb.argv, &opts);
        let version = gate(verb, result, &report, self.runner.binary())?;
        self.versions.remember(key, version.clone());
        Ok(version)
    }

    /// The absolute path of the binary this client's runner runs, looked up
    /// on the client's effective `PATH` as [`AbsolutePathRunner`] looks it
    /// up; `None` when the runner names no binary or none is found.
    pub(crate) fn binary_path(&self) -> Option<PathBuf> {
        let binary = self.runner.binary()?;
        let path = crate::version::effective(&self.call.env, "PATH")
            .unwrap_or_else(|| crate::runner::DEFAULT_PATH.into());
        command_seam::which_absolute(binary, Some(&path))
    }

    /// The git this client's runner runs, from `git --version`: the pinned
    /// version when there is one, else probed on the first call (or the first
    /// version-gated verb) and cached for the runner and `PATH`, so a client
    /// that never asks never spawns it.
    ///
    /// # Errors
    /// The classified failure when git cannot run (`not-installed`), and an
    /// `exit` failure when the output is not a version line.
    pub fn version(&self) -> Result<GitVersion, GitFailure> {
        match &self.pinned {
            Some(pinned) => Ok(pinned.clone()),
            None => self.probe(vec![OsString::from("--version")]),
        }
    }

    // ── escape hatches ──────────────────────────────────────────────────────

    /// Runs any git argv, after the client's repository flags and `-c`
    /// settings, without checking how it ended: a failed run is a
    /// [`CommandResult`] you read. Use it for a git command that has no verb
    /// here. stdout is the bytes git wrote ([`CommandResult::stdout_lossy`]
    /// decodes it), so this is also the TypeScript twin's `rawBytes`.
    ///
    /// A `-c` setting whose key is not `<section>.<name>` runs nothing: the
    /// result is a run that never started ([`StopReason::Spawn`]), with the
    /// refusal as its error. The twin throws there; [`raw_checked`](Self::raw_checked)
    /// fails with a [`Refused`](crate::GitFailureKind::Refused) failure.
    pub fn raw<I, S>(&self, args: I) -> CommandResult
    where
        I: IntoIterator<Item = S>,
        S: Into<OsString>,
    {
        let argv: Vec<OsString> = args.into_iter().map(Into::into).collect();
        let full = match self.full_argv(&argv) {
            Ok(full) => full,
            Err(refused) => {
                return CommandResult::stopped(StopReason::Spawn(SpawnProblem::Other))
                    .stop_details(None, Some(refused.message().to_string()));
            }
        };
        let opts = self.run_options(&[], self.call.input.clone());
        self.runner.run(&full, &opts)
    }

    /// Runs any git argv as [`raw`](Self::raw) does, and fails as every verb
    /// does on a non-zero exit, a run that never exited, or output cut short
    /// at the output cap or a timeout.
    ///
    /// Several git commands write the reason for a failure to stdout, not
    /// stderr (a rejecting hook, `commit` on a clean tree, `apply --check`).
    /// Report [`GitFailure::detail`], which holds both streams.
    ///
    /// # Errors
    /// The classified [`GitFailure`].
    pub fn raw_checked<I, S>(&self, args: I) -> Result<CommandResult, GitFailure>
    where
        I: IntoIterator<Item = S>,
        S: Into<OsString>,
    {
        let mut verb = GitVerb::new(args, &[], |r: &CommandResult| Ok(r.clone()));
        verb.input = self.call.input.clone();
        self.exec(verb)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::features::GitFeature;
    use crate::{GitFailureKind, verb::trimmed_or_none};
    use command_seam::testing::{FakeCall, FakeRunner};
    use command_seam::{StopReason, args};
    use std::ffi::OsStr;

    fn fake(answers: &[(&str, CommandResult)]) -> Arc<FakeRunner> {
        let mut runner = FakeRunner::new();
        for (key, result) in answers {
            runner = runner.answer(key, result.clone());
        }
        Arc::new(runner)
    }

    fn client(runner: &Arc<FakeRunner>) -> Git {
        Git::new("/repo").with_runner(runner.clone())
    }

    fn keys(calls: &[FakeCall]) -> Vec<String> {
        calls
            .iter()
            .map(|c| command_seam::testing::key_of(&c.args))
            .collect()
    }

    fn gated() -> GitVerb<Option<String>> {
        GitVerb::new(["worktree", "list", "-z"], &[], |r| Ok(trimmed_or_none(r))).needs(
            GitFeature::WorktreeListZ,
            Some(GitVerb::new(["worktree", "list"], &[], |r| {
                Ok(trimmed_or_none(r))
            })),
        )
    }

    #[test]
    fn every_argv_carries_the_repository_and_config_prefix() {
        let runner = fake(&[(
            "--git-dir=/s.git --work-tree=/w -c color.ui=never -c core.quotePath=false status",
            CommandResult::exited(0),
        )]);
        let git = client(&runner)
            .with_config("color.ui", "never")
            .with_config("core.quotePath", "false")
            .with_git_dir("/s.git")
            .with_work_tree("/w");
        assert_eq!(git.raw(["status"]).exit_code(), Some(0));
        assert!(git.raw_checked(["status"]).is_ok());
    }

    #[test]
    fn call_options_lay_over_the_clients_defaults() {
        let runner = fake(&[("status", CommandResult::exited(0))]);
        let groups = ProcessGroups::new();
        let git = client(&runner)
            .with_env("A", "client")
            .with_env("B", "client")
            .with_env_removed("C")
            .with_timeout(Duration::from_secs(9))
            .with_max_output_bytes(10);
        let call = CallOptions::new()
            .env("B", "call")
            .timeout(Duration::from_secs(1))
            .process_group(&groups)
            .input("stdin");
        git.with_call(&call).raw(["status"]);
        git.raw(["status"]);
        let calls = runner.calls();
        let opts = &calls[0].opts;
        assert_eq!(opts.cwd.as_deref(), Some(Path::new("/repo")));
        let EnvMode::Extend(env) = &opts.env else {
            panic!("expected Extend")
        };
        assert_eq!(env[OsStr::new("A")], Some("client".into()));
        assert_eq!(env[OsStr::new("B")], Some("call".into()));
        assert_eq!(env[OsStr::new("C")], None);
        assert_eq!(opts.timeout, Some(Duration::from_secs(1)));
        assert_eq!(opts.max_output_bytes, Some(10));
        assert_eq!(opts.process_group.as_ref(), Some(&groups));
        assert_eq!(opts.input.as_deref(), Some(&b"stdin"[..]));
        // The client itself is unchanged.
        assert_eq!(calls[1].opts.timeout, Some(Duration::from_secs(9)));
        assert_eq!(calls[1].opts.input, None);
    }

    #[test]
    fn a_verbs_env_wins_over_the_client_and_the_call() {
        let runner = fake(&[(
            "--version",
            CommandResult::exited(0).stdout("git version 2.40.1\n"),
        )]);
        let git = client(&runner).with_env("LC_ALL", "fr_FR.UTF-8");
        git.version().unwrap();
        let EnvMode::Extend(env) = &runner.calls()[0].opts.env else {
            panic!("expected Extend")
        };
        assert_eq!(env[OsStr::new("LC_ALL")], Some("C".into()));
    }

    #[test]
    fn a_setting_key_that_is_not_section_dot_name_runs_nothing() {
        for key in ["nodot", "-a.b", "a.b=c", "a.b\nc", ".a", "a."] {
            let runner = fake(&[]);
            let git = client(&runner).with_config(key, "x");
            let err = git.raw_checked(["status"]).unwrap_err();
            assert_eq!(err.kind(), GitFailureKind::Refused, "{key:?}");
            let never = git.raw(["status"]);
            assert_eq!(never.exit_code(), None, "{key:?}");
            assert!(runner.calls().is_empty(), "{key:?}");
        }
    }

    #[test]
    fn raw_checked_fails_as_a_verb_does() {
        let runner = fake(&[(
            "status",
            CommandResult::exited(128).stderr("fatal: not a git repository\n"),
        )]);
        let git = client(&runner);
        assert_eq!(git.raw(["status"]).exit_code(), Some(128));
        let err = git.raw_checked(["status"]).unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::NotARepo);
        assert_eq!(
            err.to_string(),
            "git status: This is not a git repository. Run it inside a git repository, or create one with `git init`."
        );
    }

    #[test]
    fn the_version_is_probed_once_per_runner_and_shared_by_clones() {
        let runner = fake(&[
            (
                "--version",
                CommandResult::exited(0).stdout("git version 2.40.1\n"),
            ),
            ("worktree list -z", CommandResult::exited(0).stdout("new\n")),
        ]);
        let git = client(&runner);
        assert_eq!(git.exec(gated()).unwrap(), Some("new".into()));
        assert_eq!(git.at("/other").exec(gated()).unwrap(), Some("new".into()));
        assert_eq!(git.version().unwrap().text, "2.40.1");
        assert_eq!(
            keys(&runner.calls()),
            ["--version", "worktree list -z", "worktree list -z"]
        );
        // The probe runs in the temp directory under the C locale.
        let probe = &runner.calls()[0].opts;
        assert_eq!(probe.cwd.as_deref(), Some(std::env::temp_dir().as_path()));
        assert_eq!(probe.timeout, Some(PROBE_TIMEOUT));
        // A new runner probes afresh.
        let again = git.clone().with_runner(runner.clone());
        again.version().unwrap();
        assert_eq!(runner.calls().len(), 4);
    }

    #[test]
    fn an_older_git_runs_the_fallback_and_a_pin_never_probes() {
        let runner = fake(&[("worktree list", CommandResult::exited(0).stdout("old\n"))]);
        let git = client(&runner).with_git_version("2.35.0".parse().unwrap());
        assert_eq!(git.exec(gated()).unwrap(), Some("old".into()));
        assert_eq!(git.version().unwrap().text, "2.35.0");
        assert_eq!(keys(&runner.calls()), ["worktree list"]);
    }

    #[test]
    fn a_failed_probe_names_the_verb_that_asked_and_is_not_cached() {
        let runner = Arc::new(FakeRunner::from_fn(|a, _| {
            (a == args(["--version"])).then(|| {
                command_seam::testing::fake_never_exited(StopReason::Spawn(
                    command_seam::SpawnProblem::NotFound,
                ))
            })
        }));
        let git = client(&runner).with_git_dir("/s");
        let err = git.exec(gated()).unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::NotInstalled);
        assert_eq!(err.argv(), args(["--git-dir=/s", "worktree", "list", "-z"]));
        assert!(err.to_string().starts_with("git worktree: "));
        git.version().unwrap_err();
        assert_eq!(runner.calls().len(), 2);
    }

    #[test]
    fn output_that_is_no_version_is_an_exit_failure_saying_so() {
        let runner = fake(&[("--version", CommandResult::exited(0).stdout("hub 2\n"))]);
        let err = client(&runner).version().unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Exit);
        assert_eq!(
            err.message(),
            "git --version printed \"hub 2\", not a version"
        );
    }
}
