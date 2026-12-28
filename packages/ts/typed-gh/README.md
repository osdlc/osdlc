# @osdlc/typed-gh

`gh --json` returns loose JSON, and a failed call returns an exit code. Code that reads a field it
never asked for, or treats a failed call as "nothing found", goes wrong without a sound. This
package wraps `gh` in typed calls. They return a complete model and tell "we could not ask" apart
from "there is nothing".

It is for TypeScript code that runs where `gh` is installed and signed in: developer tools, CI
scripts, release bots and coding agents. It is the GitHub-side companion of
[`@osdlc/typed-git`](https://github.com/osdlc/osdlc/tree/main/packages/ts/typed-git).

## Install

```sh
npm install @osdlc/typed-gh
```

`pnpm add @osdlc/typed-gh` and `yarn add @osdlc/typed-gh` work too.

It needs Node `^22.22.2 || ^24.15.0 || >=26.0.0`, the range of its dependency `@osdlc/typed-git`. Bun also works, through the compiled `dist/`. It also needs the `gh` CLI on `PATH`, signed in with `gh auth login`.
It is tested with gh 2.4.0 through 2.106.1, and every call gives the same result on each (see
[Which gh releases](#which-gh-releases)).
It is supported on macOS and Linux. Windows is not supported yet. It will be once a Windows CI job
runs the tests.

```ts
import { Gh, type PrListOptions, type PullRequest } from '@osdlc/typed-gh'

const gh = new Gh(process.cwd())

const filter: PrListOptions = { state: 'open', base: 'main' }
const prs: PullRequest[] = gh.prList(filter).rows
```

The `examples` folder in the repository runs the same calls as tests.

## When not to use it

- `gh` is not installed. In a browser or a serverless function, use an HTTP client such as
  Octokit.
- You sign in with a token, a GitHub App or OAuth. This package reads no token.
- You make many calls or poll in a loop. Each call starts a `gh` process.
- You need the whole API typed. This package covers the calls listed below. `api()` is a GET
  and `graphql()` is a query. Anything else goes through `raw`.

## How it compares

Checked against the npm registry on 2026-10-19.

| Package | Version | What it is, per the registry | Pick it instead when |
| --- | --- | --- | --- |
| `@octokit/rest` | 22.0.1 | GitHub REST API client for Node.js | you have a token, or no `gh` |
| `octokit` | 5.0.5 | GitHub SDK for browsers, Node.js and Deno | your code runs in a browser |
| `@octokit/graphql` | 9.0.5 | GitHub GraphQL API client | you write your own queries |
| `@actions/github` | 9.1.1 | Actions github lib | the code runs in a workflow |
| `@procedures/gh` | 0.13.2 | The GitHub CLI as procedures, no shell | you use `@procedures` |
| `@timmo001/effect-gh` | 0.7.0 | An Effect v4 SDK for the GitHub CLI | you build on Effect |

The last two also wrap `gh`. `@procedures/gh` depends on `zod` and two `@procedures` packages.
`@timmo001/effect-gh` needs `effect` as a peer. This package depends on `@osdlc/command-seam`
and `@osdlc/typed-git`.

## Authentication is `gh`'s

No token is read, stored, or forwarded. That is why this package runs the CLI
instead of calling the REST API. The credential is already in the user's
keychain. A library that reads `GITHUB_TOKEN` can leak it.

## A total model

`gh --json` returns only the fields you asked for. So every field on
`PullRequest` has a "not known" value, and none of them is `undefined`:

```ts
const pr = parsePullRequest({ number: 7 })

pr?.mergeable // 'UNKNOWN', not undefined
pr?.reviewDecision // null
pr?.checks // []
```

A caller cannot tell "absent" from "unknowable", so both get one value. A
field you never requested is never read as a fact.

Most enums are open. They are unions ending in `(string & {})`. GitHub adds
members over time. A client that crashes on a new one is worse than a client
that passes it through.

Two enums are closed: `MergeableState` (`MERGEABLE`, `CONFLICTING`, `UNKNOWN`)
and `ReviewDecision` (`APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED`,
`null`). A value GitHub adds to either reads as `UNKNOWN` or `null`. A check
that decides whether to merge can then match every member.

## Three ways to call, as in `typed-git`, so a failure is never mistaken for an answer

| | a value | on failure |
| --- | --- | --- |
| `gh.query()` (the method that throws) | the value | throws a `FailureError` carrying the classified `GhFailure` (kind `unreadable` when `gh` succeeded but its output cannot be read) |
| `gh.try.query()` | `{ ok: true, value }` | `{ ok: false, error: GhFailure }` |
| `gh.soft.query()` | the value | `null` (queries only. A mutation has no soft form.) |
| `raw(argv)` | the raw `CommandResult`. You decide. It keeps your colour settings (see below). | the same |

A query returns a list or a value, never an empty list on failure.
`prList()` returning `{ rows: [], truncated: false }` means this repository
has no open PRs. A failed call throws, or is `{ ok: false }` through `try`, or
`null` through `soft`. That means we could not ask. If the two were the same, an
expired credential would read as "nothing to do".

A missing item is an answer, not a failure. A query for one thing (`prView`, `issueView`,
`repoView`, `prActivity`, and `prFind` and `openPrFor`, which use them) returns `null` in all
three call styles when GitHub says there is no such thing: "Could not resolve to a
PullRequest" or "no pull requests found for branch" for `prView`, "Could not resolve to a
PullRequest" for `prActivity`, "Could not resolve to an issue or pull request" (or "to an Issue")
for `issueView`, "Could not resolve to a Repository" for `repoView`. `gh.try.prView(99)` is `{ ok: true, value: null }`. Every other
failure is a failure, including a wrong repository. `prView(7)` against a
mistyped `--repo` is a `not-found` failure, not an absent PR. The check reads
stderr only, as the classifier does.

Setup checks return their failure as a value. `installed()`, `authenticated()`,
`authStatus()`, `ready()` and `api()` return their failure as part of their
value, from the plain method and from `try`. They have no soft form:
`gh.soft.api(...)` throws a `TypeError`. For them, "gh is not installed" is the
answer to the question they ask.

```ts
import { describe } from '@osdlc/result'

const result = gh.try.prList({ limit: 50 })
if (!result.ok) {
  console.error(describe(result.error)) // e.g. "gh is not signed in to GitHub. Run `gh auth login`."
}
```

### `GhFailure`

The error of `try` is a `GhFailure`, a `Failure` from `@osdlc/result`. It has a `kind`
to branch on, a one-line `message` and a `hint` for a person (`describe(error)`
joins them), `gh`'s own output in `detail`, the `argv` and `exitCode`, and the
`CommandFailed` it was read from in `cause`. The methods that throw throw the same
failure, wrapped in a `FailureError` (`error.failure`). So a CLI that reports a
thrown failure, such as `runMain` from `@osdlc/cli-tool`, shows "gh is not
signed in" for a write and exits with the same code as for a read.

| `kind` | When (gh's stderr) | `message` / `hint` |
| --- | --- | --- |
| `not-installed` | `gh` is not on `PATH` | `` `gh` is not installed or not on PATH. `` / ``Install it from https://cli.github.com, then run `gh auth login`.`` |
| `not-authenticated` | exit code 4, `gh auth login`, `HTTP 401`, `HTTP 403` (unless a rate limit), `Bad credentials`, `not logged in` | `gh is not signed in to GitHub.` / ``Run `gh auth login`.`` |
| `network` | `error connecting to`, `Could not resolve host`, `no such host`, `dial tcp`, `i/o timeout` | `GitHub could not be reached.` / `Check your network connection.` |
| `not-found` | `Could not resolve to a …`, `HTTP 404`, `no pull requests found for branch` | `GitHub has no such pull request, issue or repository, or you cannot see it.` / `Check the number or name, and that your account can see the repository.` |
| `rate-limited` | `API rate limit exceeded`, `API rate limit already exceeded`, `secondary rate limit`, `HTTP 429` | `GitHub's API rate limit was reached.` / `Wait a few minutes and try again.` |
| `unreadable` | `gh` exited 0 but its output could not be read completely | `gh answered, but its output could not be read completely.` (no hint, no `cause`) |
| `not-executable`, `bad-cwd`, `timeout`, `output-cap`, `signal`, `aborted`, `spawn` | as in `@osdlc/command-seam` | command-seam's message, no hint |
| `exit` | any other non-zero exit | `gh`'s first stderr line |

The patterns are `gh`'s English messages. Anything else is a plain `exit`,
never a wrong kind. Stdout is not read, since it can hold what people wrote.
Rate limiting is checked before authentication, then
network, then not-found. `classifyGhFailure(commandFailed)` makes the same
classification for a `CommandFailed` you caught yourself.

## A list says when its limit cut it short

`gh --limit` cuts a list without saying so. Every list query here asks for
one row more than `limit` and returns `{ rows, truncated }`. That is at most `limit`
rows, and `truncated: true` when there were more.

```ts
const page: ListResult<PullRequest> = gh.prList({ limit: 50 })

if (page.truncated) console.warn('more than 50 open PRs; raise the limit')
```

`prList`, `issueList`, `labelList`, `repoList` and `searchPrs` all work this
way. A `limit` that is not a positive integer throws `RangeError`.

GitHub search returns at most 1000 results, whatever the `limit`. Search
serves `searchPrs`, `prList` with a non-empty `search`, an `author` or a
`headPrefix`, `issueList` with a `label`, and `repoList` with `archived` or
`visibility: 'internal'`. Those report `truncated: true` when 1000 rows come
back: there may be more that search would not return. Narrow the query to see
them. `searchPrs` asks for at most 1000 rows.

## A repository without a clone

By default a client talks to the repository of the clone at its directory.
Name a repository, a host, or both, and every call targets them instead. No
clone is needed:

```ts
const acme = new Gh({ repo: 'acme/widgets', hostname: 'github.acme.com' })

acme.prView(42)
acme.withRepo('acme/gadgets').prList()
acme.api('repos/{owner}/{repo}/branches')
```

A client has two forms. `new Gh(cwd, options?)` runs every call in `cwd`, and
without `repo` gh reads the repository from the clone there.
`new Gh({ repo, hostname?, runner? })` names a repository and no directory.
`repo` is required in that form: `new Gh({})` and `new Gh({ hostname })` do
not typecheck and throw `TypeError`, so a client that reads a clone always
says which one. Its calls run in `process.cwd()`, read when each call is made.
No typed verb depends on that directory, but `raw` and `rawChecked` add no
`--repo`, so add `--repo` to a raw call or use `.at(dir)`. `gh.cwd` is that
directory, a `string` in both forms. `AsyncGh` takes the same two forms.

```ts
const local = new Gh('/path/to/clone') // reads acme/widgets from the clone's remote
const remote = new Gh({ repo: 'acme/widgets' }) // needs no clone

remote.at('/path/to/clone') // a client rooted at the clone, still naming acme/widgets
local.searchPrs('is:open author:@me') // a host-only call works on either form
```

Every call names its target. A call through GitHub's API (the ones
[Which gh releases](#which-gh-releases) lists, and `api` and `graphql`) names
the repository in its query or path, `{owner}/{repo}` filled, and the host in
`GH_HOST`, not `--hostname`, which refuses a host with a port. `pr` and
`issue` commands (`prDiff`, `prComment`, `editPr`, `issueList`, ...) get
`--repo github.acme.com/acme/widgets`. `authStatus` asks about that host with
`--hostname`. `withRepo`, `withHostname` and `at` keep the runner and
the rest of the target. `at` on a client with no directory gives one rooted
at that directory. `withRepo` keeps the client's form.

A client that reads a clone asks gh which repository it is, with
`gh repo view --json nameWithOwner,url`, before each call through the API that
is about the clone's repository: one more `gh` run per call. The host comes
from that URL, port included. A client that names `repo` makes no such run. In
a loop of calls, name it.

A call that names nothing of the clone does not ask, and goes to gh's default
host: `GH_HOST`, else the host gh is signed in to when there is just one, else
github.com. These are `repoList`, `searchPrs`, an `api` endpoint with no
placeholder (`user`, `repos/acme/widgets`), and a `graphql` query with no
`fromTarget` variable. In a clone of a GitHub Enterprise repository, name the
host for them: `new Gh(cwd, { hostname: 'github.acme.com' })`.

A verb function is one `gh` run and cannot ask. `api`, `graphql`, `prActivity`,
`prReviewThreads`, `createReview` and `issueCommentEdit` run through `runVerb`
with no target go to the default host, with the owner and name gh fills in from
the clone. Pass them a target.

`hostname` is any GitHub host: `github.com`, a GitHub Enterprise Server host,
or a `<tenant>.ghe.com` host. An empty string means no host, so a value read
from config can be passed as it is. `github.com` is not dropped: it goes to gh
as `--repo github.com/owner/name`, `--hostname` or `GH_HOST`, which keeps the
call on github.com even when the environment sets another default host. gh
supports only GitHub's API, so Forgejo, Gitea and GitLab are not supported. A `repo` loses surrounding
space and one trailing `.git`. One that is not `owner/name`, or a `hostname` that is not a bare host,
throws `RangeError`.

## Finding a pull request

`prView` takes a number, a branch or a URL. A URL names its own repository
and host, so the client's target is not added to it.

```ts
gh.prView(42)
gh.prView('feature/login')
gh.prView('https://github.acme.com/acme/widgets/pull/42')
```

`prFind` takes what a person typed and runs the lookup it needs:

```ts
const pr: PullRequest | null = gh.prFind(process.argv[2] ?? '')
```

It reads the text with `parsePrRef`, which starts no process. `42` and `#42`
are numbers, `owner/name#42` is a number in that repository, a URL is a URL,
and any other valid branch name is a branch. Bare digits are tried as a PR
number first and then as a branch, since a branch can be named `42`. A branch
gives its open PR, or else its newest closed or merged one, so a tool run
after the merge still finds it.

`PullRequest.baseRefOid` is the base branch's commit. It is in the default fields, on every gh:

```ts
const pr = gh.prView(42)
pr?.baseRefOid // the base sha; three dots, `base...head`, give the diff GitHub shows
```

`prList({ head })` matches the head branch exactly: `task/foo` never returns
`task/foo-2`. Two forks can share a branch name. Ask for
`headRepositoryOwner` to tell them apart.

`prList({ headPrefix: 'task/' })` lists every PR whose head branch starts
with `task/`. It sends a `head:task/` search qualifier, with your own `search`
grouped in parentheses ahead of it, and filters the rows on `headRefName`
before it cuts them to `limit`. It cannot be combined with `head`. Because it goes through GitHub search, a
just-pushed branch can take a moment to show up, and `limit` is at most 999,
as search returns no more than 1000 results.

## Two payload differences it handles

A bot's login is spelled three ways. GraphQL, and comment and review authors
in `gh pr view --json`, give the bare login (`github-actions`). gh's `--json`
export of a pull request's author prefixes it (`app/github-actions`). REST
(`gh api`) and `gh search` suffix it (`github-actions[bot]`). Comparing one with another
never matches, and no error shows it. Then a bot's comments are treated as
human review feedback. Logins are cut to the bare form once, when a payload is
parsed, and the prefix or suffix marks the author as a bot. In a GraphQL
answer, which has neither, an author whose `__typename` is `Bot` is one.

gh's `--author` filter does not take the bare form of a bot's login: pass
`app/<login>` or `<login>[bot]` to `prList({ author })` to list a bot's pull
requests.

`statusCheckRollup` holds two node types. A modern `CheckRun` carries
`name`/`status`/`conclusion`. A legacy `StatusContext` carries
`context`/`state`. Both map onto one `verdict` axis:

```ts
const checks: CheckRun[] = parsePullRequest(payload)?.checks ?? []

checks.every((c) => c.verdict === 'success')
anyCheckFailed(checks)
```

A check still running is `pending`, never `success`. If "no failure yet" read
as green, a red build could merge.

## The merge state is not stable on a cold query

GitHub computes mergeability only when asked. The first query starts the
computation and answers `UNKNOWN` until it finishes. A caller that trusts that
first answer misjudges every PR whose computation is slow.

```ts
const pr = gh.prViewSettled(7, { attempts: 3 }) // 3 is the default
```

`UNKNOWN` can still be the final answer, so callers must handle it. With a `fields` list, it waits
only for `mergeable` and `mergeStateStatus`, and only for the ones the list names.

`prList` and `prView` read `mergeable`, `mergeStateStatus`, `reviewDecision`
and `mergedAt` by default, through `gh api graphql`, so they work with every gh
release from 2.4.0. A `fields` list that leaves one out gets its "not known"
value (`UNKNOWN` or `null`), and GitHub is not asked to compute it. To read
the merge state alone (`number` is always read):

```ts
const pr = gh.prView(7, { fields: ['mergeable', 'mergeStateStatus', 'reviewDecision', 'mergedAt'] })
```

`closedAt` is read only when asked for. With `mergedAt` it tells a merged pull
request (both set) from one closed without merging (`closedAt` alone):

```ts
const ended = gh.prView(7, { fields: ['state', 'mergedAt', 'closedAt'] })
const dropped = ended !== null && ended.closedAt !== null && ended.mergedAt === null
```

`mergeStateStatus: "BEHIND"` appears only when branch protection requires an
up-to-date branch. Without that rule, a branch a hundred commits behind still
reports `CLEAN`. So `BEHIND` is a hint that a branch is out of date, not a
measure of it. Compute that from the commit graph (`typed-git`'s `aheadBehind`).

## Changing pull requests

Mutations throw the classified failure (a `FailureError`) when `gh` fails. `gh.try.editPr(…)` returns the failure as a `Result` instead; a mutation has no `soft` form.

```ts
const url = gh.createPr(options)
gh.editPr(9, { title: 'Add retries to fetch' })
gh.editPrBody(9, 'Retries the fetch three times.')
const comment = gh.prComment(9, 'Rebased onto main.')
gh.prUpdateBranch(9, 'rebase')
gh.prSetDraft(9, false)
```

`createPr` and `prComment` return the URL `gh` printed, or `''` when it printed none.
`prSetDraft(n, false)` marks a draft PR ready for review. `prSetDraft(n, true)` turns a PR back into
a draft.

## Merging

`prMerge` takes the head commit you checked. GitHub refuses the merge if the head has moved since.
So a push that lands between your check and the merge cannot be merged without review. The branch
is not deleted. That is up to you.

```ts
const method: PrMergeMethod = 'squash'

gh.prMerge(9, { method, headSha: 'abc1234' })
```

`prReviewThreads(n)` reads the review threads, so you can look for open ones before you merge. It
throws when it could not read all of them (a failed call, an unexpected payload, or more
than 100 threads; `soft.prReviewThreads` is `null`). That is not the same as "no threads".

```ts
const threads: ReviewThread[] = gh.prReviewThreads(9)

threads.filter((t) => !t.isResolved)
```

## Issues and labels

```ts
const issue: IssueRow | null = gh.issueView(7) // null: there is no issue 7
const triage: ListResult<IssueRow> = gh.issueList({ label: 'status:triage', limit: 50 })
gh.setIssueLabel(7, 'status:triage', 'status:define')

const labels: ListResult<Label> = gh.labelList({ limit: 100 })
gh.createLabel({ name: 'status:triage', color: '1f6feb', description: 'Triage stage' })
gh.editLabel('status:triage', { description: 'Waiting for triage' })
```

`issueList` returns open issues, up to `limit` (default 200). `labelList` returns up to `limit`
labels (default 1000. `gh`'s own default is 30). `setIssueLabel` removes one label and adds
another in one `gh issue edit` call, which sends GitHub two requests. A label name may hold a comma
or a quote. `createLabel` is safe to repeat, as `gh label create --force` is: an existing label gets the color and description you pass (an empty description leaves the old
one). A `#` before the color is dropped.
`editLabel` with nothing to change throws `RangeError`.

## Diffs, reviews and comments

```ts
const diff = gh.prDiff(9)
const review = gh.createReview(9, {
  commitId: 'abc1234',
  body: 'One question.',
  comments: [{ path: 'src/fetch.ts', line: 12, body: 'Retry here too?' }],
})
gh.issueCommentEdit('4204154439', 'Updated: CI is green.')
```

`prDiff` returns the unified diff and throws the classified failure when `gh` cannot produce it.

`createReview` is experimental. It posts a review of kind `COMMENT`. It cannot approve or request
changes. Each inline comment sits on one line of the new side of the diff. It returns the review's
URL.

`issueCommentEdit` is experimental. It takes the comment's numeric REST id, as text. That is the `id` from
`gh api repos/{owner}/{repo}/issues/<n>/comments`. The `Comment.id` that `prView` returns is a
GraphQL node id, which this REST path does not accept. An id that is not all digits throws
`RangeError` before `gh` runs (`AsyncGh` returns a rejected Promise).

## A pull request's activity

`prActivity` (experimental) returns what happened on a pull request as one list, oldest first:
conversation comments, reviews and their inline comments, commits, force pushes, and changes of
state (closed, reopened, merged, ready for review, back to draft, a new base branch).

```ts
const activity = gh.prActivity(9, { since: '2026-11-05T09:00:00Z' })

for (const item of activity?.rows ?? []) {
  if (item.kind === 'review-comment') console.log(item.path, item.line, item.body)
}
```

Each `PrActivityItem` has a `kind`, a GraphQL node `id`, a time in `at` and an `actor`. A bot
actor has `isBot: true`. Narrow on `kind` to read the rest: the text, `editedAt`, `url` and
numeric `restId` of a comment, review or inline comment (a comment's `restId` is what
`issueCommentEdit` takes), a review's `state`, an inline comment's `path`, `line`, and
`replyToId` and `replyToRestId`, a commit's `sha`, the shas of a force push, and the old and new
base branch.

It reads the pull request's GraphQL `timelineItems` and follows every page. The list keeps
GitHub's timeline order, and each review comes right before its inline comments. The timeline
leaves out a review that only replies in an existing thread, so the same call also reads the pull
request's review threads. Such a review, followed by its replies, goes into the list by the
review's time, or by its newest reply's while it is pending. Up to 100 review
threads are read, and up to 100 inline comments per review or thread. When there are more,
`truncated` is `true`. The method returns `null` when there is no such pull request, and throws,
as `graphql` does, when a call fails or a page cannot be read whole.

`since` is an ISO 8601 date and time with a zone. It is sent in UTC, and GitHub filters the
timeline itself, so a poll reads only what is new. GitHub's times are to the second, and it does
not say whether an item at exactly `since` is kept. To poll, pass the newest `at` you have seen and
drop the ids you already have. GitHub does not say that an older comment edited later comes back
either. Read without `since` to see edits. Review threads take no `since`, so a reply read from
them is kept when its own time, or its review's, is at or after `since`. A reply is dated when it was
drafted, which can be before its review was submitted. A `since` that is not a date and time with a zone throws
`RangeError`. `null` and `''` mean no `since`.

## Verbs and parsers, for running calls yourself

The verb table and every parser have no side effects. So code that runs many
calls at once can run them through its own `AsyncCommandRunner` and reuse the
parsing:

```ts
import { issueList } from '@osdlc/typed-gh'

const verb = issueList({ label: 'status:triage', limit: 10 })
const result = await runner.run(verb.argv, { cwd: '/repo', timeoutMs: 5_000 })
const issues = verb.parse(result)
```

A call that takes more than one `gh` run is a `GhSteps`, not a `GhVerb`: it has no `argv`, and
its `steps()` generator yields one verb at a time and takes each answer back. The calls that go
through GitHub's API ([Which gh releases](#which-gh-releases) lists them) are steps, because a
clone is looked up first and some calls read before they write. `isSteps(call)` tells the two
apart, and `GhCall` is either:

```ts
import { isSteps, prDiff, prList, type GhCall } from '@osdlc/typed-gh'

const calls: GhCall<unknown>[] = [prList({ state: 'open' }), prDiff(42)]
calls.map((c) => (isSteps(c) ? 'steps' : c.argv.join(' '))) // ['steps', 'pr diff 42']
```

Running `verb.argv` yourself is only safe for a verb with no `env` or `input`. A call through the
API that names a host sends it as `GH_HOST` (`env`), and `createReview` sends its payload on stdin (`input`). A
runner call that passes only `verb.argv` drops both, with no error. The query goes to github.com,
and the review is never sent. `runVerb` (and `runVerbAsync`, for an `AsyncCommandRunner`) run a
verb or steps the way `Gh` and `AsyncGh` do, with `cwd`, `env`, `input`, `timeoutMs` and the
checked contract applied to each run, and return the parsed value or throw the classified failure:

```ts
import { repoList, runVerbAsync } from '@osdlc/typed-gh'

const repos = await runVerbAsync(repoList('acme', {}, { hostname: 'ghe.example.com' }), runner, {
  cwd: '/repo',
  timeoutMs: 5_000,
})
```

`runVerb` takes a `CommandRunner` and `runVerbAsync` an `AsyncCommandRunner`. A plain
`(binary, argv, opts) => result` function is not a runner; wrap it yourself as
`{ run: (argv, opts) => fn('gh', argv, opts) }`.

`raw(argv)` and `rawChecked(argv)` are `Gh.raw` and `Gh.rawChecked` as verbs, for a call the verb
table does not have. Through `runVerb`, `raw` returns the `CommandResult` whatever the exit code,
and `rawChecked` returns it when `gh` exits 0 with its whole output and throws the classified
failure otherwise. Like the methods, they add no `--repo` and no host.

`raw` and `rawChecked`, as verbs and as methods, run with your environment as it is. Every other
verb runs with `NO_COLOUR_ENV`: `NO_COLOR=1`, with `CLICOLOR_FORCE` and `GH_FORCE_TTY` removed. So
under `CLICOLOR_FORCE` or `GH_FORCE_TTY` a raw call's output can hold escape codes, and
`GH_FORCE_TTY` can send it through `GH_PAGER`. To parse a raw call's output, run it with the same
variables:

```ts
import { spawnRunner, withDefaults } from '@osdlc/command-seam'
import { Gh, NO_COLOUR_ENV } from '@osdlc/typed-gh'

const quiet = withDefaults(spawnRunner('gh', { absolutePathOnly: true }), { env: NO_COLOUR_ENV })
const plain = new Gh('/repo', { runner: quiet })
plain.rawChecked(['pr', 'view', '42', '--json', 'number']).stdout // no escape codes
```

## Keeping a bundle small

A tool that is bundled and makes a few `gh` calls should import the verbs it calls and run them
with `runVerb`, and not construct a `Gh`. A bundler drops a function that nothing imports, but it
cannot drop a method a class never calls. So one `new Gh()` keeps every verb and parser in the
bundle, and the verb path keeps only the verbs you import:

```ts
import { defaultRunnerFactory, prDiff, rawChecked, runVerb } from '@osdlc/typed-gh'

const runner = defaultRunnerFactory('gh')
const opts = { cwd: '/repo' }
const diff = runVerb(prDiff(42), runner, opts)
const files = runVerb(rawChecked(['api', 'repos/{owner}/{repo}/pulls/42/files']), runner, opts)
```

Built with `bun build --minify`, those two calls take 17.0 KB through `runVerb` and 94.3 KB through
`Gh` (7.6 KB of each is command-seam's runner). The verb path gives up `try`, `soft` and the
helpers that make several calls (`prFind`, `openPrFor`, `prViewSettled`): catch the `FailureError`
instead. A tool that already uses many methods loses little by constructing `Gh`. The measurements
and the reasons `Gh` is not split into entry points are in
[docs/planning/decisions/bundle-size.md](docs/planning/decisions/bundle-size.md).

## `AsyncGh`

The awaitable form of `Gh`, with the same methods, for code that runs many calls at once and must
not block the event loop. It has the same three call styles, as Promises. The plain method rejects
with the classified failure. `try` resolves to a `Result<T, GhFailure>`. `soft` resolves `null` for
a failed query. `raw` and `rawChecked` run any `gh` call. Both clients use the same verb table, so
they cannot drift apart. It takes an `AsyncCommandRunner` and defaults to
`spawnRunnerAsync("gh", { absolutePathOnly: true })`.

```ts
import { AsyncGh } from '@osdlc/typed-gh'

const gh = new AsyncGh('/repo')
const prs = await Promise.all(branches.map((b) => gh.openPrFor(b)))
const body = await gh.prBody(42) // string; rejects when gh fails
await gh.editPrBody(42, `${body}\n\nfooter`)
await gh.prComment(42, 'rebased') // the comment's URL, or ''
await gh.prUpdateBranch(42, 'rebase')
```

These methods take `AsyncCallOptions`: `raw`, `rawChecked`, `prList`, `prView`, `prFind`,
`openPrFor`, `prViewSettled`, `prBody`, `prActivity`, `api`, `graphql`, `labelList`, `issueList`,
`issueView`, `repoList`, `repoView` and `searchPrs`. The options are `timeoutMs` and an `AbortSignal` in
`signal`. `timeoutMs` caps each `gh` run. Once the signal aborts, no further `gh` run starts:
a call aborted before it runs, or between two of its runs, rejects with an `aborted` failure.
`api` and `raw` answer with that failure instead, as they answer any failed run.

`api(endpoint, opts)` (on `Gh` and `AsyncGh`) is a REST GET through `gh api`.
A failed call never throws. The result is `{ ok, status, etag, body, message, malformed, stderr, error? }`.
On failure `body` still carries GitHub's error object and `message` its text. `status` is read only when headers were requested (`etag` or `includeHeaders`).
`stderr` is gh's own. `error` holds the runner's message when gh never ran or
was stopped (a missing binary, a timeout).
Pass `etag` for a conditional request (`If-None-Match`. A 304 comes back as
`status: 304, body: null`). Or pass `includeHeaders: true` to read status and ETag
without one. If `gh` prints more than one header block, the last one is read. `{owner}` and
`{repo}` in the endpoint come from the client's repo, or from the clone, whose host the call then
goes to. When the clone cannot be looked up, that failure is the answer.
What it will not send throws `RangeError` before gh runs: an endpoint that starts with `-`,
`paginate` with a non-empty `etag` or `includeHeaders: true`, and, on a client with a repo, an
endpoint holding a placeholder gh would still fill from the clone: `{branch}`, or gh's older
`:owner`, `:repo` and `:branch`. Write the branch into the endpoint.

## Reading every page

`api` with `paginate: true` fetches every page and, when each page is an array, joins them into one
`body`:

```ts
const branches = gh.api('repos/{owner}/{repo}/branches', { paginate: true }).body
```

gh asks for 100 rows a page, the most GitHub gives, when the endpoint names no `per_page`, in
every gh release tested.

Paging needs no recent gh. The calls pass `--paginate` and not `--slurp` (gh 2.48), and the library
reads the pages gh prints one after another, which Debian's and Ubuntu's gh packages do too. When
you run `gh api --paginate` yourself, `parseJsonPages` reads that output:

```ts
const run = gh.raw(['api', '--paginate', 'repos/{owner}/{repo}/branches'])
const whole = run.exitCode === 0 && run.outputIncomplete !== true
const items = whole ? parseJsonPages(run.stdout)?.flat() : undefined
```

It returns one value per response, except that gh 2.45 and later has already joined REST array pages
into one array, so flatten and do not count the values. They cannot join pages whose bodies end in
a newline, so such output does not parse; api.github.com's do not. It is `null` when the output is empty or
does not parse. When a REST call fails after some pages, those versions leave the array unfinished,
so `api` returns `body: null` with `malformed: true`. Older versions print each response whole, and
`body` is then the list of them, the error last.

A gh that lacks a flag, command or `--json` field a call needs fails as kind `exit`, with a message
that says it may be too old.

`graphql` (experimental) runs a query and returns each page's `data`. It throws when the
call failed or any page has `errors` or no `data` (`soft.graphql` is `null`). A partial answer counts as a failure, unless you pass `partial: true` (see [Partial answers](#partial-answers)). `nodesAt` joins
one connection's `nodes` across the pages, and is `null` when any page lacks them.
`fromTarget('owner')` and `fromTarget('repo')` fill a variable from the client's repo, or from the
clone, whose host the query then goes to. A plain string is always sent as written, so a real value of `{owner}` stays
`{owner}`.

```ts
const query = `query($owner: String!, $name: String!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: 100, after: $endCursor) {
      pageInfo { hasNextPage endCursor }
      nodes { number title }
    }
  }
}`
const pages = gh.graphql(
  query,
  { owner: fromTarget('owner'), name: fromTarget('repo') },
  { paginate: true },
)
const prs = nodesAt(pages, ['repository', 'pullRequests'])
```

With `paginate`, the query must take `$endCursor`, select `pageInfo { hasNextPage endCursor }` and
page one connection; without these words it throws `RangeError`. gh follows only that
one, and it finds it by the first `pageInfo` in each answer, which lists fields in the order the
query selects them. So select the paged connection's `pageInfo { hasNextPage endCursor }` before
its `nodes`, as above, and before any other field that holds a connection with a `pageInfo` of its
own. With `nodes { comments(first: 10) { pageInfo { … } } }` first, gh can follow the comments'
cursor instead, and the pages come back wrong with no error. The library does not check the
order: telling which connection a `pageInfo` belongs to needs the whole document parsed, fragments
included. A connection nested in a list must fit in one page: when the last page says any
connection has more, the call fails rather than return a short answer (with `partial: true` it
returns the pages). A cut on an earlier page is not seen. `graphql` refuses a document holding a mutation or subscription with `RangeError`. Send one through `raw`.

### Partial answers

When part of a query fails, GitHub still answers the rest: an aliased pull request that was
deleted is `null` in `data`, and an entry in `errors` names its path. gh prints that response and
exits 1. Pass `partial: true` to read it. Each page comes back as a `GraphqlPage`, its `data` with
its `errors` (each a `GraphqlError` of `message`, `type` and `path`). `errors` is empty for a page
that came back whole.

```ts
const [page] = gh.graphql(
  `query($owner: String!, $name: String!) {
    repository(owner: $owner, name: $name) {
      a: pullRequest(number: 1) { title }
      b: pullRequest(number: 2) { title }
    }
  }`,
  { owner: fromTarget('owner'), name: fromTarget('repo') },
  { partial: true },
)
const missing = page?.errors.map((e) => e.path.join('.')) // ['repository.b'] when #2 is gone
```

It still throws (`soft.graphql` is `null`) when there is no `data` to read: a failed call, a
response with no `data` or `data: null` (a rate limit, a query that does not validate), or output
that does not parse. With `paginate`, gh stops at the first page with errors. When that page still has a next
page, the pages after it were never fetched, so that throws too, rather than return fewer rows.
`nodesAt(pages, path, { partial: true })` joins one connection across partial pages and returns
`PartialNodes`: the `nodes`, where a node GitHub could not resolve is `null`, and every page's
`errors`.

### Stopping early

`paginate` has no page cap: gh follows the connection to its end. To read at most a few pages, or
to carry on past a page with errors (add `partial: true` and read each page's `data`), leave
`paginate` off and pass the cursor yourself:

```ts
const query = `query($endCursor: String) {
  repository(owner: "acme", name: "widgets") {
    pullRequests(first: 100, after: $endCursor) {
      pageInfo { hasNextPage endCursor }
      nodes { number }
    }
  }
}`
interface PageInfo {
  hasNextPage: boolean
  endCursor: string | null
}
type Page = { repository: { pullRequests: { pageInfo: PageInfo } } }
const prs: unknown[] = []
let endCursor: string | null = null
for (let n = 0; n < 3; n += 1) {
  const [data]: unknown[] = gh.graphql(query, { endCursor })
  prs.push(...(nodesAt([data], ['repository', 'pullRequests']) ?? []))
  const info: PageInfo = (data as Page).repository.pullRequests.pageInfo
  if (!info.hasNextPage) break
  endCursor = info.endCursor
}
```

The decision is in
[docs/planning/decisions/graphql-partial-and-page-cap.md](docs/planning/decisions/graphql-partial-and-page-cap.md).

## Which gh releases

Every call is tested with gh 2.4.0, 2.23.0, 2.45.0, 2.46.0 and 2.106.1, the current release, and
gives the same result on each. The test runs the release binaries against a fake GitHub API on
this machine, with the repository named and in a clone of it:

```sh
pnpm --filter @osdlc/typed-gh run test:gh-releases
```

It downloads the releases on its first run, checks each against the SHA-256 written in
`tests/gh-releases/releases.ts`, and keeps them in `$GH_RELEASES_CACHE` (default
`~/.cache/osdlc-typed-gh/gh-releases`). It runs on Linux x64 and arm64, and CI runs it.

The calls do not ask which gh is installed. Where an old gh lacks a command, flag or `--json` field,
the call goes through GitHub's API (`gh api`, which every release has) and reads the answer itself.
These calls do: `prList`, `prView`, `openPrsForBranch` (and so `prFind`, `openPrFor` and
`prViewSettled`), `createPr`, `prMerge`, `prSetDraft`, `prUpdateBranch`, `repoView`,
`repoList`, `labelList`, `createLabel`, `editLabel` and `searchPrs`, besides `api`, `graphql`,
`prActivity`, `prReviewThreads`, `createReview` and `issueCommentEdit`. They follow what current gh
does: `prMerge` of a merged PR, or of one already in the merge queue, does nothing; a PR whose
base needs a merge queue is added to it; a PR the base branch protects, that is behind its base or
that conflicts is refused with gh's message. `prSetDraft` and `prUpdateBranch` do nothing for a PR
already in that state. The other calls run gh's own commands, which are the same on every release
tested. Why, and what was weighed, is in
[docs/planning/decisions/same-calls-on-every-gh.md](docs/planning/decisions/same-calls-on-every-gh.md).

## Repositories and search

```ts
const repos: ListResult<Repository> = gh.repoList('acme', { archived: false, limit: 200 })
const repo: Repository | null = gh.repoView('acme/widgets') // null: no such repository
const hits: ListResult<PrSearchHit> = gh.searchPrs('TICKET-123', { owner: 'acme' })
```

A `Repository` carries `nameWithOwner`, `owner`, `name`, `description`, `defaultBranch`,
`visibility`, `isArchived` and `url`. `owner` and `name` are cut from `nameWithOwner`, so they
come back in GitHub's casing, not as you wrote them: `repoList('ACME')` gives `owner: 'acme'` when
the account is `acme`, and `repoView` works the same way. To build paths that match your own
config, use your own value.

GitHub's issue search has its own field set. A `PrSearchHit` names its `repository`, also in
GitHub's casing, but has no head or base branch, so it is not a `PullRequest`. Its `state` is
upper-cased to match. The query takes GitHub's search syntax and may start with `-`. It is
grouped in parentheses, so an `OR` in it does not reach past the qualifiers `searchPrs` adds.

## Passing your own runner

`Gh` takes a `CommandRunner` from
[`@osdlc/command-seam`](https://github.com/osdlc/osdlc/tree/main/packages/ts/command-seam), so
tests can run offline:

```ts
const signedOut: CommandRunner = {
  run: () => ({ exitCode: 4, stdout: '', stderr: 'To get started with GitHub CLI, please run:  gh auth login' }),
}

new Gh('/repo', { runner: signedOut }).try.prDiff(42) // { ok: false, error: { kind: 'not-authenticated', … } }
```

A runner that answers calls about pull requests has to answer GitHub's API. `fakeGitHub` in
`@osdlc/typed-gh/testing` does (see [Testing](#testing)).

This package re-exports `CommandFailed` and the runner and result types (`CommandRunner`,
`AsyncCommandRunner`, `CommandResult`, `CommandRunOptions`), since they appear in its signatures.
Import the runners themselves, such as `spawnRunner` and `spawnRunnerAsync`, from
`@osdlc/command-seam`. The default runners find `gh` on absolute `PATH` entries only, so a file
named `gh` in the working directory cannot run in its place. Pass `{ absolutePathOnly: true }` when
you build a real runner yourself.

## Testing

`@osdlc/typed-gh/testing` has a fake GitHub and builders for its rows.

`fakeGitHub(data, fallback?)` answers the `gh api` calls the library makes from rows: the pull
requests, labels and repositories you give it. Its `runner` and `asyncRunner` go to `Gh` and
`AsyncGh`. It answers in GitHub's shape, so the real parsing runs, and its writes change its own
copy of the rows: a merge leaves the PR `MERGED`, `createLabel` adds a label. `calls` records each
call with its GraphQL operation (or `METHOD path` for REST) and variables, `writes()` the calls
that change something, and `prs()` and `labels()` the rows as they stand. A call it does not answer
(`gh pr diff`, `gh issue list`, `gh auth status`) goes to `fallback`, or fails.

```ts
import { fakeGitHub, prRow } from '@osdlc/typed-gh/testing'

const github = fakeGitHub({ prs: [prRow({ number: 7, headRefName: 'task/foo', isDraft: true })] })
const client = new Gh('/repo', { runner: github.runner })

client.openPrFor('task/foo')?.number // 7
client.prSetDraft(7, false)
github.prs()[0]?.isDraft // false
github.writes().map((c) => c.operation) // ['PullRequestDraft']
```

The directory is taken for a clone of `data.repo` (`octo-org/hello-world` by default). It is close
to GitHub, not the same: the module's TSDoc lists where it is not.

Each builder returns gh's raw `--json` shape, the one `fakeGitHub` takes and a fake runner of gh's
own commands prints. Its defaults fill every field a parser requires, such
as a pull request's `number`, a repository's `nameWithOwner` and the `headRefName` that
`prList({ head })` filters on. Without them a row is dropped with no error.

- `prRow`, `issueRow`, `repoRow`, `searchPrRow` and `labelRow`: one row of `gh pr`, `gh issue`,
  `gh repo`, `gh search prs` and `gh label` output.
- `checkRunRow`, `statusContextRow`, `commentRow` and `reviewRow`: entries of a pull request's
  `statusCheckRollup`, `comments` and `reviews`.
- `ghResult(payload)`: a `CommandResult` with exit code 0 and the payload as JSON on stdout.
- `fakeGitHub`, with its types `FakeGitHub`, `FakeGitHubData` and `FakeGitHubCall`.
- Row types: `GhPrJson`, `GhIssueJson`, `GhRepoJson`, `GhSearchPrJson`, `GhLabelJson`,
  `GhCheckRunJson`, `GhStatusContextJson`, `GhCommentJson`, `GhReviewJson`, `GhActorJson` and
  `GhCommentAuthorJson`, and `RowOverrides<T>`, what a builder takes.

Each builder takes typed overrides, merged shallowly. Pass a field as `undefined` to leave it out.
A pull request's `url` follows its `number`, and a repository's its `nameWithOwner`. Assert on what
you set: a default value may change in a minor release.

```ts
import { ghResult, issueRow } from '@osdlc/typed-gh/testing'

const runner: CommandRunner = { run: () => ghResult([issueRow({ number: 7 }), issueRow({ number: 8 })]) }

new Gh('/repo', { runner }).issueList().rows.length // 2
```

## API

Everything below is exported from `@osdlc/typed-gh`. The Stability section says which items are
experimental.

### Clients

- `Gh`: the synchronous client, bound to one working directory or one repository, and optionally a
  host. `new Gh(cwd, options?)` or `new Gh({ repo, hostname?, runner? })`.
- `AsyncGh`: the awaitable client, with the same methods.
- `GhOptions` and `AsyncGhOptions`: the runner, `repo` and `hostname` a client is built with.
- `GhRepoOptions` and `AsyncGhRepoOptions`: the same with `repo` required, for a client built
  without a directory.
- `AsyncCallOptions`: `timeoutMs` and `signal`, accepted by the `AsyncGh` methods listed under Async.
- `defaultRunnerFactory` and `RunnerFactory`: how a client makes its default runner for `gh`.
- `runVerb` and `runVerbAsync`, with `RunVerbOptions` and `RunVerbAsyncOptions`: run one verb through
  a runner you own, with its `env`, `input`, timeout and checked contract applied. With the verb
  functions, they are the way to call `gh` without a `Gh`, which keeps a bundle small (see
  "Keeping a bundle small").

Methods on both clients:

- Direct calls: `raw` runs any `gh` call and returns the result. `rawChecked` throws on a failed
  exit. Both keep the caller's colour settings (see `NO_COLOUR_ENV` under Verbs). `at` returns the same client rooted at another directory, `withRepo` the same client
  aimed at another repository, and `withHostname` the same client aimed at another host.
- Pull request queries: `prList`, `prView`, `prFind`, `openPrFor`, `prViewSettled`, `prBody`,
  `prReviewThreads`, `prActivity` and `searchPrs`.
- Pull request changes: `createPr`, `editPr`, `editPrBody`, `prComment`, `prUpdateBranch`,
  `prSetDraft`, `prMerge`, `prDiff` and `createReview`.
- Issue and label queries: `issueList`, `issueView` and `labelList`.
- Repository queries: `repoList` and `repoView`.
- Issue and label changes: `setIssueLabel`, `createLabel`, `editLabel` and `issueCommentEdit`.
- REST and GraphQL: `api` is a GET through `gh api`; a failed call does not throw (failure is `ok: false`); `graphql` is a query and throws on a failed or partial answer, or returns a partial answer as `{ data, errors }` pages with `partial: true`.
- Setup checks: `installed`, `authenticated`, `authStatus` and `ready`.
- `ownerRepo` reads the owner and repository from a remote URL. It starts no process.
- `try` and `soft`: the whole surface again as a `Result<T, GhFailure>`, and the queries again with `null` for a failure. `TriedSync`, `TriedAsync` and `Soft` are their types.

### Failures

- `GhFailure` and `GhFailureKind`: the error of `try`, and its kinds (see "`GhFailure`" above).
- `classifyGhFailure(commandFailed)`: the `GhFailure` for a `CommandFailed`.

### Verbs

A verb is plain data: argv, a `checked` flag, a `readOnly` flag, optional stdin and environment,
and a `parse` function. A call that takes several `gh` runs is a `GhSteps`: a `readOnly` flag and
a `steps()` generator that yields verbs and is given their answers. `runVerb` and both clients run every verb but `raw` and `rawChecked` with
`NO_COLOR=1` set and `CLICOLOR_FORCE` and `GH_FORCE_TTY` removed, so a colour setting in the caller's
environment cannot put escape codes into the JSON or diff they parse. A `raw` call keeps the
caller's environment. `NO_COLOUR_ENV` is those variables, exported so a `raw` caller can set them
too. `readOnly` is true for every query and `prDiff`, and false for every
mutation and for `raw` and `rawChecked`, so a caller that keeps an allowlist of safe calls can check
a verb before running it. Each verb takes an optional `GhTarget` last, except `raw` and
`rawChecked`, which take only argv. Each client method has a verb of the same name, except `at`,
`withRepo`, `withHostname`, `prViewSettled`, `openPrFor`, `prFind`, `authenticated`, `ready` and `ownerRepo`.
`openPrsForBranch` is a verb with no method.

- `GhVerb`: the shape of a verb. `GhSteps`: a call of several `gh` runs, as a generator of verbs.
  `GhCall`: either. `isSteps`: tells them apart. `GhTarget`: the `repo` and `hostname` a verb
  talks to. A target that is not valid throws `RangeError` when the call is built.
- Verb builders: `prList`, `prView`, `prBody`, `openPrsForBranch`, `prReviewThreads`,
  `prActivity`, `prDiff`,
  `createPr`, `editPr`, `editPrBody`, `prComment`, `prUpdateBranch`, `prSetDraft`, `prMerge`,
  `createReview`, `issueList`, `issueView`, `labelList`, `setIssueLabel`, `createLabel`,
  `editLabel`, `issueCommentEdit`, `repoList`, `repoView`, `searchPrs`, `api`, `graphql`,
  `installed` and `authStatus`.
- `raw` and `rawChecked`: any argv as a verb whose value is the `CommandResult`. `raw` returns it
  whatever the exit code; `rawChecked` throws the classified failure unless `gh` exits 0 with its
  whole output. Neither gets `NO_COLOUR_ENV`.
- `NO_COLOUR_ENV`: `{ NO_COLOR: '1', CLICOLOR_FORCE: undefined, GH_FORCE_TTY: undefined }`, the
  environment every verb but `raw` and `rawChecked` runs with. An `undefined` value removes the
  variable.
- `pickPrForBranch`: the first row whose head branch is exactly the one you name. `prList({ head })`
  already filters exactly. This is for rows from elsewhere, such as a `head:` search. It takes plain
  rows or a `ListResult`, so `openPrsForBranch`'s or `prList`'s parsed answer passes straight in.
- `nodesAt`: one connection's nodes, joined across `graphql` pages. With `{ partial: true }`, across
  partial pages, with their errors.
- Field lists: `PR_REF_FIELDS` (enough to identify a PR), `PR_LIST_FIELDS` (for triage),
  `PR_VIEW_FIELDS` (the full set), `PR_FIELDS` (every field a `PullRequest` can carry),
  `REPO_FIELDS` and `SEARCH_PR_FIELDS`. `PR_LIST_FIELDS` and `PR_VIEW_FIELDS` both include
  `headRefOid` and `baseRefOid`. A field not in `PR_FIELDS` throws `RangeError` when the call is
  built.
- Option and result types: `ListResult`, `PrListOptions`, `IssueListOptions`, `RepoListOptions`,
  `SearchPrsOptions`, `CreatePrOptions`, `CreateReviewOptions`, `ReviewComment`,
  `CreateLabelOptions`, `ApiOptions`, `ApiResponse`, `GraphqlOptions`, `GraphqlPartialOptions`,
  `GraphqlPage`, `GraphqlError`, `PartialNodes`, `GraphqlVariable`, `AuthStatus`, `PrMergeMethod`,
  `ReviewThread` and `PrActivityOptions`.

### Parsers

- `parsePullRequest`: reads a `gh --json` payload into a `PullRequest`, or `null`.
- `anyCheckFailed`: true if any check in a list failed.
- `parseJsonPages`: the JSON values `gh api --paginate` printed, or `null`.
- `normalizeAuthorLogin`: drops a `[bot]` suffix or an `app/` prefix from a login.
- `parseOwnerRepo`: reads a remote URL into `{ owner, repo }`, or `null`. It is
  `@osdlc/typed-git`'s `parseRemoteRepo` without the host, so any host's remote reads, not only
  GitHub's. Use `parseRemoteRepo` when you need the host too.
- `ownerRepoSlug`: writes `{ owner, repo }` as `owner/repo`.
- `parsePrUrl`: reads a pull request URL on any GitHub host into its host, owner, repository and
  number, or `null`.
- `parsePrRef`: reads what a person typed to name a pull request into a `PrRef`, or `null`.

### Types

- Model: `PullRequest`, `Review`, `Comment`, `CheckRun`, `Actor`, `Label`, `IssueRow`,
  `Repository`, `PrSearchHit`, and `PrActivityItem` with its `PrActivityKind`.
- Enums: `PullRequestState`, `MergeableState`, `MergeStateStatus`, `ReviewDecision`, `ReviewState`,
  `CheckConclusion` and `RepositoryVisibility`.
- `OwnerRepo`, `PullRequestRef` and `PrRef`: a repository, a pull request in one, and what a person
  typed to name a pull request.

### From the command seam

- `CommandFailed`: re-exported from `@osdlc/command-seam`. A failed call throws a `FailureError` whose `failure.cause` is the `CommandFailed`, which carries the argv and the result.
- `CommandRunner`, `AsyncCommandRunner`, `CommandResult` and `CommandRunOptions`: the runner types
  that appear in signatures.

## The Rust twin

The `typed-gh` crate is this package's Rust twin, for part of its ground. Both run one conformance
suite, `packages/conformance/typed-gh/suite.json` in the repository, of which this package is the
reference: the command lines of `api` and `graphql`, the reading of their answers and of paged output
(`parseJsonPages`), `classifyGhFailure`, the `PullRequest` that `prView` reads, and the branch rule of
`parsePrRef`. The suite's README lists what is in this package only, and where the two differ on
purpose. `pnpm run conformance:write` writes the suite's expected values from this package.

## Stability

The package is at 0.x. Each item is stable or experimental.

- Stable items change only with a minor release, and a breaking change is marked
  **Breaking** in the CHANGELOG.
- Experimental items may change or go in any release. Each has an `@experimental` tag in its
  TSDoc.

The experimental items:

- `issueCommentEdit`, the verb and the method on both clients
- `createReview`, the verb and the method on both clients
- `CreateReviewOptions`
- `ReviewComment`
- `graphql`, the verb and the method on both clients
- `nodesAt`
- `GraphqlOptions` and `GraphqlPartialOptions`
- `GraphqlPage`, `GraphqlError` and `PartialNodes`
- `GraphqlVariable`
- `fromTarget` and `FromTarget`
- `prActivity`, the verb and the method on both clients
- `PrActivityOptions`, `PrActivityItem` and `PrActivityKind`

- `fakeGitHub`, `FakeGitHub`, `FakeGitHubData` and `FakeGitHubCall` in `@osdlc/typed-gh/testing`

Every other export and method is stable, `prDiff` included. So is the rest of
`@osdlc/typed-gh/testing`: its builders and their row types. Their default values may change in
any minor release.

## Platforms

Supported platforms are listed under [Install](#install). CI runs the tests on macOS and Linux. The package builds `gh` argv as arrays and starts `gh` with no
shell, so nothing in it is specific to one shell.

## What is not here

- Closing a PR and deleting a branch. `prMerge` merges and leaves the branch alone. Closing and
  deleting belong in the caller's own code, which keeps its own record of what it did.
- A full REST or GraphQL client. `api()` is a GET and `graphql()` a query. Anything else goes
  through `raw(["api", …])`.
- Anything that reads a token.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
