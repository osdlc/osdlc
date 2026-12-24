//! Planning an install: from the options to the list of steps that will run.
//! Nothing here touches the disk or the network, so a plan can be shown
//! (`--dry-run`) or checked in a test before anything happens. Only the
//! defaults (home folder, `RUNNER_TEMP`, temp folder, this machine's platform)
//! and a relative home or work folder read the process, and only the name of
//! the default work folder is random.

use std::collections::hash_map::RandomState;
use std::hash::BuildHasher;
use std::path::{Path, PathBuf};

use command_seam::shell_join;
use serde::{Deserialize, Serialize};

use crate::error::{Error, ErrorKind, Result};
use crate::harnesses::{HARNESSES, Harness, InstallArch, InstallPlatform, cursor_checksum};

/// What to install and where. Only `harness` is required; every other field
/// defaults to this machine's value when `None`.
///
/// ```
/// use agent_install::InstallOptions;
///
/// let options = InstallOptions::new("codex").version("0.150.0").home("/h");
/// assert_eq!(options.version.as_deref(), Some("0.150.0"));
/// ```
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InstallOptions {
    /// The CLI to install: `claude`, `codex` or `cursor`. Anything else is
    /// refused with [`ErrorKind::Usage`].
    pub harness: String,
    /// The version to install. Default: [`Harness::default_version`]. Carriage
    /// returns are dropped and surrounding white space trimmed; blank means
    /// unset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// SHA-256 of the cursor tarball, 64 lowercase hex characters. Needed for a
    /// cursor build with no built-in checksum. Refused for claude and codex:
    /// this crate checks no download of theirs. Cleaned as `version` is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    /// The home folder the CLI goes under, in `.local/`. A relative path starts
    /// at the current folder; an empty one is refused. claude's installer gets
    /// it as `HOME`. Default: the user's home.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub home: Option<PathBuf>,
    /// A scratch folder for downloads, one that only you can write to, since
    /// what is downloaded there is run. A relative path starts at the current
    /// folder; an empty one is refused. Default: `agent-install` in
    /// `$RUNNER_TEMP` on a GitHub Actions runner, else a new folder in the
    /// system temp folder, open to this user only and deleted when the install
    /// succeeds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub work_dir: Option<PathBuf>,
    /// The operating system to plan for, as Node's `process.platform` names it
    /// (`linux`, `darwin`, `win32`, ...). Default: this one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
    /// The CPU architecture to plan for, as Node's `process.arch` or `uname -m`
    /// names it. Default: this one. Only cursor's plan depends on it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arch: Option<String>,
}

impl InstallOptions {
    /// Options that install `harness` with every default.
    pub fn new(harness: impl Into<String>) -> Self {
        Self {
            harness: harness.into(),
            ..Self::default()
        }
    }

    /// These options with `version`.
    #[must_use]
    pub fn version(mut self, version: impl Into<String>) -> Self {
        self.version = Some(version.into());
        self
    }

    /// These options with the cursor tarball's `sha256`.
    #[must_use]
    pub fn sha256(mut self, sha256: impl Into<String>) -> Self {
        self.sha256 = Some(sha256.into());
        self
    }

    /// These options with `home` as the home folder.
    #[must_use]
    pub fn home(mut self, home: impl Into<PathBuf>) -> Self {
        self.home = Some(home.into());
        self
    }

    /// These options with `work_dir` as the scratch folder.
    #[must_use]
    pub fn work_dir(mut self, work_dir: impl Into<PathBuf>) -> Self {
        self.work_dir = Some(work_dir.into());
        self
    }

    /// These options planning for `platform`.
    #[must_use]
    pub fn platform(mut self, platform: impl Into<String>) -> Self {
        self.platform = Some(platform.into());
        self
    }

    /// These options planning for `arch`.
    #[must_use]
    pub fn arch(mut self, arch: impl Into<String>) -> Self {
        self.arch = Some(arch.into());
        self
    }
}

