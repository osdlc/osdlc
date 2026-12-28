# code-stats

Measures a pull request with
[`@osdlc/code-stats`](https://www.npmjs.com/package/@osdlc/code-stats) and
keeps the table on it: lines added, changed, moved and removed by kind (logic,
boilerplate, comments, docs, blank), the file groups, the change categories,
dependency and exported-API changes, and the complexity movers.

The pull request gets one comment. Each push edits that comment, so the PR never
collects a comment per commit. The run's job summary has the same table.

## Use the action

```yaml
name: code-stats

on: pull_request

permissions: {}

concurrency:
  group: code-stats-${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  stats:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    permissions:
      contents: read
      pull-requests: write # the comment
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: osdlc/code-stats-action@v1
```

`fetch-depth: 0` gives code-stats the base, the head and their merge base. A
shallow checkout also works: the action fetches the history itself, which takes
longer.

`@v1` moves to each 1.x release. Pin a release's commit instead to run only code
you have read: `osdlc/code-stats-action@<commit-sha> # v1.2.3`.

[osdlc/code-stats-action](https://github.com/osdlc/code-stats-action) is the
GitHub Marketplace copy of this action. The source is
[`packages/gh-actions/code-stats`](https://github.com/osdlc/osdlc/tree/main/packages/gh-actions/code-stats)
in osdlc/osdlc: its gh-actions release `X.Y.Z` is code-stats-action `vX.Y.Z`.
The same code can be called from osdlc/osdlc by path:
`osdlc/osdlc/packages/gh-actions/code-stats@<commit-sha> # gh-actions/v1`.

## Inputs

| Input                | Default                 | Meaning                                                                                     |
| -------------------- | ----------------------- | ------------------------------------------------------------------------------------------- |
| `github-token`       | `github.token`          | Reads and writes the PR's comments.                                                         |
| `code-stats-version` | `0.4.0`                 | Exact `@osdlc/code-stats` version, run with `npx`.                                          |
| `comment`            | `true`                  | `false` writes the job summary only.                                                        |
| `detail`             | `false`                 | `true` adds every file and every complexity mover.                                          |
| `base`               | the pull request's base | Base commit, for a run outside `pull_request`.                                              |
| `head`               | the pull request's head | Head commit, for a run outside `pull_request`.                                              |
| `args`               | empty                   | More `code-stats diff` arguments, split on whitespace: `--generated dist/** --tree-sitter`. |

Outputs: `markdown-path`, the table as markdown, and `comment-url`, the comment
posted or edited (empty when none was).

The action measures `base...head`: what the head added since it left the base.
It reads `.gitattributes` for generated and vendored files, as code-stats does.
Complexity for TypeScript and JavaScript needs the `typescript` package; install
the project's dependencies before the action to get it. Without it, that part of
the table is skipped with a note.

## The comment

The comment starts with `<!-- osdlc-code-stats-action -->`. A run edits the
first comment that starts with it, or posts one when there is none. A table
over 60000 characters is cut at a line end in the comment, with a link to the
job summary, which has all of it.

A comment that cannot be written, such as on a Dependabot PR whose token is
read-only, is a warning. The step still succeeds, and the job summary has the
table.

## Forks

Run the action on `pull_request` only. A pull request from a fork gets a
read-only token there, so the action writes the job summary, says why in the log,
and does not comment.

Do not run it on `pull_request_target` with the PR's code checked out. That
token can write, and code-stats loads `typescript` and the tree-sitter grammars
from the checked-out project before its own copy, so a fork could commit a
`node_modules/typescript` of its own and run it with that token.

## Tests

`test-dry-run.sh` runs `run.sh` in a scratch git repository with a fake `gh`
and a fake `code-stats` on `PATH`: no network and no secrets. Run it from the
action's directory:

```sh
./test-dry-run.sh
```

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and
[LICENSE-APACHE](./LICENSE-APACHE).
