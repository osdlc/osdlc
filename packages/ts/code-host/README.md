# @osdlc/code-host

The CodeHost port: what a code host must answer about pull requests, plus the
GitHub and Forgejo adapters behind it.

Callers that need PR facts (a classifier, a router, an orchestrator) ask the
port instead of calling `gh` or a REST API themselves. Supporting another host
means writing a new adapter, not changing every caller.

## Install

```sh
npm install @osdlc/code-host
```

ESM only. Node.js `^22.22.2 || ^24.15.0 || >=26.0.0`. This is the range of its
dependency `@osdlc/typed-git`, which takes it from `hosted-git-info`.

`pnpm add @osdlc/code-host` and `yarn add @osdlc/code-host` work too.

## Quick start

```ts
import { selectCodeHost } from '@osdlc/code-host'
import { spawnRunner } from '@osdlc/command-seam'
import { describe, FailureError } from '@osdlc/result'

// Picks the GitHub or Forgejo adapter from the repository's `origin` remote.
const selected = selectCodeHost(process.cwd(), { git: spawnRunner('git'), gh: spawnRunner('gh') })
if (!selected.ok) throw new FailureError(selected.error)
const host = selected.value

const pr = host.getPr(42, { since: null })
if (pr.ok) console.log(pr.value?.title, pr.value?.mergeable)
else console.error(describe(pr.error)) // "gh is not signed in to GitHub. Run `gh auth login`."

host.postComment(42, 'Rebased onto main.')
```

On GitHub, every call acts on the repository that `origin` names, whatever
other remotes the clone has. In a fork's clone that is the fork, even where
`gh repo set-default` names the upstream. An SSH config alias in `origin` is
read as the host behind it, with `ssh -G` (`resolveAlias` replaces that
lookup). Pass `remote: 'upstream'` to act on another remote's repository; the
adapter is still chosen from `origin`. gh picks the repository when `origin`
is missing, names no repository, could hold a credential in its name, or has a
name or host `@osdlc/typed-gh` refuses. Any other `remote` like that is a
`no-remote` or `bad-remote` failure.

With `code_host.override: github` and an `origin` that is not on GitHub, such
as a mirror, name the GitHub remote with `remote`. gh no longer looks for one.

GitHub search finds nothing under a repository's old name, so the adapter looks
its repository up once before a listing by `author` and the comment calls, and
uses the name GitHub gives. A repository GitHub does not show is then a
`not-found` failure. `listPrDetails` takes a `repo` of its own as written, so
give its present name.

To act on a repository no remote names, build the adapter yourself and name it:

```ts
const upstream = new GithubCodeHost(process.cwd(), {
  runner: spawnRunner('gh'),
  repo: 'octo-org/hello-world',
  hostname: 'github.com', // a GitHub Enterprise host works too; gh's default host when left out
})
```

Without `repo`, `GithubCodeHost` acts on the repository `gh repo view` names
for the clone. With a remote named `upstream`, gh prefers it over `origin`.

