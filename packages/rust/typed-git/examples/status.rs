//! Prints the status of the repository at the given path, or the current
//! directory: `cargo run --example status -- <path>`.

use std::path::PathBuf;

use typed_git::{Git, StatusReportOptions};

fn main() -> Result<(), typed_git::GitFailure> {
    let repo = std::env::args_os()
        .nth(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    let git = Git::new(&repo);

    if git.top_level()?.is_none() {
        eprintln!("{} is not inside a git work tree", repo.display());
        std::process::exit(1);
    }

    let report = git.status_report(&StatusReportOptions::new())?;
    let branch = report.branch.as_deref().unwrap_or("(detached)");
    match (&report.upstream, report.ahead, report.behind) {
        (Some(upstream), Some(ahead), Some(behind)) => {
            println!("{branch} -> {upstream}: {ahead} ahead, {behind} behind");
        }
        _ => println!("{branch}: no upstream"),
    }
    for entry in &report.entries {
        let state = if entry.unmerged.is_some() {
            "conflicted"
        } else if entry.untracked {
            "untracked"
        } else if entry.ignored {
            "ignored"
        } else if entry.unstaged.is_some() {
            "modified"
        } else if entry.staged.is_some() {
            "staged"
        } else {
            "changed"
        };
        println!("{state:>10}  {}", entry.path);
    }
    if report.entries.is_empty() {
        println!("clean");
    }
    Ok(())
}
