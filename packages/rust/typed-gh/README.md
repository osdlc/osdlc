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
time: gh 2.4.0 or later. Every call is tested with gh 2.4.0 through 2.106.1
(see [Which gh releases](#which-gh-releases)).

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
        &key_of(&call.command()?),
        CommandResult::exited(0).stdout(
            r#"[{"number":7,"headRepository":{"name":"widgets"},
                 "headRepositoryOwner":{"login":"acme"}}]"#,
        ),
    );

    let gh = Gh::new(&runner).with_repo(repo.clone());
    let open = gh.open_prs_for_branch("topic", 5)?;
    assert!(open.items.iter().any(|pr| pr.head_is_in(&repo)));
    Ok(())
}
```

`examples/pr_threads.rs` prints a pull request's review threads:
`cargo run --example pr_threads -- <owner/name> <number>`.

## What it calls

| Method | Reads or writes |
| --- | --- |
| `pr_view`, `pr_view_with` | A pull request, over GraphQL; `pr_view_with` reads its merge state too |
| `pr_check_rollup` | The head commit with its check runs and statuses, over GraphQL |
| `open_prs_for_branch` | The open pull requests with a head branch of a name, up to a limit; says when there are more |
| `pr_reviews`, `issue_comments` | Every page of a REST list, 100 rows a page |
| `pr_commits` | The commits, of which GitHub lists the first 250; says when that many came |
| `pr_review_threads` | Every review thread, over GraphQL, each with up to 100 comments; says when there are more |
| `repo_view`, `repo_owner`, `current_login` | The repository, its owner, the account |
| `issue_comment_create`, `issue_comment_edit` | Conversation comments |
| `commit_status_create` | A commit status |
| `api`, `api_paginate`, `api_write`, `graphql`, `graphql_paginate`, `raw` | Any other call |

Each method is a function in `verbs` too, which returns the call as data: its
command line and the reading of its output.

## Merge state

`pr_view` leaves `mergeable`, `merge_state_status`, `review_decision`,
`merged_at` and `closed_at` at `None`. Name the ones you want in `pr_view_with`, and they come
in the same one GraphQL query, as GitHub's own words:

```rust
use command_seam::CommandResult;
use command_seam::testing::FakeRunner;
use typed_gh::{Gh, PrField, RepoSlug};

