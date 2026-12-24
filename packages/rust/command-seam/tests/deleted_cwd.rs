//! A lookup in a process whose current directory was deleted. Its own file, since
//! the current directory is the whole process's.
#![cfg(unix)]

use std::ffi::OsStr;
use std::path::Path;

use command_seam::{CommandRunner, RunOptions, SpawnRunner, args, which, which_absolute};

#[test]
fn a_deleted_current_directory_hides_only_what_needs_it() {
    let dir = tempfile::tempdir().unwrap();
    let gone = dir.path().join("gone");
    std::fs::create_dir(&gone).unwrap();
    std::env::set_current_dir(&gone).unwrap();
    std::fs::remove_dir(&gone).unwrap();
    assert!(std::env::current_dir().is_err());

    // A spawn still finds these, so the lookup does too.
    let run = SpawnRunner::new("sh").run(&args(["-c", "exit 0"]), &RunOptions::default());
    assert_eq!(run.exit_code(), Some(0));
    let path = Some(OsStr::new("/usr/bin:/bin"));
    let sh = which("sh", None, path).expect("sh on an absolute PATH entry");
    assert!(sh.is_absolute());
    assert_eq!(which(&sh, None, None), Some(sh.clone()));
    assert_eq!(which_absolute(&sh, None), Some(sh.clone()));
    assert_eq!(
        which("bin/sh", Some(Path::new("/")), None),
        Some("/bin/sh".into())
    );

    // These need the current directory.
    assert_eq!(which("./sh", None, None), None);
    assert_eq!(which("sh", None, Some(OsStr::new("."))), None);
    // An entry that does is passed over, and the next one is searched.
    assert_eq!(
        which("sh", None, Some(OsStr::new("bin:/usr/bin:/bin"))),
        Some(sh)
    );
}
