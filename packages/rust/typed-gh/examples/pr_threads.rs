//! Prints a pull request's review threads:
//! `cargo run --example pr_threads -- <owner/name> <number>`.

use std::time::Duration;

use command_seam::{RunOptions, SpawnRunner};
use typed_gh::{Gh, GhError, RepoSlug};

fn main() -> Result<(), GhError> {
    let mut args = std::env::args().skip(1);
    let repo = args.next().and_then(|text| RepoSlug::parse(&text));
    let number = args.next().and_then(|text| text.parse::<u64>().ok());
    let (Some(repo), Some(number)) = (repo, number) else {
        eprintln!("usage: pr_threads <owner/name> <number>");
        std::process::exit(2);
    };

    let runner = SpawnRunner::new("gh");
    let gh = Gh::new(&runner)
        .with_repo(repo)
        .with_options(RunOptions::default().timeout(Duration::from_secs(60)));
    for thread in gh.pr_review_threads(number)? {
        let state = if thread.is_resolved {
            "resolved"
        } else {
            "open"
        };
        let path = thread.path.as_deref().unwrap_or("(no file)");
        println!("{state:>8}  {path}  {} comments", thread.comments.len());
    }
    Ok(())
}
