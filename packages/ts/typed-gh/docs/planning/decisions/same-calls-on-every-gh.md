---
type: decision
state: accepted
created: 2026-12-08
---

# The same calls on every gh, through `gh api`

## Decision

- The library supports gh 2.4.0 and later. A test runs every call against
  the release binaries of gh 2.4.0, 2.23.0, 2.45.0, 2.46.0 and 2.106.1 and a
  fake GitHub API, and checks that each gives the same result.
- A call that needs a command, flag or `--json` field some supported release
  lacks goes through `gh api` (REST) or `gh api graphql`, which every release
  has, and reads GitHub's answer itself. Those calls are `prList`, `prView`,
  `openPrsForBranch`, `createPr`, `prMerge`, `prSetDraft`, `prUpdateBranch`,
  `repoView`, `repoList`, `labelList`, `createLabel`, `editLabel` and
  `searchPrs`.
- The library never asks which gh is installed. One call sends the same
  requests on every release.
- A call that needs more than one run is a `GhSteps`: a generator that yields
  each `GhVerb` and gets its parsed value back. `runVerb`, `runVerbAsync`,
  `Gh` and `AsyncGh` drive it. A plain `GhVerb` stays one run.
- A call through the API names its repository in the path or the GraphQL
  variables, and its host in `GH_HOST`. A client that names no `repo` first
  asks gh which repository the clone is, with
  `gh repo view --json nameWithOwner,url`, and takes the host from that URL.
- These calls follow what current gh does, so a result does not change when
  gh is upgraded: `prMerge` of a merged PR, or of one already queued, does
  nothing; a PR whose base needs a merge queue is queued; `prSetDraft` and
  `prUpdateBranch` do nothing for a PR already in that state. A refusal
  carries gh's own message.
- The calls that run gh's own commands (`issueList`, `issueView`, `editPr`,
  `prDiff`, `prComment`, `setIssueLabel`, `authStatus` and the rest) stay as
  they are: the test shows them the same on every release.

## Why

Ubuntu and Debian ship gh 2.4.0 to 2.46.0, and a CI image or a server often
has what its distribution ships. On those releases most pull request calls
failed:

| What a call needed                     | Which supported releases lack it       |
| -------------------------------------- | -------------------------------------- |
| `headRefOid` in `pr list`, `pr view`   | 2.4.0                                  |
| `baseRefOid` in `pr list`, `pr view`   | all four old ones (it came in 2.63)    |
| `visibility` in `repo list`, `view`    | 2.4.0 and 2.23.0                       |
| `gh label`, `gh search`                | 2.4.0                                  |
| `gh pr update-branch`                  | all four old ones (it came in 2.49)    |
| `gh pr merge --match-head-commit`      | 2.4.0                                  |
| `gh pr ready --undo`                   | 2.4.0                                  |
| `gh pr create` with no clone of the target | 2.4.0                              |
| `gh api --slurp`                       | all four old ones (it came in 2.48)    |

The last row is handled in [Join the pages here](join-pages-here.md).

Where a command exists on every release, what it does has changed: how
`pr merge` treats a merge queue or a PR already merged, and how a search
joins a query to the qualifiers gh adds. Copying each release's behaviour,
or probing the version and choosing a command, would mean one code path per
release range, each tested only where that release is installed.

`gh api` takes a path or a query and sends it. Its flags (`-X`, `-f`, `-F`,
`--paginate`, `--input`) are the same from 2.4.0 on. The REST
and GraphQL schemas are GitHub's, not gh's, so a field there does not depend
on the gh release.

Some of what gh's commands did for free has to be done here:

- gh 2.4.0 fills `{owner}` and `{repo}` from the git remote only, not from
  `GH_REPO`, and `gh repo view` with no argument ignores `GH_REPO` too. So the
  library fills the repository itself.
- `gh api` with no `--hostname` goes to `GH_HOST`, else the one host gh is
  signed in to, else github.com, even in a clone of a GitHub Enterprise Server
  repository. So a clone is looked up first and its host sent as `GH_HOST`.
- `gh api --hostname` refuses a host with a port, in every release tested,
  and `GH_HOST` takes one. So every call through `gh api`, `api` and
  `graphql` included, sends its host as `GH_HOST`.

The clients' calls that are one `gh api` run (`api` with a placeholder,
`graphql` with a `fromTarget` variable, `prActivity`, `prReviewThreads`,
`createReview`, `issueCommentEdit`) look the clone up too, since
[osdlc/osdlc#1293](https://github.com/osdlc/osdlc/issues/1293). Their verb
functions stay single runs with an `argv`, and go to gh's default host when
given no target. A call that names nothing of the clone, such as
`api('user')`, is not looked up: it has to work outside a clone.

## Alternatives

- **Probe `gh --version` and choose per release.** Every call would carry two
  or more paths, the version check costs a run, and a build from source or a
  distribution patch can report a version that does not match its commands.
- **Require a newer gh.** The four old releases are the ones distributions
  ship, and `baseRefOid` would have required 2.63, from late 2024.
- **Speak HTTP directly.** That needs a token, which
  [Shell out to `gh`](shell-out-to-gh.md) rules out.

## Consequences

- `GhVerb.argv` is no longer the whole call for the thirteen calls above.
  Code that read `verb.argv` to log or replay a call checks `isSteps` first.
- A client that reads a clone makes one more `gh` run per API call. A client
  that names `repo` makes none.
- This amends [Repo and host as arguments](repo-and-host-as-arguments.md):
  an API call carries its host in `GH_HOST`, not `--hostname`, and a clone's
  repository is looked up rather than left to gh.
- It amends [Shell out to `gh`](shell-out-to-gh.md) too: those calls read
  GitHub's REST and GraphQL answers, not `--json` field lists. They still run
  `gh`, and still read no token.
- `tests/gh-releases/` downloads the releases, checks their SHA-256, and runs
  them against a fake API served over HTTPS. A clone's remote names
  `fake-github.test`, which a CONNECT proxy in the test sends to the fake, so
  the lookup runs as it would against a real host. CI runs it.
- `fakeGitHub` (from `@osdlc/typed-gh/testing`) answers the API calls in a
  unit test, so a test of a tool built on the library does not hand-write
  GraphQL answers.