/// One thing an install does, in order. As JSON, `{ "kind": "<kebab-case>", ... }`,
/// as the TypeScript package writes it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub enum InstallStep {
    /// Create a folder and its parents.
    Mkdir {
        /// The folder.
        path: PathBuf,
        /// Create this one folder, so that only this user can open it, and
        /// fail if anything is there already.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        private: bool,
    },
    /// Delete a file or folder, if it is there.
    Remove {
        /// The file or folder.
        path: PathBuf,
    },
    /// Fetch an HTTPS URL to a file, with curl.
    Download {
        /// The URL.
        url: String,
        /// The file it is written to.
        to: PathBuf,
    },
    /// Fail unless the file's SHA-256 is this one.
    VerifySha256 {
        /// The file to hash.
        file: PathBuf,
        /// The SHA-256 it must have, lowercase hex.
        sha256: String,
    },
    /// Run a program and fail unless it exits 0.
    Run {
        /// The program, looked up on `PATH`.
        command: String,
        /// Its arguments.
        args: Vec<String>,
    },
    /// Point a symbolic link at a target, replacing a file or link that is
    /// there, but not a folder.
    Symlink {
        /// What the link points at.
        target: PathBuf,
        /// The link.
        path: PathBuf,
    },
    /// Run the installed CLI with `--version`, and fail unless it exits 0.
    Check {
        /// The installed CLI.
        cli: PathBuf,
    },
}

/// A planned install: what it installs, where the CLI lands, and the steps
/// that get it there.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InstallPlan {
    /// The harness being installed.
    pub harness: Harness,
    /// The version being installed, the default filled in.
    pub version: String,
    /// The folder the CLI's binary is linked into: `<home>/.local/bin`.
    pub bin_dir: PathBuf,
    /// The installed CLI's absolute path.
    pub cli_path: PathBuf,
    /// The scratch folder downloads go to, and the folder programs run in.
    pub work_dir: PathBuf,
    /// The steps, in the order they run.
    pub steps: Vec<InstallStep>,
}

/// The arguments curl gets for every download: HTTPS only, TLS 1.2 or later,
/// three retries.
const CURL_ARGS: [&str; 6] = ["-fsSL", "--proto", "=https", "--tlsv1.2", "--retry", "3"];

/// Work out the steps that install a harness, and check the options.
///
/// # Errors
///
/// [`ErrorKind::Usage`] for options that cannot work (an unknown harness, a
/// malformed version or checksum, a checksum for claude or codex, a home or
/// work folder that is an empty path or not UTF-8), [`ErrorKind::Unsupported`]
/// for a platform the harness does not run on or a home folder that cannot be
/// found, [`ErrorKind::NoChecksum`] for a cursor build with no checksum to
/// check it against, and [`ErrorKind::Io`] for a relative home or work folder
/// when the current folder cannot be read.
///
/// ```
/// use agent_install::{InstallOptions, InstallStep, plan_install};
///
/// let options = InstallOptions::new("codex").home("/h").work_dir("/w").platform("linux");
/// let plan = plan_install(&options).unwrap();
/// assert_eq!(plan.cli_path, std::path::Path::new("/h/.local/bin/codex"));
/// assert!(matches!(plan.steps.last(), Some(InstallStep::Check { .. })));
/// ```
pub fn plan_install(options: &InstallOptions) -> Result<InstallPlan> {
    plan_with(options, std::env::var("RUNNER_TEMP").ok().as_deref())
}

