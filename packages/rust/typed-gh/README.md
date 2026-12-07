# typed-gh

Typed Rust calls over the GitHub CLI, `gh`.

A program that drives `gh` by hand builds argument lists, pages through
results, reads exit codes and stderr to say what went wrong, and parses JSON
that spells one bot three ways. This crate does that work once. It runs `gh`
through [`command-seam`](https://crates.io/crates/command-seam), so a test
fakes `gh` with no process and no network. It is the Rust twin of the
TypeScript package `@osdlc/typed-gh`.

`gh` holds the credentials. The crate reads no token.

## Install

```sh
cargo add typed-gh command-seam
```

The crate is imported as `typed_gh`. It needs a `gh` binary, signed in, at run
time.

## Quick start

```rust
use command_seam::CommandResult;
use command_seam::testing::{FakeRunner, key_of};
use typed_gh::{Gh, RepoSlug, Target, verbs};

fn main() -> Result<(), typed_gh::GhError> {
    let repo = RepoSlug::parse("acme/widgets").unwrap();

    // A fake gh. A real program passes `SpawnRunner::new("gh")`.
    let call = verbs::open_prs_for_branch(&Target::repo(repo.clone()), "topic", 5);
    let runner = FakeRunner::new().answer(
        &key_of(&call.command()),
        CommandResult::exited(0).stdout(
            r#"[{"number":7,"headRepository":{"name":"widgets"},
                 "headRepositoryOwner":{"login":"acme"}}]"#,
        ),
    );

    let gh = Gh::new(&runner).with_repo(repo.clone());
    let open = gh.open_prs_for_branch("topic", 5)?;
    assert!(open.iter().any(|pr| pr.head_is_in(&repo)));
    Ok(())
}
```

`examples/pr_threads.rs` prints a pull request's review threads:
`cargo run --example pr_threads -- <owner/name> <number>`.

## What it calls

| Method | Reads or writes |
| --- | --- |
| `pr_view` | A pull request, over GraphQL |
| `pr_check_rollup` | The head commit with its check runs and statuses, over GraphQL |
| `open_prs_for_branch` | The open pull requests with a head branch of a name |
| `pr_commits`, `pr_reviews`, `issue_comments` | Every page of a REST list |
| `pr_review_threads` | Every page of review threads, over GraphQL |
| `repo_view`, `repo_owner`, `current_login` | The repository, its owner, the account |
| `issue_comment_create`, `issue_comment_edit` | Conversation comments |
| `commit_status_create` | A commit status |
| `api`, `api_paginate`, `api_write`, `graphql`, `graphql_paginate`, `raw` | Any other call |

Each method is a function in `verbs` too, which returns the call as data: its
command line and the reading of its output.

## Pages, and older gh

Paged reads run `gh api --paginate` and not `--slurp`, which gh knows only from
2.48.0. Debian's and Ubuntu's gh packages are older. The crate reads what gh
prints instead, and `parse_json_pages` is there for a call you run yourself:

```rust
let pages = typed_gh::parse_json_pages(br#"[{"s":"]["}][{"s":"}{"}]"#).unwrap();
assert_eq!(pages.len(), 2);
```

Newer gh joins REST array pages into one array, so do not count the values.

The typed calls in the table are written for gh 2.4.0 and later. For that,
`pr_view` and `pr_check_rollup` run `gh api graphql` and not `gh pr view`,
whose `--json` has no `baseRefOid` before gh 2.63.0. As every `gh api` call,
they ask gh's default host: name another with `with_hostname` or `GH_HOST`.

When gh refuses a flag, command or `--json` field it does not have, as a call
you run through `raw` may, `GhError::is_too_old` is true and the message says
so.

## Behaviour to know

- A runner bound to a binary (`SpawnRunner::new("gh")`) is given the arguments
  alone. One bound to none is given the whole command line, `gh` first.
- `Gh::with_options` sets the directory, environment, timeout and process group
  of every call. `Gh::with_deadline` bounds many calls together.
- Every call sets `NO_COLOR=1` and `GH_PROMPT_DISABLED=1`, and removes
  `CLICOLOR_FORCE` and `GH_FORCE_TTY`.
- Without `with_repo`, gh uses the repository of the clone it runs in.
- An argument that cannot go to gh, such as a comment id that is not digits, is
  a `Refused` error, and gh is not started.
- A bot's login is bare in `Actor::login`; `Actor::rest_login` writes
  `name[bot]`. `None` for an author is an account that is gone.
- `GhError::kind` classifies a failure from the exit code and gh's English
  stderr. `GhError::http_status` is the status gh printed.
- `graphql` and `graphql_paginate` fail on any response with `errors`, and
  refuse a mutation or subscription.

## Compared with the TypeScript package

This crate covers part of `@osdlc/typed-gh`: the calls in the table above. It
has no total pull request model, partial GraphQL answers, labels, issues,
search, merges or reviews to write. Names follow the package in snake case.
These are its own:

- `pr_check_rollup`, `pr_commits`, `pr_reviews`, `issue_comments`,
  `issue_comment_create`, `commit_status_create`, `repo_owner` and
  `current_login`.
- `pr_view` reads a smaller model than the package, which runs `gh pr view`.
- `issue_comment_edit` returns the comment and sends its body on stdin.
- `GhFailureKind::Refused`, where the package throws `RangeError`, and
  `OutputIncomplete`.
- A failure is classified from stderr alone. The package also reads stdout.

## Platforms

Linux, macOS and Windows. Minimum supported Rust version: 1.89, the MSRV of the
workspace this crate is built in.

## Stability

The crate is on 0.x. A breaking change ships only in a new 0.x minor release,
with an entry in the [changelog](CHANGELOG.md). `command-seam` types are part
of the API, so a new `command-seam` minor is a breaking change here.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or
[MIT License](LICENSE-MIT), at your option.
