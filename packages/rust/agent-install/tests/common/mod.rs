//! A fake for every program an install starts, built on command-seam's
//! `FakeRunner`. It records each call and acts like the real program where the
//! next step depends on it: curl writes the file it was asked for, tar unpacks
//! a `cursor-agent`, and the installed CLI answers `--version`.

use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use command_seam::testing::FakeRunner;
use command_seam::{CommandResult, CommandRunner};

/// One program call the fake saw.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Call {
    pub binary: String,
    pub argv: Vec<String>,
    pub cwd: Option<PathBuf>,
}

/// What the fake does differently from a clean run.
#[derive(Debug, Clone, Default)]
pub struct Fake {
    /// What curl writes. Default: `tarball`.
    pub download: Option<String>,
    /// A binary that exits 1 with this stderr.
    pub failing: Option<(String, String)>,
    calls: Arc<Mutex<Vec<Call>>>,
}

impl Fake {
    /// A fake whose curl writes `text`.
    #[allow(
        dead_code,
        reason = "tests/cli.rs, which also includes this module, has no use for it"
    )]
    pub fn downloading(text: &str) -> Self {
        Self {
            download: Some(text.to_owned()),
            ..Self::default()
        }
    }

    /// A fake where `binary` exits 1 with `stderr`.
    pub fn failing(binary: impl Into<String>, stderr: &str) -> Self {
        Self {
            failing: Some((binary.into(), stderr.to_owned())),
            ..Self::default()
        }
    }

    /// The calls made so far, oldest first.
    pub fn calls(&self) -> Vec<Call> {
        self.calls.lock().unwrap().clone()
    }

    /// The runner factory a `RunOptions` or `CliOptions` takes.
    pub fn factory(&self) -> impl Fn(&str) -> Box<dyn CommandRunner> + use<> {
        let fake = self.clone();
        move |binary: &str| -> Box<dyn CommandRunner> {
            let fake = fake.clone();
            let binary = binary.to_owned();
            Box::new(FakeRunner::from_fn(move |args, opts| {
                Some(fake.answer(&binary, args, opts.cwd.clone()))
            }))
        }
    }

    fn answer(&self, binary: &str, args: &[OsString], cwd: Option<PathBuf>) -> CommandResult {
        let argv: Vec<String> = args
            .iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        self.calls.lock().unwrap().push(Call {
            binary: binary.to_owned(),
            argv: argv.clone(),
            cwd,
        });
        let after = |flag: &str| {
            let at = argv.iter().position(|a| a == flag).expect(flag);
            PathBuf::from(&argv[at + 1])
        };
        if let Some((failing, stderr)) = &self.failing
            && failing == binary
        {
            return CommandResult::exited(1).stderr(stderr.as_str());
        }
        match binary {
            "curl" => {
                let text = self.download.as_deref().unwrap_or("tarball");
                fs::write(after("-o"), text).unwrap();
                CommandResult::exited(0)
            }
            "tar" => {
                let dest = after("-C");
                fs::create_dir_all(&dest).unwrap();
                fs::write(Path::new(&dest).join("cursor-agent"), "#!/bin/sh\n").unwrap();
                CommandResult::exited(0)
            }
            _ if argv.first().map(String::as_str) == Some("--version") => {
                CommandResult::exited(0).stdout(format!("{binary} 1.2.3\n"))
            }
            _ => CommandResult::exited(0).stdout("installed\n"),
        }
    }
}