let runner = FakeRunner::from_fn(|_, _| {
    Some(CommandResult::exited(0).stdout(
        r#"{"data":{"repository":{"pullRequest":{"number":7,"title":"t",
            "author":null,"state":"OPEN","isDraft":false,"url":"u",
            "labels":{"totalCount":0,"nodes":[]},"isCrossRepository":false,
            "headRepository":null,"headRepositoryOwner":null,
            "baseRefName":"main","baseRefOid":"b","headRefName":"x","headRefOid":"h",
            "mergeable":"CONFLICTING","mergeStateStatus":"DIRTY",
            "reviewDecision":"APPROVED","mergedAt":null,"closedAt":null}}}}"#,
    ))
});
let gh = Gh::new(&runner).with_repo(RepoSlug::parse("o/r").unwrap());
let pr = gh.pr_view_with(7, PrField::ALL)?;
assert_eq!(pr.mergeable.as_deref(), Some("CONFLICTING"));
assert_eq!(pr.merged_at, None);
# Ok::<(), typed_gh::GhError>(())
```

GitHub works out `mergeable` and `mergeStateStatus` when they are asked for,
and answers `UNKNOWN` until it has: read again a few seconds later. A
`review_decision`, `merged_at` or `closed_at` that GitHub sends as null is `None`
too. A `closed_at` with no `merged_at` is a pull request closed without merging.

## Pages, and older gh

Paged reads run `gh api --paginate` and not `--slurp`, which gh knows only from
2.48.0. Debian's and Ubuntu's gh packages are older. The crate reads what gh
prints instead, and `parse_json_pages` is there for a call you run yourself:

```rust
let pages = typed_gh::parse_json_pages(br#"[{"s":"]["}][{"s":"}{"}]"#).unwrap();
assert_eq!(pages.len(), 2);
```

Newer gh joins REST array pages into one array, so do not count the values. It
cannot join pages whose bodies end in a newline: such output does not parse, and
the read fails. api.github.com's bodies do not.

A paged REST read asks for 100 rows a page, the most GitHub gives, not its
default of 30. The crate's reads name `per_page=100` in the endpoint, and gh
adds it to an endpoint passed to `api_paginate` that names none.

gh pages a GraphQL query by the first `pageInfo` in each answer, in the order
the query selects fields. In a query for `graphql_paginate`, select the paged
connection's `pageInfo { hasNextPage endCursor }` before any other `pageInfo`,
nested in its `nodes` or not. Otherwise gh may follow the other connection's
cursor, and the pages come back wrong with no error. The crate does not check this.

When gh refuses a flag, command or `--json` field it does not have, as a call
you run through `raw` may, `GhError::is_too_old` is true and the message says
so.

## Which gh releases

Every call in the table gives the same answer with gh 2.4.0, 2.23.0, 2.45.0,
2.46.0 and 2.106.1, the current release. A test runs the release binaries
against a fake GitHub API on this machine. It uses the releases and the fake of
the TypeScript package, so it needs Node and that package's dependencies
(`pnpm install` at the repository root), runs on Linux x64 and arm64, and is
skipped unless `TYPED_GH_RELEASES=1`:

```sh
TYPED_GH_RELEASES=1 cargo test -p typed-gh --test gh_releases
```

The releases are downloaded on the first run, checked against their SHA-256,
and kept in `$GH_RELEASES_CACHE` (default
`~/.cache/osdlc-typed-gh/gh-releases`). CI runs it.

Most calls already read through `gh api`, which every release has.
`pr_view`, `pr_view_with` and `pr_check_rollup` run `gh api graphql` and not `gh pr view`,
whose `--json` has no `headRefOid` in gh 2.4.0 and no `baseRefOid` before gh
2.63.0. `open_prs_for_branch` and `repo_view` run gh's own commands, which
answer the same on every release tested.

A call through `gh api` sends the host in `GH_HOST`, not `--hostname`, which
refuses a host with a port in every release. A `pr` or `repo` command names it
in `--repo`, or in `GH_HOST` when no repository is named. `Verb::env` holds the
variables a call sets, and `Verb::command_line` shows them first.

## When a program decides something from a read

- Name the repository and the host: `with_repo` and `with_hostname`. A call
  about a repository is refused without `with_repo`. With no host, gh asks
  `GH_HOST`, else its default host, whatever host the clone is on. A host may
  carry a port. `repo_view` gives the clone's repository and its host.
- Write the branch into an `api` endpoint. `{owner}` and `{repo}` are filled
  from the target, but `{branch}`, and gh's older `:owner`, `:repo` and
  `:branch`, are refused: gh would fill them from the clone.
- A paged GraphQL query pages one connection. A nested one, inside a list,
  must fit in one page. The read fails and names it when the last page shows
  it cut short; a cut on an earlier page is not seen.
- Bind the runner to an absolute path to gh
  (`command_seam::which_absolute`) when the working directory is a checkout of
  content you do not trust: `SpawnRunner::new("gh")` searches `PATH` from that
  directory, so a relative or empty entry runs its `./gh`.
- Compare `Actor::login`, ignoring case. It ends in `[bot]` exactly for a bot,
  a bot REST names without the suffix included, so a bot and a user never share
  one. `Actor::name` is for showing. `Commit::author_name` is free text.
- An author is `None` when GitHub names none. For an account that is gone, REST
  may name the user `ghost` instead: count neither as anyone.
- Check `truncated` and `comments_truncated`. A pull request with more labels
  than were read, a paged query that stops early, and checks read while the
  head moves are errors.
- A check or status can be posted under any name by anyone who can write to the
  repository, and a check that has not reported is not listed.
- After a write, an error does not mean nothing was written.

## Behaviour to know

- A runner bound to a binary (`SpawnRunner::new("gh")`) is given the arguments
  alone. One bound to none is given the whole command line, `gh` first.
- `Gh::with_options` sets the directory, environment, timeout and process group
  of every call. `Gh::with_deadline` bounds many calls together. A call not
  started for lack of time, or stopped at the deadline, is a `Timeout` whose
  detail says the time for its calls ran out, not the shortened timeout it
  ran with.
- Every call sets `NO_COLOR=1` and `GH_PROMPT_DISABLED=1`, and removes
  `CLICOLOR_FORCE`, `GH_FORCE_TTY`, `GH_DEBUG` and `DEBUG`.
- An argument that cannot go to gh, such as a branch that is no branch name, is
  a `Refused` error, and gh is not started. A verb that is refused has no
  command line.
- `GhError::kind` classifies a failure from the exit code and gh's English
  stderr. `GhError::http_status` is the status gh printed.
- `graphql` and `graphql_paginate` fail on any response with `errors`, and
  refuse a mutation or subscription.

## Compared with the TypeScript package

Both run one conformance suite, `packages/conformance/typed-gh/suite.json` in
the repository, of which the package is the reference: the command lines of
`api` and `graphql`, the reading of their answers and of paged output, the
classification of a failure, the pull request `pr_view_with` reads, and the
branch-name rule. Its README lists what the suite leaves out, and where the two
do not agree yet.

This crate covers part of `@osdlc/typed-gh`: the calls in the table above. It
has no total pull request model, partial GraphQL answers, labels, issues,
search, merges or reviews to write. Names follow the package in snake case.
These are its own:

- `pr_check_rollup`, `pr_commits`, `pr_reviews`, `issue_comments`,
  `issue_comment_create`, `commit_status_create`, `repo_owner`,
  `current_login` and `api_write`.
- `pr_view` and `pr_view_with` read a smaller model than the package's, and a
  field not asked for is `None`, where the package gives its "not known" value.
- `issue_comment_edit` takes the id as a number, returns the comment and sends
  its body on stdin.
- A bot's `login` ends in `[bot]`. The package gives the bare name and
  `is_bot`.
- A call about a repository needs one named. The package asks gh which
  repository the clone is.
- A failed paged read is an error. The package's `api` returns the pages it
  read.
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
