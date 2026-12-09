# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.22.0]

### Changed

- A call through `gh api` (`api`, `api_paginate`, `api_write`, `graphql`,
  `graphql_paginate` and every typed call that reads or writes through them)
  sends the target's host in `GH_HOST` instead of `--hostname`. gh's
  `--hostname` refuses a host with a port, such as `ghe.acme.com:8443`, in
  every release, so such a host failed before. `Verb::args` no longer holds
  `--hostname`, and `Verb::env` holds `GH_HOST`.
- `Verb::command_line`, and so every error's command line, starts with the
  variables the call sets: `GH_HOST=ghe.acme.com gh api user`.
- `pr_commits`, `pr_reviews` and `issue_comments` name `per_page=100` in their
  endpoint, so `Verb::args` and the command line show it. gh already asked for
  100 rows a page with `--paginate`; the page size no longer rests on gh.
- A call stopped at the client's deadline (`Gh::with_deadline`), when that came
  before the call's own timeout, says "timed out: the time for its calls ran
  out (the client's deadline)", not "timed out after 0 s". A call timeout under
  a second is given in milliseconds.

### Added

- `PullRequest` has `mergeable`, `merge_state_status`, `review_decision` and
  `merged_at`, GitHub's words. They are `None` unless the read asked for them:
  `pr_view_with(number, &[PrField::…])` (and `verbs::pr_view_with`) reads the
  ones named in the same one GraphQL query as `pr_view`, and `PrField::ALL`
  names all four. `pr_view` asks for none.
- The docs of `graphql_paginate` say to select the paged connection's
  `pageInfo` before its `nodes` and any nested connection: gh pages by the first
  `pageInfo` it reads.
- `tests/conformance.rs` runs the typed-gh conformance suite,
  `packages/conformance/typed-gh/suite.json`, which the TypeScript package
  runs too: the command lines of `api` and `graphql`, the reading of their
  answers and of paged output, failure classification, the pull request
  `pr_view_with` reads, and the branch-name rule.
- `tests/gh_releases.rs` runs every call with gh 2.4.0, 2.23.0, 2.45.0, 2.46.0
  and 2.106.1 against a fake GitHub API and checks each release gives the same
  answer. It runs when `TYPED_GH_RELEASES=1`; the README says how.

## [0.21.0]

First release: the Rust twin of `@osdlc/typed-gh`, for part of its ground.

### Added

- `Gh`, a client that runs `gh` through a `command_seam::CommandRunner`, with a
  target repository and host, a deadline over many calls, and colour and
  prompts turned off.
- `verbs`: each call as data, with its command line and the reading of its
  output.
- Reads: `pr_view`, `pr_check_rollup`, `open_prs_for_branch`, `pr_commits`,
  `pr_reviews`, `pr_review_threads`, `issue_comments`, `repo_view`,
  `repo_owner` and `current_login`.
- Writes: `issue_comment_create`, `issue_comment_edit` and
  `commit_status_create`.
- `api`, `api_paginate`, `api_write`, `graphql`, `graphql_paginate` and `raw`
  for other calls.
  Paged reads pass `gh api --paginate` and not `--slurp`, and
  `parse_json_pages` reads what gh prints.
- Reads that may be incomplete say so or fail: `Listing::truncated`,
  `ReviewThread::comments_truncated`, labels past 100, a paged query that stops
  early.
- `Actor::login` ends in `[bot]` exactly for a bot.
- A call about a repository is refused unless the target names one.
- `GhError`, with a `GhFailureKind`, the HTTP status, and whether gh looks too
  old for the call.
- The typed calls need no gh newer than 2.4.0: `pr_view` and
  `pr_check_rollup` read over `gh api graphql`.