/// [`plan_install`], with `RUNNER_TEMP` passed in, so the command can take it
/// from its context.
pub(crate) fn plan_with(
    options: &InstallOptions,
    runner_temp: Option<&str>,
) -> Result<InstallPlan> {
    let Some(harness) = Harness::from_name(&options.harness) else {
        let names: Vec<&str> = HARNESSES.iter().map(|h| h.as_str()).collect();
        return Err(Error::new(
            ErrorKind::Usage,
            format!(
                "harness must be one of {}, not '{}'",
                names.join(", "),
                options.harness
            ),
        ));
    };
    let version =
        clean(options.version.as_deref()).unwrap_or_else(|| harness.default_version().to_owned());
    if !harness.accepts_version(&version) {
        return Err(Error::new(
            ErrorKind::Usage,
            format!(
                "invalid {harness} version '{version}' (must match {})",
                harness.version_pattern()
            ),
        ));
    }
    let sha256 = clean(options.sha256.as_deref());
    if let Some(sha) = &sha256 {
        if !is_sha256(sha) {
            return Err(Error::new(
                ErrorKind::Usage,
                "sha256 must be 64 lowercase hex characters",
            ));
        }
        if harness != Harness::Cursor {
            return Err(Error::new(
                ErrorKind::Usage,
                format!("sha256 checks the cursor tarball; {harness} has no download to check"),
            ));
        }
    }

    let platform_name = options.platform.clone().unwrap_or_else(this_platform);
    let arch_name = options.arch.clone().unwrap_or_else(this_arch);
    let arch = InstallArch::from_name(&arch_name);
    let Some(platform) = InstallPlatform::from_name(&platform_name) else {
        return Err(Error::new(
            ErrorKind::Unsupported,
            format!(
                "agent-install runs on Linux and macOS, not {platform_name}; install {harness} by its own instructions"
            ),
        ));
    };

    let home = match &options.home {
        Some(home) => home.clone(),
        // An empty `HOME` names no folder; newer Rust releases read the user's record then.
        None => std::env::home_dir()
            .filter(|home| !home.as_os_str().is_empty())
            .ok_or_else(|| {
                Error::new(
                    ErrorKind::Unsupported,
                    "cannot find the home folder; pass home",
                )
            })?,
    };
    // Programs run in the work folder and this process does not, so a relative path would name
    // two folders.
    let home = absolute("home", home)?;
    let given = options
        .work_dir
        .clone()
        .or_else(|| runner_work_dir(runner_temp));
    // The system temp folder can be shared with other users, so the default there is a new
    // folder for this install alone.
    let temporary = given.is_none();
    let work = absolute("work folder", given.unwrap_or_else(new_temp_dir))?;
    utf8("home", &home)?;
    utf8("work folder", &work)?;

    let local = home.join(".local");
    let bin_dir = local.join("bin");
    let mut steps = vec![mkdir(&bin_dir)];
    if temporary {
        if let Some(temp) = work.parent() {
            steps.push(mkdir(temp));
        }
        steps.push(InstallStep::Mkdir {
            path: work.clone(),
            private: true,
        });
    } else {
        steps.push(mkdir(&work));
    }
    let cli_path = match harness {
        Harness::Claude => {
            // The official installer takes the version as its argument and installs to
            // $HOME/.local/bin.
            let script = work.join("claude-install.sh");
            steps.push(InstallStep::Download {
                url: "https://claude.ai/install.sh".to_owned(),
                to: script.clone(),
            });
            steps.push(InstallStep::Run {
                command: "env".to_owned(),
                args: vec![
                    format!("HOME={}", text(local.parent().unwrap_or(&home))),
                    "bash".to_owned(),
                    text(&script),
                    version.clone(),
                ],
            });
            bin_dir.join("claude")
        }
        Harness::Codex => {
            // npm pins the version; --prefix puts the binary in the same bin folder.
            steps.push(InstallStep::Run {
                command: "npm".to_owned(),
                args: vec![
                    "install".to_owned(),
                    "--global".to_owned(),
                    "--prefix".to_owned(),
                    text(&local),
                    format!("@openai/codex@{version}"),
                ],
            });
            bin_dir.join("codex")
        }
        Harness::Cursor => {
            // cursor.com/install hard-codes the current build and takes no version, so this
            // fetches the build's tarball from the URL that script uses and links it the way
            // that script does.
            let Some(arch) = arch else {
                return Err(Error::new(
                    ErrorKind::Unsupported,
                    format!("cursor is not available on {arch_name}"),
                ));
            };
            let url = format!(
                "https://downloads.cursor.com/lab/{version}/{platform}/{arch}/agent-cli-package.tar.gz"
            );
            let Some(want) = sha256
                .clone()
                .or_else(|| cursor_checksum(&version, platform, arch).map(str::to_owned))
            else {
                return Err(Error::new(
                    ErrorKind::NoChecksum,
                    format!(
                        "cursor {version} has no built-in checksum for {platform}-{arch}; download {url} yourself, run sha256sum on it, and pass the result as sha256"
                    ),
                ));
            };
            let tarball = work.join("cursor-agent.tar.gz");
            let dest = local
                .join("share")
                .join("cursor-agent")
                .join("versions")
                .join(&version);
            let binary = dest.join("cursor-agent");
            steps.extend([
                InstallStep::Download {
                    url,
                    to: tarball.clone(),
                },
                InstallStep::VerifySha256 {
                    file: tarball.clone(),
                    sha256: want,
                },
                InstallStep::Remove { path: dest.clone() },
                mkdir(&dest),
                InstallStep::Run {
                    command: "tar".to_owned(),
                    args: vec![
                        "--strip-components=1".to_owned(),
                        "-xzf".to_owned(),
                        text(&tarball),
                        "-C".to_owned(),
                        text(&dest),
                    ],
                },
                InstallStep::Symlink {
                    target: binary.clone(),
                    path: bin_dir.join("agent"),
                },
                InstallStep::Symlink {
                    target: binary,
                    path: bin_dir.join("cursor-agent"),
                },
            ]);
            bin_dir.join("agent")
        }
    };
    steps.push(InstallStep::Check {
        cli: cli_path.clone(),
    });
    if temporary {
        steps.push(InstallStep::Remove { path: work.clone() });
    }
    Ok(InstallPlan {
        harness,
        version,
        bin_dir,
        cli_path,
        work_dir: work,
        steps,
    })
}

