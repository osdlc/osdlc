//! `Context::from_process` in a real process whose environment holds a
//! variable that is not UTF-8, and a child given that environment.
#![cfg(unix)]

use std::ffi::OsStr;
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::process::Command;

use cli_tool::{CapturedIo, Context};

const NAME: &str = "CLI_TOOL_TEST_NOT_UTF8";
const VALUE: &[u8] = b"caf\xe9";
/// What the child prints once every check of its own has passed.
const CHECKED: &str = "child checked";

/// The child program of the test below.
#[test]
#[ignore = "the child program of the other test here; does nothing when run by hand"]
fn child() {
    if std::env::var_os(NAME).is_none() {
        return;
    }
    let mut c = CapturedIo::default();
    let ctx = Context::from_process(&mut c.out, &mut c.err);
    assert_eq!(ctx.env(NAME), None);
    assert!(!ctx.vars().contains_key(NAME));
    assert_eq!(ctx.env_os(NAME), Some(OsStr::from_bytes(VALUE)));
    assert_eq!(ctx.vars_os().count(), std::env::vars_os().count());

    let script = format!("printf %s \"${NAME}\"");
    let out = Command::new("/bin/sh")
        .args(["-c", &script])
        .env_clear()
        .envs(ctx.vars_os())
        .output()
        .unwrap();
    assert_eq!(out.stdout, VALUE);
    println!("{CHECKED}");
}

#[test]
fn a_real_variable_that_is_not_utf8_reaches_a_child() {
    let run = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "child", "--ignored", "--show-output"])
        .env(NAME, std::ffi::OsString::from_vec(VALUE.to_vec()))
        .output()
        .unwrap();
    let out = String::from_utf8_lossy(&run.stdout);
    assert!(run.status.success(), "{out}");
    assert!(out.contains(CHECKED), "{out}");
}