Tests pass a fake `CommandRunner` instead, so nothing touches the network.
For the GitHub adapter, `fakeGitHub` from `@osdlc/typed-gh/testing` answers
the calls `gh` would make from pull request rows, and hands anything else
(a check run's annotations, the comment calls) to a function of yours:

```ts
import { GithubCodeHost } from '@osdlc/code-host'
import { fakeGitHub, prRow } from '@osdlc/typed-gh/testing'

const github = fakeGitHub({ prs: [prRow({ number: 42, isDraft: true })] })
new GithubCodeHost('/repo', { runner: github.runner }).setDraft(42, false)
github.prs()[0]?.isDraft // false
```

## Failures

A query that can fail returns a `Result<T, CodeHostFailure>` from
[`@osdlc/result`](../result#readme). The failure has a `kind` to branch on, a
`message` and a `hint` for a person, the `host` that failed, and the tool's
own output as `detail`. Both adapters report the same kinds, so a caller
handles "not signed in" once.

A declared absence is still a success. `getPr` of a number that does not
exist, and `prForBranch` of a branch with no PR, return
`{ ok: true, value: null }`. On Forgejo, when the comments, reviews or status
call inside `getPr` fails, `getPr` returns a failure, never a PR with no
checks or no reviews.

On Forgejo, `getPr`'s `checks` come from the head commit's combined status,
read page after page until a page has no statuses: Forgejo answers at most
50 a page. Each commit status carries its state in `status`, which is the
only field read. `success`, `warning` and `skipped` pass, `failure` and
`error` fail, and anything else is pending: `pending`, a missing or empty
value, or one Forgejo does not define, such as Gitea's `running`.

Forgejo has no review decision, so `getPr` derives `reviewDecision` from every
page of the PR's reviews. Each reviewer's latest approval, request for changes
or open review request counts, and a later comment does not cancel it. A
dismissed review never counts. After a push, a request for changes still
stands, but an approval of the older head is not counted: with no other review
the decision is `null`. A review request is
not a review, and neither is a pending one: both are left out of `activity` and
of `listPrDetails`' `reviewCount`.

| `kind` | Means | `hint` |
| --- | --- | --- |
| `not-installed` | `gh` or `curl` is not on `PATH` | GitHub: install `gh` and run `gh auth login`; Forgejo: "Install curl." |
| `not-authenticated` | `gh` is signed out, or Forgejo answered 401 or 403 | "Run `gh auth login`." / "Set `FORGEJO_TOKEN` to a valid token." (the variable `forgejoTokenEnv` names) |
| `network` | the host could not be reached (DNS, connect, TLS) | "Check your network connection ..." |
| `not-found` | no such repository, or hidden from this account (404); for Forgejo's `mergePr`, also a closed PR | "Check the repository name ..." |
| `rate-limited` | the API limit was reached (429) | "Wait a few minutes and try again." |
| `timeout` | the tool or request ran out of time | |
| `http` | any other HTTP error status; the status is in `status` and `detail`. Forgejo's `mergePr` refusals are 405 and 409 | |
| `unreadable` | the host answered, but the answer could not be read | |
| `unsupported` | the host has no such feature (`reviewThreads` on Forgejo) | |
| `no-remote`, `bad-remote`, `missing-token` | `selectCodeHost` could not build a Forgejo adapter, or a GitHub one for the `remote` you named | |
| `not-executable`, `bad-cwd`, `output-cap`, `signal`, `aborted`, `spawn`, `exit` | the subprocess layer's own kinds, passed through | |

On GitHub the failure's `cause` is `@osdlc/typed-gh`'s `GhFailure`. On Forgejo
it is `@osdlc/command-seam`'s `CommandFailure` for a curl that failed.

A mutation (`postComment`, `updateBranch`, ...) throws on failure instead. It
throws a `FailureError` carrying the same `CodeHostFailure`. GitHub's
`setDraft`, `updateBranch`, `mergePr` and `createPr` throw one carrying the
`GhFailure` itself, with the same kinds and no `host`. `@osdlc/cli-tool`'s
`runMain` prints them the same way. Four throws are plain `Error`s instead:
`setDraft` and a draft `createPr` throw `CodeHostUnsupported` on Forgejo,
`updateComment` throws `CommentNotFoundError` when the comment is gone (HTTP
404), GitHub's `createPr` throws an `Error` when GitHub answers a URL naming
no PR, and Forgejo's `mergePr` throws an `Error` for an empty `headSha`. An
argument typed-gh refuses, such as a PR number of 0, is a `RangeError`.

`selectCodeHost` returns a `Result<CodeHost, CodeHostFailure>` too (see
[D-01](docs/planning/decisions/D-01-port-queries-return-a-result.md)).

## Opening a pull request

`createPr` opens a PR and returns its number and web URL. It throws on
failure, like every mutation.

```ts
import type { CodeHostFailure } from '@osdlc/code-host'
import { FailureError } from '@osdlc/result'

try {
  const pr = host.createPr({ head: 'task/T-1', base: 'main', title: 'Add x', body: 'Why x.' })
  console.log(pr.number, pr.url)
} catch (e) {
  const failure = e instanceof FailureError ? (e.failure as CodeHostFailure) : null
  if (failure?.status !== 409) throw e
  // Forgejo: a PR from task/T-1 into main is already open.
}
```

On Forgejo, `createPr` sends `head`, `base`, `title` and `body` to
`POST /repos/{owner}/{repo}/pulls`. Its failures:

- **409:** a PR from `head` into `base` is already open. The failure has
  `kind: 'http'` and `status: 409`.
- **404:** the repository, the head or the base was not found. The failure
  has `kind: 'not-found'`, names `head` and `base`, and its hint says to check
  that the head branch is pushed.
- **A 2xx answer with no PR number or URL:** the failure has
  `kind: 'unreadable'`, the status, and the start of the body in `detail`.
  The PR may have been opened, so look for it before you try again.

To find a PR that is already open: for a head that is a branch of this
repository with one open PR, `prForBranch(head)` finds it, even when a fork has
a PR from a branch of the same name. For a fork head (`owner:branch`) it does
not, and for a head open into more than one base it answers the newest. List
the open PRs and match head and base instead.

Forgejo has no draft flag for a new PR, so `draft: true` throws
`CodeHostUnsupported` and sends nothing. The adapter does not add Forgejo's
`WIP:` title prefix in its place. On GitHub, `draft: true` sends the flag
to GitHub with the new PR.

## Merging a pull request

`mergePr` merges a PR with `squash`, `merge` or `rebase`. `headSha` is the
head you checked: the host refuses the merge when the head has moved since.
The head branch is not deleted. It throws on failure, like every mutation.

```ts
// `headSha` is the full sha of the head you checked, as `getPr` read it.
try {
  host.mergePr(42, { headSha, method: 'squash' })
} catch (e) {
  console.error(e instanceof Error ? e.message : e) // why the merge failed
}
// Read the PR again to see where it stands: `state`, `mergedAt`, `headSha`.
const after = host.getPr(42, { since: null })
```

On Forgejo, `mergePr` sends `Do` (the method), `head_commit_id` (the
`headSha`) and `delete_branch_after_merge: false` to
`POST /repos/{owner}/{repo}/pulls/{index}/merge`. Forgejo checks the head in
the same request, so there is no gap between the check and the merge. Pass
the full sha: Forgejo compares it exactly, so a short sha is refused as a
moved head. An empty `headSha` throws before any request. `rebase` rebases,
then fast-forwards, as GitHub's rebase merge does.

Forgejo marks the PR merged before it answers 200. On Forgejo, a merged PR's
`headSha` is its head branch's tip now, not the head that was merged. The
branch is kept, so a push after the merge changes what `getPr` reads.

A refusal throws a `FailureError`. Its message carries Forgejo's own reason
when the answer has one. The failures:

- **404:** no such PR, or a closed one. The failure has `kind: 'not-found'`,
  and the message is the adapter's own.
- **405:** the PR cannot be merged now. Forgejo's reason is in the message:
  "Please try again later" (a conflict, or Forgejo is still checking), a
  missing approval or check, a work-in-progress PR, or a merge style the
  repository does not allow.
- **409:** the head moved ("head out of date"; the message names the
  `headSha` you passed), the base moved during the merge ("merge push out of
  date"), or a hook refused the push. A conflict found while merging
  answers 409 with no reason: the message names only the status, and git's
  output is in `detail`.
- 405, 409 and any other error status, such as the 500 Forgejo gives for a
  PR blocked by an open dependency, have `kind: 'http'` and the status in
  `status`. A moved head can answer 405 too, while Forgejo checks the new
  head. The status alone does not tell the cases apart, so read the PR with
  `getPr`.

Two answers can hide a merge, so the adapter reads the PR after them:

- **A PR merged already:** Forgejo answers 405 with no reason (409 in a
  race). `mergePr` returns when the PR is merged and its head still reads
  `headSha`. Merged with another head, it throws and names both heads. This
  is stricter than `gh pr merge`, which succeeds on any merged PR. With the
  head read as the branch's tip, a push after the merge makes a second
  `mergePr` throw.
- **5xx:** Forgejo can fail after the merge was pushed. `mergePr` returns
  when the PR reads merged at `headSha`, and says it did not merge when the
  PR reads open. When the PR cannot be read, or reads merged with another
  head, the message does not say it was not merged, and the hint says it may
  have been: read it with `getPr` before you try again.

## Runtime and platform

Node.js `^22.22.2 || ^24.15.0 || >=26.0.0`, ESM only. Bun also runs it, through the compiled
`dist/`. No `Bun.*` API is used. The GitHub adapter needs the `gh` CLI on `PATH`, signed in.
It is tested on gh 2.4.0 through 2.106.1 (2.4.0, 2.23.0, 2.45.0, 2.46.0 and 2.106.1), and every
call gives the same result on each: every call goes through `gh api`, the way
[`@osdlc/typed-gh`](../typed-gh#readme) makes it. `listComments` and the activity `getPr`
reads cover every page with `gh api --paginate`, and the adapter joins the pages itself, so
they need no `--slurp` (gh 2.48). The test runs each release in a clone of a fake GitHub API's
repository; it downloads the releases, so it is opt-in:
`pnpm --filter @osdlc/code-host run test:gh-releases` (Linux x64 and arm64). The
Forgejo adapter needs `curl` and a personal access token in `FORGEJO_TOKEN` (or the variable named
by the `forgejoTokenEnv` option). Both need `git` for drift counts. Linux and macOS are the tested
platforms.

## What is here

| Export | What it is |
| --- | --- |
| `CodeHost` | The port: `listPrs`, `listPrDetails`, `getPr`, `postComment`, `updateComment`, `listComments` (optional), `setDraft`, `updateBranch`, `reviewThreads`, `mergePr`, `createPr`, `parsePrUrl`, `prForBranch`. Every method is synchronous. Queries return a `Result` |
| `CodeHostFailure`, `CodeHostFailureKind` | The classified failure the queries report (see Failures) |
| `CodeHostUnsupported`, `CommentNotFoundError` | The `Error`s a mutation throws for a verb the code host lacks, and for a deleted comment |
| `CodeHostPr`, `PrFacts`, `Activity`, `PrInput`, ... | The normalized shapes the port speaks (`types.ts`) |
| `GithubCodeHost`, `codeHostPrFrom` | GitHub adapter over `@osdlc/typed-gh`. `repo` and `hostname` name the repository it acts on |
| `ForgejoCodeHost`, `forgejoPrFrom` | Forgejo adapter over `curl` and the Forgejo REST API. Reads its token from `FORGEJO_TOKEN` by default. `forgejoTokenEnv` names another variable |
| `selectCodeHost`, `resolveCodeHost`, `codeHostNameForRemote` | Pick the adapter from the git remote. `selectCodeHost` returns a `Result` |
| `githubAuthChecks`, `forgejoAuthChecks`, `authChecksFor` | The auth checks a doctor command runs |
| `assemblePrFacts` | Adds local-git drift (`behind`/`ahead`) to a `CodeHostPr`. Both are `null`, "unknown", for a PR from a fork, whose branch `origin` does not hold |
| `parsePrInput` | Parse a PR argument: a number, `#n`, `owner/repo#n`, or a URL (its `PrRef` keeps the URL's host) |

## Boundaries

- Every shell-out goes through a `CommandRunner` from `@osdlc/command-seam`
  that the caller passes in. `selectCodeHost` builds a default runner only for
  `curl`. Tests pass fakes, so the tests never touch the network.
- Git and GitHub access goes through `@osdlc/typed-git` and `@osdlc/typed-gh`.
- No verdicts. Classifying a PR stays with the caller; this package only
  produces the facts it reads.

## Not here yet

The port has no write verbs beyond `postComment`, `updateBranch`, `createPr`,
`setDraft`, `updateComment` and `mergePr`. The Forgejo adapter does not
implement `setDraft` or a draft `createPr` yet. `editPrBody`,
`postReview` and `replyToThread` are the next additions.

## When not to use

- You only target GitHub and want the full API surface: use octokit.
- You run one-off scripts: call `gh` directly.
- You need an async API: every method here is synchronous by design.
- You need a host other than GitHub or Forgejo (GitLab, Bitbucket): there is no
  adapter yet.

## How it compares

From the author's knowledge, and possibly out of date. octokit is the
complete GitHub client, but it covers only GitHub and handles credentials
itself. The `gh` CLI covers GitHub only and has no stable programmatic
interface beyond its `--json` output. This package is a small port with two
adapters, so a caller written against `CodeHost` does not change when the host
does. It reads no token for GitHub (`gh` finds its own). It runs every
subprocess through a runner the caller passes in, so callers can be tested
offline.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