/// One step as a shell-like line, starting `+ `, the way `--dry-run` prints
/// it. Each word is quoted for a POSIX shell where it needs it.
///
/// ```
/// use agent_install::{InstallStep, describe_step};
///
/// let step = InstallStep::Mkdir { path: "/a b".into(), private: false };
/// assert_eq!(describe_step(&step), "+ mkdir -p '/a b'");
/// ```
pub fn describe_step(step: &InstallStep) -> String {
    let words: Vec<String> = match step {
        InstallStep::Mkdir {
            path,
            private: false,
        } => vec!["mkdir".into(), "-p".into(), text(path)],
        InstallStep::Mkdir {
            path,
            private: true,
        } => vec!["mkdir".into(), "-m".into(), "700".into(), text(path)],
        InstallStep::Remove { path } => vec!["rm".into(), "-rf".into(), text(path)],
        InstallStep::Download { url, to } => std::iter::once("curl".to_owned())
            .chain(curl_args(url, to))
            .collect(),
        InstallStep::VerifySha256 { file, sha256 } => {
            return format!(
                "+ check sha256 of {} is {sha256}",
                shell_join(&[text(file)])
            );
        }
        InstallStep::Run { command, args } => std::iter::once(command.clone())
            .chain(args.iter().cloned())
            .collect(),
        InstallStep::Symlink { target, path } => {
            vec!["ln".into(), "-sf".into(), text(target), text(path)]
        }
        InstallStep::Check { cli } => vec![text(cli), "--version".into()],
    };
    format!("+ {}", shell_join(&words))
}

/// curl's arguments for one download.
pub(crate) fn curl_args(url: &str, to: &Path) -> Vec<String> {
    CURL_ARGS
        .iter()
        .map(|a| (*a).to_owned())
        .chain([url.to_owned(), "-o".to_owned(), text(to)])
        .collect()
}

fn mkdir(path: &Path) -> InstallStep {
    InstallStep::Mkdir {
        path: path.to_owned(),
        private: false,
    }
}

/// The scratch folder on a GitHub Actions runner: `agent-install` in
/// `runner_temp`, when it is set and not empty.
fn runner_work_dir(runner_temp: Option<&str>) -> Option<PathBuf> {
    runner_temp
        .filter(|dir| !dir.is_empty())
        .map(|dir| Path::new(dir).join("agent-install"))
}

/// A folder in the system temp folder with a name of its own. The name only
/// has to be new: the step that makes the folder fails if it is there.
fn new_temp_dir() -> PathBuf {
    let id = RandomState::new().hash_one(std::process::id());
    temp_dir().join(format!("agent-install-{id:016x}"))
}

/// The system temp folder, `/tmp` when `TMPDIR` is empty, as in Node;
/// `std::env::temp_dir` returns the empty path then.
fn temp_dir() -> PathBuf {
    let temp = std::env::temp_dir();
    if temp.as_os_str().is_empty() {
        PathBuf::from("/tmp")
    } else {
        temp
    }
}

