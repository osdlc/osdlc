//! `TMPDIR` as the process sees it. Only a child process can set it here,
//! because setting a variable of this process needs `unsafe`.
#![cfg(unix)]

use std::path::Path;
use std::process::Command;

use tiered_dirs::{BaseDirs, EnvVars, ResolveOptions, TieredDirs, env_vars, test_root};

const ENV: EnvVars = env_vars!("TIERED_DIRS_TEMP");

/// Set in the child: the temp directory it must resolve.
const WANT: &str = "TIERED_DIRS_WANT_TEMP";

/// Runs itself as a child for each `TMPDIR`. The child checks every place that
/// reads the temp directory.
#[test]
fn a_relative_tmpdir_is_ignored() {
    if let Ok(want) = std::env::var(WANT) {
        check(Path::new(&want));
        return;
    }
    for (tmpdir, want) in [("", "/tmp"), ("rel", "/tmp"), (".", "/tmp"), ("/t", "/t")] {
        let mut child = Command::new(std::env::current_exe().unwrap());
        child
            .args(["--exact", "a_relative_tmpdir_is_ignored"])
            // `test_root` needs one of these, and an outer run may set neither.
            .env("CARGO", "cargo")
            .env("TMPDIR", tmpdir)
            .env(WANT, want);
        for name in ENV
            .overrides()
            .chain([ENV.require_override, ENV.convention])
        {
            child.env_remove(name);
        }
        let out = child.output().unwrap();
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(
            out.status.success() && stdout.contains("1 passed"),
            "TMPDIR={tmpdir:?}: {stdout}{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }
}

fn check(want: &Path) {
    let xdg = BaseDirs::xdg("/h", |_| None);
    assert_eq!(xdg.scratch(), want);

    let root = test_root().expect("the parent runs this as a cargo test binary");
    assert_eq!(root.parent(), Some(want));
    let dirs = TieredDirs::from_env("com.example", &ENV, ResolveOptions::new()).unwrap();
    assert_eq!(dirs.scratch().path(), root.join("scratch"));

    // The OS defaults need a home; a machine without one has none to check.
    if let Ok(base) = BaseDirs::from_env_with(&ENV, ResolveOptions::new(), |_| None) {
        assert_eq!(base.scratch(), want);
    }
}