/// `path`, from the current folder when it is relative. A path with a root is
/// kept as it is written.
fn absolute(what: &str, path: PathBuf) -> Result<PathBuf> {
    if path.as_os_str().is_empty() {
        return Err(Error::new(
            ErrorKind::Usage,
            format!("the {what} is an empty path"),
        ));
    }
    if path.has_root() {
        return Ok(path);
    }
    std::path::absolute(&path)
        .map_err(|e| Error::io(format!("cannot find the {what} {}", path.display()), e))
}

/// A path as text. Plans hold UTF-8 paths only ([`plan_install`] refuses
/// others), so nothing is lost for one.
pub(crate) fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn utf8(what: &str, path: &Path) -> Result<()> {
    match path.to_str() {
        Some(_) => Ok(()),
        None => Err(Error::new(
            ErrorKind::Usage,
            format!("the {what} is not valid UTF-8: {}", path.display()),
        )),
    }
}

/// Inputs from Windows-edited workflows can carry carriage returns; an empty
/// value means unset.
fn clean(value: Option<&str>) -> Option<String> {
    let value = value?.replace('\r', "");
    let trimmed = js_trim(&value);
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

/// Trims what JavaScript's `String.prototype.trim` trims, so a value cleans to
/// the same string in both implementations: Rust's `trim` also takes U+0085
/// and leaves U+FEFF, which JavaScript does the other way round.
pub(crate) fn js_trim(value: &str) -> &str {
    value.trim_matches(is_js_space)
}

fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\u{9}'..='\u{d}'
            | ' '
            | '\u{a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

fn is_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// This machine's operating system, as Node's `process.platform` names it.
pub(crate) fn this_platform() -> String {
    match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    }
    .to_owned()
}

/// This machine's CPU architecture, as Node's `process.arch` names it.
pub(crate) fn this_arch() -> String {
    match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        "x86" => "ia32",
        "powerpc64" => "ppc64",
        "loongarch64" => "loong64",
        other => other,
    }
    .to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn js_trim_takes_what_javascript_takes() {
        assert_eq!(js_trim("\u{feff} a \u{3000}"), "a");
        assert_eq!(js_trim("\u{85}a"), "\u{85}a");
        assert_eq!(js_trim("\u{200b}a"), "\u{200b}a");
    }

    #[test]
    fn clean_drops_carriage_returns_and_blanks() {
        assert_eq!(clean(Some("0.1\r.0\r")).as_deref(), Some("0.1.0"));
        assert_eq!(clean(Some(" \r ")), None);
        assert_eq!(clean(None), None);
    }

    #[test]
    fn the_work_folder_is_the_runners_or_a_new_private_one() {
        let options = InstallOptions::new("codex").home("/h").platform("linux");
        let plan = |runner_temp| plan_with(&options, runner_temp).unwrap();

        let on_runner = plan(Some("/r"));
        assert_eq!(on_runner.work_dir, Path::new("/r").join("agent-install"));
        assert!(on_runner.steps.contains(&mkdir(&on_runner.work_dir)));

        for runner_temp in [None, Some("")] {
            let own = plan(runner_temp);
            assert_eq!(own.work_dir.parent(), Some(std::env::temp_dir().as_path()));
            assert_ne!(own.work_dir, plan(runner_temp).work_dir);
            assert!(own.steps.contains(&InstallStep::Mkdir {
                path: own.work_dir.clone(),
                private: true,
            }));
            assert_eq!(
                own.steps.last(),
                Some(&InstallStep::Remove {
                    path: own.work_dir.clone()
                })
            );
        }
    }

    #[test]
    fn a_relative_folder_starts_at_the_current_one() {
        let here = std::env::current_dir().unwrap();
        let options = InstallOptions::new("codex").home("h").platform("linux");
        let plan = plan_with(&options, Some("r")).unwrap();
        assert_eq!(plan.bin_dir, here.join("h").join(".local").join("bin"));
        assert_eq!(plan.work_dir, here.join("r").join("agent-install"));

        let plan = plan_install(&options.work_dir("w")).unwrap();
        assert_eq!(plan.work_dir, here.join("w"));
    }

    #[test]
    fn this_machine_names_itself_as_node_does() {
        assert_ne!(this_platform(), "macos");
        assert_ne!(this_arch(), "x86_64");
    }
}
