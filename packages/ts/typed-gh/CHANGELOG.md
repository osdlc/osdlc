# @osdlc/typed-gh

## [Unreleased]

## [0.23.0] - 2026-12-28

### Added

- eb4286e: `closedAt` on `PullRequest`. `prView` and `prList` read it when `fields` asks for it. It is in `PR_FIELDS` and in no default list.

### Changed

- 420b482: **Breaking:** a client in a clone sends every call about the clone's repository to the clone's host, and the package and its Rust twin agree on more edge cases.

  - On a client that names no `repo` and no `hostname`, `prActivity`, `prReviewThreads`, `createReview`, `issueCommentEdit`, `api` with a placeholder in its endpoint and `graphql` with a `fromTarget` variable first ask gh which repository and host the clone is (`gh repo view --json nameWithOwner,url`), as the other calls do. They went to gh's default host, the wrong one in a clone of a GitHub Enterprise repository. Each is one more `gh` run: name `repo` to save it. A test fake that answers these calls must answer that one too, as `fakeGitHub` does, or name `repo`. The verb functions, and a call that names nothing of the clone such as `api('user')`, are unchanged.
  - `graphql` with `paginate` throws `RangeError` for a query without `pageInfo`, `hasNextPage` or `endCursor`, which gh would read one page of. Without `partial`, it fails when the last page says any connection has a next page, a nested one included.
  - `classifyGhFailure`, and the check for a thing that does not exist, read gh's stderr and not its stdout, which can hold what people wrote. Exit code 4, gh's own for a missing sign-in, is `not-authenticated`. `HTTP 404` and `Could not resolve to a …` are read in any case.
  - `errors` in a GraphQL answer that is neither a list nor `null` fails the call, as does `data` that is a list.
  - A `repo` of `o/.` or `o/..` throws `RangeError`. Surrounding space and one trailing `.git` are dropped, where space threw and `.git` was kept.
  - `headRepositoryOwner` is `null`, not `''`, for an owner with no login.
  - `PullRequest`, and `GhPrJson` in `./testing`, have a new field, `closedAt`: code that builds one whole must set it.
  - `parseJsonPages` takes only JSON's own white space around a page. It took any, such as a no-break space.

## [0.22.2] - 2026-12-25

### Changed

- afabff0: The package and the Rust `typed-gh` crate now run one conformance suite,
  `packages/conformance/typed-gh/suite.json`, of which this package is the
  reference: the command lines of `api` and `graphql`, the reading of their
  answers and of paged output, `classifyGhFailure`, the `PullRequest` that
  `prView` reads, and the branch rule of `parsePrRef`. The README's "The Rust
  twin" section says where to find it. No behaviour changed.
- f80160e: `graphql` also refuses a mutation or subscription that stands after a block string holding `\"""`, or on the line after a comment ended by a carriage return alone. A document with a string left open, which GitHub refuses, is refused if it holds either word anywhere.
- cc8f4b6: "API rate limit already exceeded", GitHub's words once the limit is spent, is a `rate-limited` failure. Over GraphQL it was `exit`, and with a 403 `not-authenticated`, whose hint is to sign in.
- Updated dependencies:
  - @osdlc/command-seam@0.16.3
  - @osdlc/typed-git@0.25.3

## [0.22.1] - 2026-12-23

### Changed

- 087f9e5: Fixes, and corrections to the README, SECURITY.md and TSDoc.

  - `issueView` returns `null` for an issue that does not exist, as documented. It threw a `not-found` failure, because gh says "Could not resolve to an issue or pull request".
  - `setIssueLabel` and `issueList({ label })` pass a label name that holds a comma or a quote to gh as one label. A comma split it into two labels, and a quote made gh refuse the call.
  - `prFind` finds a branch's open pull request when more than 20 newer closed or merged ones share the branch.
  - `prViewSettled` with a `fields` list waits only for `mergeable` and `mergeStateStatus`, and only for the ones in the list. It waited out every attempt for one that was not.
  - `prActivity` puts a review that only replies in existing threads before all its replies, at the time it was submitted. With `since`, it keeps a reply that was drafted before `since` and submitted after.
  - `prReviewThreads` fails as `unreadable`, and is `null` through `soft`, when GitHub sends a null thread or thread list. It threw a `TypeError`.
  - Every method, with `try` and `soft` too, rethrows an error a runner threw as it is when the error's properties cannot be read, such as a revoked proxy. The error from reading it took its place.
  - `./testing`: a pull request that `fakeGitHub`'s `createPr` adds no longer takes its review decision, merge state, author and fork owner from the newest row, and a head given as `owner:branch` is a fork's branch.
- Updated dependencies:
  - @osdlc/command-seam@0.16.1
  - @osdlc/result@0.1.1
  - @osdlc/typed-git@0.25.1

## 0.22.0

### Minor Changes

- 176da96: Every call now works with gh 2.4.0 and later, and gives the same result on
  every release: a test runs gh 2.4.0, 2.23.0, 2.45.0, 2.46.0 and 2.106.1 against
  a fake GitHub API (`pnpm --filter @osdlc/typed-gh run test:gh-releases`), and CI
  runs it. Where an old gh lacks a command, flag or `--json` field, the call goes
  through `gh api` instead of probing gh's version. `prList`, `prView`,
  `openPrsForBranch`, `createPr`, `prMerge`, `prSetDraft`, `prUpdateBranch`,
  `repoView`, `repoList`, `labelList`, `createLabel`, `editLabel` and `searchPrs`
  do so. The README's "Which gh releases" section has the details.
  
  **Breaking:**
  
  - Those thirteen verb functions return a `GhSteps`, not a `GhVerb`: a
    generator of runs with no `argv`. Run one with `runVerb`, `runVerbAsync` or a
    client. `isSteps(call)` tells the two apart, and `GhCall` is either. The list
    verbs' value types lose `| null`.
  - A client that names no `repo` asks gh which repository the clone is
    (`gh repo view --json nameWithOwner,url`) before each of those calls: one
    more `gh` run. The host comes from the clone's URL.
  - A call through `gh api` sends the target's host in `GH_HOST`, not
    `--hostname`, which refuses a host with a port in every gh release. That
    covers `api`, `graphql`, `prActivity`, `prReviewThreads`, `createReview` and
    `issueCommentEdit` too: their `argv` no longer holds `--hostname`, and their
    `env` holds `GH_HOST`. A runner that drops `env` sends them to gh's default
    host.
  - `prList`, `prView` and `openPrsForBranch` throw `RangeError` for a field
    `PullRequest` does not read, and `searchPrs` for one `PrSearchHit` does not;
    gh used to refuse it when the call ran.
  - `prMerge` follows current gh on every release: a PR already merged, or
    already in the merge queue, is left alone; a PR whose base needs a merge
    queue is added to it; a PR the base protects, that is behind or that
    conflicts is refused with gh's message. `prSetDraft` and `prUpdateBranch` do
    nothing for a PR already in that state.
  - `editLabel` with neither a color nor a description throws `RangeError`.
    `createLabel` and `editLabel` take a color with or without `#`.
  - `searchPrs` and `prList({ headPrefix })` group your query in parentheses, so
    an `OR` in it does not reach past the qualifiers they add.
  - A bot author read from GraphQL is a bot by its `__typename`, so `isBot` is
    right on every release.
  
  New: `baseRefOid` is in `prView`'s and `prList`'s default fields, on every gh.
  `PR_FIELDS` lists the fields `PullRequest` reads. `@osdlc/typed-gh/testing`
  adds `fakeGitHub` (experimental), a fake GitHub API whose runners answer the
  library's `gh api` calls, so a test of a tool built on the library need not
  write GraphQL answers. A test fake that answered `gh pr list`, `gh pr view`,
  `gh repo view`, `gh label` or `gh search prs` for these calls must answer
  their `gh api` calls instead, or use `fakeGitHub`.
  
  Fixed: `prList` with `head` or `headPrefix` through search filters the rows on
  the head branch as it reads them, and reads on until `limit` rows pass, so
  newer PRs from other branches that search's `head:` also matched no longer hide
  a matching one. `runVerbAsync` starts no `gh` run once its signal has aborted:
  a call aborted before it runs, or between two of its runs, rejects with an
  `aborted` failure, and a probe such as `api` answers with it.
- 725a2fe: **Breaking:** On a client that names a repo, `api` throws `RangeError` for an endpoint that holds a placeholder gh would fill from the clone: `{branch}`, or gh's older `:owner`, `:repo` and `:branch`. gh filled them from the working directory's checkout, which can be another repository than the one the client names. Write the branch into the endpoint. A client without a repo is unchanged: gh still fills every placeholder from the clone.

### Patch Changes

- 60fdac3: Documentation only. `graphql` with `paginate`: select the paged connection's
  `pageInfo { hasNextPage endCursor }` before its `nodes` and before any other
  connection's `pageInfo`, because gh pages by the first `pageInfo` in each
  answer. With another one first, gh can follow its cursor and the pages come
  back wrong with no error. The library does not check the order. `api` with
  `paginate` reads 100 rows a page: gh asks for that when the endpoint names no
  `per_page`. The README shows `prView` reading only the merge state (`mergeable`,
  `mergeStateStatus`, `reviewDecision`, `mergedAt`), which it reads through
  `gh api graphql` on every gh release from 2.4.0.

## 0.21.1

### Patch Changes

- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
  - @osdlc/typed-git@0.25.0

## 0.21.0

### Minor Changes

- 9e23391: `api` and `graphql` with `paginate` no longer pass `--slurp`, so they work with gh
  older than 2.48, such as Debian's and Ubuntu's packages. New: `parseJsonPages`
  reads what `gh api --paginate` prints. A gh that lacks a flag, command or
  `--json` field now fails with a message that says it may be too old. Results are
  unchanged, with one exception: under gh 2.45 and later, a paginated REST call
  that fails after some pages returns `body: null` with `malformed: true`. A test
  fake that printed the `--slurp` shape, one array of pages, must print the pages
  one after another.

## 0.20.2

### Patch Changes

- Updated dependencies [fba8690]
  - @osdlc/typed-git@0.24.0

## 0.20.1

### Patch Changes

- Updated dependencies [9c11a22]
- Updated dependencies [e4fd2d8]
- Updated dependencies [7d512a5]
- Updated dependencies [5561c33]
- Updated dependencies [bfb3e24]
- Updated dependencies [d232f10]
  - @osdlc/command-seam@0.16.0
  - @osdlc/typed-git@0.23.0

## 0.20.0

### Minor Changes

- 93bba46: **Breaking:** `PR_LIST_FIELDS` and `PR_VIEW_FIELDS` no longer request `baseRefOid`, so default `prList`, `prView`, `prFind` and `prViewSettled` calls work again on gh older than v2.63.0, the first release that knows the field (an older gh fails the whole call with "Unknown JSON field"). `PullRequest.baseRefOid` is `null` unless you ask for it: pass `fields: [...PR_VIEW_FIELDS, 'baseRefOid']`. `baseRefOid` stays a required key on `PullRequest`, as it has been since 0.19.0, so code that builds a `PullRequest` by hand (a test fixture, say) sets it, usually to `null`, as it does `headRepositoryOwner`.
  
  `NO_COLOUR_ENV` is exported. `raw` and `rawChecked`, as verbs and as `Gh` and `AsyncGh` methods, keep the caller's colour settings, and their docs now say so; a caller that parses their output can run them with `withDefaults(runner, { env: NO_COLOUR_ENV })`. The colour change in 0.19.0 covers `runVerbAsync` too, as well as `runVerb`, `Gh` and `AsyncGh`.

### Patch Changes

- Updated dependencies [ebdb5ad]
  - @osdlc/typed-git@0.22.0

## 0.19.2

### Patch Changes

- Updated dependencies [3f84b08]
  - @osdlc/typed-git@0.21.0

## 0.19.1

### Patch Changes

- Updated dependencies [1ba6088]
  - @osdlc/typed-git@0.20.0

## 0.19.0

### Minor Changes

- f8b19a9: `PullRequest` has `baseRefOid` (the base commit sha, `null` when not requested), and `PR_LIST_FIELDS` and `PR_VIEW_FIELDS` request it. `runVerb`, `Gh` and `AsyncGh` now set `NO_COLOR=1` and remove `CLICOLOR_FORCE` and `GH_FORCE_TTY` on every verb except `raw` and `rawChecked`, so a forced-colour environment cannot break the JSON and diff they parse. A verb's own `env` (`GH_HOST`) is kept. New `GhVerb` field `leaveColour`, true for `raw` and `rawChecked`.
- 976bbee: `PullRequest.headRepositoryOwner`: the login of the head repository's owner when the listing asks for `headRepositoryOwner`, so a parent's listing can pick out the pull requests opened from one fork. Null when not asked for. The field is required on the type, so code that builds a `PullRequest` by hand (a test fixture, say) sets it, usually to `null`.
- 2fd3d61: Add `withHostname(hostname)` to `Gh` and `AsyncGh`: the same client (runner, directory and repo) aimed at another host, as `withRepo` does for the repository.

### Patch Changes

- Updated dependencies [6d37030]
- Updated dependencies [c8470d6]
- Updated dependencies [0ce8abc]
- Updated dependencies [9c0f5ae]
  - @osdlc/command-seam@0.15.1
  - @osdlc/typed-git@0.19.0

## 0.18.2

### Patch Changes

- Updated dependencies [b0ff1b3]
- Updated dependencies [cb56f16]
  - @osdlc/typed-git@0.18.0

## 0.18.1

### Patch Changes

- Updated dependencies [6236a97]
  - @osdlc/typed-git@0.17.0

## 0.18.0

### Minor Changes

- 621069f: `prActivity` (experimental): a pull request's comments, reviews and their inline comments, commits, force pushes and changes of state as one list in timeline order, through GraphQL `timelineItems`, with every page read, and replies GitHub leaves out of the timeline read from the review threads. Pass `since` (an ISO 8601 date and time) to read only what GitHub dates from then on. It is a verb, a method on `Gh` and `AsyncGh`, and has a `soft` form. It returns `null` for a pull request that does not exist, and `truncated: true` when a review or thread has more than 100 inline comments or the pull request has more than 100 review threads. New types: `PrActivityItem`, `PrActivityKind` and `PrActivityOptions`.

### Patch Changes

- Updated dependencies [cde222c]
  - @osdlc/typed-git@0.16.0

## 0.17.2

### Patch Changes

- Updated dependencies [912296d]
  - @osdlc/typed-git@0.15.0

## 0.17.1

### Patch Changes

- Updated dependencies [e1a5941]
- Updated dependencies [cb8eafc]
  - @osdlc/command-seam@0.15.0
  - @osdlc/typed-git@0.14.0

## 0.17.0

### Minor Changes

- 61b12ce: `graphql` (experimental) reads a partial answer with `{ partial: true }`. Each page comes back as a `GraphqlPage`, its `data` with its `errors` (`GraphqlError`: `message`, `type`, `path`), so a batch of aliased lookups keeps the ones that worked when one is gone. gh exits 1 for such a response; the partial form reads it as the answer on the plain method, `try` and `soft`. It still fails when there is no `data` to read, when gh failed for another reason, or when `paginate` stopped at a page with errors that has a next page. `nodesAt(pages, path, { partial: true })` joins one connection across partial pages and returns `PartialNodes`: the nodes and every page's errors. Without `partial`, nothing changes. There is no page cap: `paginate` follows every page, and a caller that needs to stop early pages with `$endCursor` itself, as the README shows. The `try` and `soft` types now keep both overloads of an overloaded method.

## 0.16.1

### Patch Changes

- Updated dependencies [25ccd9e]
  - @osdlc/typed-git@0.13.0

## 0.16.0

### Minor Changes

- 51efdb6: `raw(argv)` and `rawChecked(argv)` are new verbs: `Gh.raw` and `Gh.rawChecked` as functions, so a tool can make a call the verb table lacks without constructing a `Gh`. Through `runVerb`, `raw` returns the `CommandResult` whatever the exit code, and `rawChecked` returns it when `gh` exits 0 with its whole output and throws the classified `GhFailure` otherwise. Neither is `readOnly`. Both clients' `raw` and `rawChecked` methods now run these verbs. The one visible change is that `AsyncGh.raw` rejects, rather than throwing at the call site, when a runner throws synchronously, as `rawChecked` already did.
  
  The README has a new section, "Keeping a bundle small": a bundled tool that makes a few calls should import the verbs it calls and run them with `runVerb`, because a bundler cannot drop a class's unused methods. For a diff and one raw checked call, that is 14.4 KB against 68.0 KB through `Gh` (`bun build --minify`). The decision and the measurements are in `docs/planning/decisions/bundle-size.md`.

## 0.15.0

### Minor Changes

- 4f764b7: `graphql` (experimental): fill the target's owner or repo name with the new `fromTarget('owner')` / `fromTarget('repo')` markers. **Breaking for `graphql` callers:** a plain string variable is now always sent as written, so a real value of `{owner}` or `{repo}` (a branch name, say) is no longer replaced. Change `{ owner: '{owner}', name: '{repo}' }` to `{ owner: fromTarget('owner'), name: fromTarget('repo') }`. REST endpoints keep the `{owner}/{repo}` path template, which mirrors gh's own syntax.

## 0.14.1

### Patch Changes

- Updated dependencies [e0aaba5]
  - @osdlc/typed-git@0.12.0

## 0.14.0

### Minor Changes

- c58f58b: `pickPrForBranch` takes the `ListResult` that `openPrsForBranch` and `prList` return, as well as plain rows, so `pickPrForBranch(verb.parse(result), branch)` works without a `.rows` unwrap. It also accepts a readonly array.

## 0.13.0

### Minor Changes

- 5598ee8: Author logins also drop the `app/` prefix that gh's `--json` export puts on a bot author (`{"is_bot":true,"login":"app/osdlc-release"}`). So `prList`/`prView`, REST (`osdlc-release[bot]`) and GraphQL (`osdlc-release`) all give the same `login`, and the prefix marks the author as a bot. `normalizeAuthorLogin` strips it too. **Breaking:** a caller that matched `app/<name>` on `author.login` now sees `<name>`. To filter by a bot with `prList({ author })`, pass `app/<login>` or `<login>[bot]`: gh's `--author` does not match the bare form.
- 50a340a: `Gh` and `AsyncGh` take a second constructor form, `new Gh({ repo, hostname?, runner? })`, for a client that names a repository and needs no directory. `repo` is required in that form: `new Gh({})` does not typecheck and throws `TypeError`, so clone-relative use still names its directory. Each call runs in `process.cwd()`, read when the call is made. `cwd` is now a getter that returns that directory, still typed `readonly string`. `at(cwd)` on such a client gives one rooted at `cwd`, and `withRepo` keeps the form. `new Gh(cwd, options?)` is unchanged. New types `GhRepoOptions` and `AsyncGhRepoOptions` are `GhOptions` and `AsyncGhOptions` with `repo` required.
  
  `gh.cwd` is now a getter on the prototype rather than an own field. Reading it is unchanged. `{ ...gh }`, `Object.keys(gh)` and `JSON.stringify(gh)` no longer include it, and a subclass cannot redeclare it as a field. On a client built from `repo` alone, `raw`, `rawChecked` and an `api` endpoint's `{branch}` still read `process.cwd()`, as documented.
  
  Fixed: `repoView` treats `hostname: ''` as no host, as every other verb does. Before, it sent `/owner/name`.
- 65740a9: `prList({ headPrefix })` lists every pull request whose head branch starts with a prefix such as `task/`. It sends a `head:<prefix>` search term, groups any `search` after it in parentheses so an `OR` there cannot escape the prefix, asks for `headRefName`, and filters the rows with `startsWith`. Callers no longer write that filter themselves. Because it goes through GitHub search, which returns at most 1000 results, a `limit` over 999 throws `RangeError`. It also throws when combined with `head`, and for an empty prefix or one holding whitespace, `"`, `(` or `)`.

## 0.12.1

### Patch Changes

- Updated dependencies [82d9841]
- Updated dependencies [ebe0e0d]
  - @osdlc/typed-git@0.11.0

## 0.12.0

### Minor Changes

- a4ca07d: New `@osdlc/typed-gh/testing` entry point with builders for faking `gh` in tests. `prRow`, `issueRow`, `repoRow`, `searchPrRow`, `labelRow`, `checkRunRow`, `statusContextRow`, `commentRow` and `reviewRow` return gh's raw `--json` rows, with defaults that fill every field the parsers require (a pull request's `number`, a repository's `nameWithOwner`, the `headRefName` that `prList({ head })` filters on), and take typed overrides merged shallowly. `ghResult(payload)` wraps rows in a successful `CommandResult` for a fake runner. The main entry point does not import it.
  
  Fixed: `searchPrs` reads gh's zero time (`0001-01-01T00:00:00Z`), which gh prints for a hit that isn't closed, as `closedAt: null`. Before, an open hit had a year-0001 close date.

## 0.11.1

### Patch Changes

- 272da7a: A list that goes through GitHub search reports `truncated: true` when 1000 rows come back. Search returns at most 1000 results whatever the `limit`, so before, a `limit` of 1000 or more read as complete (`truncated: false`) while more matched. gh uses search for `searchPrs`, for `prList` with a non-empty `search` or an `author`, and for `issueList` with a `label`. A list that does not search is unchanged. `searchPrs` now asks gh for at most 1000 rows: a `limit` of 1000 or more used to fail, because gh refuses a larger search limit.

## 0.11.0

### Minor Changes

- da5e6a3: `parseOwnerRepo` is now `@osdlc/typed-git`'s `parseRemoteRepo` without the host. Behaviour change: a remote that `parseGitUrl` recognises but names no owner and repository for is read host-agnostically (`host/owner/repo`) instead of answering null; every other remote reads as before.
  `settle`, `runCheckedGh`, `runCheckedGhAsync`, `gh.try`, `gh.soft`, `classifyGhFailure` and the leading-dash guard now use `@osdlc/command-seam`'s `runFailed`, `tryMethods`, `methodFacade`, `classifyFailed` and `notAnOption`, with no change a caller sees: the same failures, and the same `RangeError` and message for an argument that starts with `-`. `repoView` and every `--repo` verb build `[host/]owner/name` through one helper.

### Patch Changes

- Updated dependencies [da5e6a3]
- Updated dependencies [da5e6a3]
  - @osdlc/command-seam@0.14.0
  - @osdlc/typed-git@0.10.0

## 0.10.0

### Minor Changes

- b835ae4: Behaviour change: output that the runner cut short (`outputIncomplete`, at the output cap or a timeout) now fails as `CommandFailed` for every verb but a probe, and in `runCheckedGh`/`runCheckedGhAsync`, instead of being parsed as whole. Behaviour change: every `AsyncGh` method that builds a verb now rejects its Promise on a bad argument (a verb's `RangeError`) instead of throwing at the call site.
  `parseOwnerRepo` now reads a GitHub Enterprise remote (a host `parseGitUrl` does not know) through `parseRemoteUrl` instead of answering null. `graphql` refuses a document holding a mutation or subscription anywhere (after a fragment, a leading `,`, or a second operation), and a variable named `query` or `operationName`. `prView` passes a scheme-less PR URL (`github.com/o/r/pull/7`) to gh with `https://`, so gh no longer takes it for a branch name. `repoView` treats a hostname of `''` as not set. `createLabel` and `editLabel` refuse a name that starts with `-`. `openPrFor` takes `timeoutMs`.

### Patch Changes

- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [fdef74f]
  - @osdlc/command-seam@0.13.0
  - @osdlc/typed-git@0.9.0

## 0.9.6

### Patch Changes

- 3d6d087: Document that a `Repository`'s `owner` and `name`, and a `PrSearchHit`'s `repository`, come back in GitHub's casing, not as the caller wrote them. The `Repository` and `PrSearchHit` type docs, the `repoList` and `repoView` doc comments and the README say so.
- f013f38: The default runners now find `git` and `gh` on absolute `PATH` entries only, and spawn the absolute path found. Before, a bare `git` or `gh` was spawned by name with the child's `cwd` set to the checkout, so a file of that name in the checkout could run in place of the real binary: on Windows, where a bare name is searched in `cwd` first, and on every platform through a relative or empty `PATH` entry. A binary that is not found on an absolute entry fails as a missing binary (`not-installed`). typed-gh's `defaultRunnerFactory` does the same lookup. An injected runner is unchanged.
- Updated dependencies [f013f38]
- Updated dependencies [f013f38]
  - @osdlc/command-seam@0.12.1
  - @osdlc/typed-git@0.8.2

## 0.9.5

### Patch Changes

- Updated dependencies [9616994]
- Updated dependencies [d243a32]
- Updated dependencies [d243a32]
- Updated dependencies [9616994]
  - @osdlc/command-seam@0.12.0
  - @osdlc/typed-git@0.8.1

## 0.9.4

### Patch Changes

- Updated dependencies [1a44195]
  - @osdlc/typed-git@0.8.0

## 0.9.3

### Patch Changes

- Updated dependencies [0cf31de]
  - @osdlc/command-seam@0.11.0
  - @osdlc/typed-git@0.7.2

## 0.9.2

### Patch Changes

- Updated dependencies [910deca]
  - @osdlc/command-seam@0.10.0
  - @osdlc/typed-git@0.7.1

## 0.9.1

### Patch Changes

- 96385dc: An empty `hostname` now means no host, the same as leaving it out. It used to throw `RangeError`, so a caller that reads the host from its own config had to write `hostname: value || undefined`. Passing `hostname: 'github.com'` is unchanged: it still reaches gh as given, because naming github.com explicitly keeps a call there when `GH_HOST` or gh's default host points at another host. The README now says so.

## 0.9.0

### Minor Changes

- cc2abe4: `api` now keeps GitHub's error body when a request fails. `body` is parsed even when gh exits with an error, and a new `message` field holds `body.message`. `ApiResponse` gains this `message` field as required. `malformed` is now also set when a failed call prints something that is not JSON. The docs now say that `status` is only filled in when headers were requested.

### Patch Changes

- 72f5049: `prList` always requests the `number` field. Before, a `fields` list without `number` returned no rows.
- Updated dependencies [b5aac07]
- Updated dependencies [41ef520]
  - @osdlc/typed-git@0.7.0

## 0.8.0

### Minor Changes

- ae400e5: Added `runVerb` and `runVerbAsync`, with `RunVerbOptions` and `RunVerbAsyncOptions`. They run one verb through a runner the caller owns and apply what the verb carries: `env` (the target host, as `GH_HOST`, for `repoList` and `searchPrs`), `input` (the payload `createReview` sends on stdin), `timeoutMs` and the checked contract. Running `verb.parse(await run(verb.argv))` yourself dropped `env` and `input` without an error. `Gh` and `AsyncGh` now call them, so there is one copy of that logic.

## 0.7.0

### Minor Changes

- d9b0f77: **Breaking:** the plain door throws the classified failure. A failed `gh` (a mutation, `prDiff`, `rawChecked`, a query) now throws a `FailureError` whose `failure` is the `GhFailure` and whose `failure.cause` is the `CommandFailed`, where it threw the `CommandFailed` itself. The bare `CommandFailed` only had command-seam's generic `exit` kind, so a signed-out `gh` during a write exited 1 from `runMain` instead of 23. Read `error.failure.argv` and `error.failure.cause.result` where you read `error.argv` and `error.result`.
  
  **Breaking:** the single-thing queries no longer treat every `Could not resolve to a …` as absence. `prView` answers `null` only for a missing pull request, `issueView` only for a missing issue and `repoView` only for a missing repository; a mistyped `--repo` is now a `not-found` failure, and a bare `HTTP 404` is a failure. The absence test reads stderr and stdout, as the classifier does.
  
  An `HTTP 403` is now `not-authenticated` (SAML, a missing scope), the same as Forgejo's 401 and 403, unless the text says it is a rate limit, which stays `rate-limited`. The `try` and `soft` doors recognise a thrown failure by shape, so two installed copies of `@osdlc/command-seam` or `@osdlc/result` agree.
- d9b0f77: `Gh` and `AsyncGh` get `typed-git`'s three doors. **Breaking:** a query no longer answers `null` for a failure. The plain method returns its value or throws `CommandFailed` (a `FailureError` carrying a `GhFailure` of kind `unreadable` when `gh` exited 0 but its output could not be read). A query for one thing (`prView`, `issueView`, `repoView`, and `prFind`, `openPrFor`, `prViewSettled` over them) still answers `null` when GitHub says there is no such thing. `prList`, `prBody`, `graphql`, `labelList`, `issueList`, `repoList`, `searchPrs` and `prReviewThreads` now return a non-null value and throw. `installed`, `authenticated`, `authStatus`, `ready` and `api` are unchanged: their failure is part of their value.
  
  New: `gh.try.*` returns `Result<T, GhFailure>` from `@osdlc/result`; `gh.soft.*` returns `null` for a failed query, which is the old query behaviour, now opt-in (`TriedSync`, `TriedAsync`, `Soft`). `GhFailure` carries a `kind`, a one-line `message`, a `hint` for a person, `detail`, `argv`, `exitCode` and the `CommandFailed` as `cause`. `GhFailureKind` is every `@osdlc/command-seam` kind plus `not-authenticated`, `network`, `not-found`, `rate-limited` and `unreadable`, read from `gh`'s stderr. `classifyGhFailure(commandFailed)` is exported. `@osdlc/result` is now a dependency.

### Patch Changes

- fb712e0: Ship the compiled `dist/` only. The `bun` export condition and the TypeScript source are no longer in the package, so Bun, Node and every bundler load the same compiled ESM and `.d.ts` files. Bun still works through the compiled `dist/`.
- fb712e0: Make every package follow the same conventions. The published manifests and READMEs change; the runtime code and the `dist/` files do not.
  
  - `author` is `sksizer` in every manifest (`@osdlc/typed-gh` had none).
  - `engines.node` is no wider than any dependency's. `@osdlc/typed-gh` and `@osdlc/code-host` now declare `^22.22.2 || ^24.15.0 || >=26.0.0`, the range of `@osdlc/typed-git` and its dependency `hosted-git-info`. `@osdlc/cli-tool` and `@osdlc/trust-repo` declare `>=22`, not `>=22.18`: a `dist/` install needs no TypeScript stripping.
  - `@osdlc/tsconfig` and `@osdlc/prettier-config` are ESM with `sideEffects: false`, and ship SECURITY.md and CONTRIBUTING.md. `@osdlc/prettier-config` has an `exports` map (`.` is `index.json`) in place of `main`.
  - Every README has `## Install` and `## Licence` sections, and every CHANGELOG starts `# @osdlc/<name>`.
  - `@osdlc/color` and `@osdlc/markdown-contract` no longer set a coverage threshold.
  - `@osdlc/yaml-splice` reaches its WebAssembly glue through a `#wasm` entry in `imports`. The shipped `dist/` files are the same.
- Updated dependencies [d9b0f77]
- Updated dependencies [d9b0f77]
- Updated dependencies [fb712e0]
- Updated dependencies [fb712e0]
- Updated dependencies [d9b0f77]
- Updated dependencies [d9b0f77]
- Updated dependencies [d9b0f77]
- Updated dependencies [d9b0f77]
  - @osdlc/command-seam@0.9.0
  - @osdlc/typed-git@0.6.0
  - @osdlc/result@0.1.0

## 0.6.0

### Minor Changes

- d558059: Reach a repository without a clone, find a pull request from what a person typed, read every page of a list, and list repositories and search pull requests. Some changes break callers of 0.5. They are marked `Breaking:`.
  
  - `Gh` and `AsyncGh` take optional `repo` (`owner/name`) and `hostname` options, and `withRepo(repo)` returns the same client aimed at another repository. The target goes into each call's argv: `--repo host/owner/name` on `pr`, `issue` and `label` calls, `--hostname` and a filled `{owner}/{repo}` on `api` calls, and `--hostname` on `authStatus`. Every verb builder takes an optional `GhTarget` as its last argument. An invalid `repo` or `hostname` throws `RangeError`.
  - `hostname` is any GitHub host: `github.com`, GitHub Enterprise Server, or a `<tenant>.ghe.com` host.
  - Breaking: `parsePrUrl` accepts any GitHub host and returns `hostname` in its `PullRequestRef`. Before, it returned null for a host other than `github.com`.
  - `prView` takes a number, a branch or a URL. A URL is passed without the client's target. A string that starts with `-` throws `RangeError`.
  - `prFind(input)` returns the one PR that `input` names, and `parsePrRef(input)` reads it without running `gh`: `42`, `#42`, `owner/name#42`, a URL, or a branch name. Bare digits are a number first and then a branch. A branch gives its open PR, else its newest closed or merged one.
  - Breaking: `prList({ head })` matches the head branch exactly, through `gh pr list --head`. Before, it passed `--search head:<branch>`, which matched by prefix.
  - Breaking: `prList`, `issueList` and `labelList` return `{ rows, truncated } | null` instead of an array or null. Each asks `gh` for one row more than `limit`, and `truncated` is true when it came back. A `limit` that is not a positive integer throws `RangeError`. `openPrsForBranch` returns the same shape. The new `ListResult` type names it.
  - `api` takes `paginate: true` to fetch every page; pages of arrays are joined into one `body`. With `etag` or `includeHeaders` it throws `RangeError`. An endpoint that starts with `-` throws `RangeError`.
  - `graphql(query, variables, { paginate })` runs a GraphQL query and returns each page's `data`, or null when the call failed or any page has `errors` or no `data`. It refuses a mutation. `nodesAt(pages, path)` joins one connection's nodes across pages. Both are experimental, with `GraphqlOptions` and `GraphqlVariable`.
  - Every `GhVerb` carries `readOnly`: true for every query and `prDiff`, false for every mutation. `GhVerb` also has an optional `env`.
  - `repoList(owner)` and `repoView(repo?)` return the new `Repository` type. `searchPrs(query)` returns `PrSearchHit` rows, since `gh search prs` has its own field set. `REPO_FIELDS` and `SEARCH_PR_FIELDS` name their fields. `gh repo list` and `gh search` take no host flag, so the host reaches them as `GH_HOST`.
  - New types: `GhTarget`, `GhOptions`, `AsyncGhOptions`, `ListResult`, `PrRef`, `Repository`, `RepositoryVisibility`, `PrSearchHit`, `RepoListOptions` and `SearchPrsOptions`.

### Patch Changes

- Updated dependencies [4d13bd9]
  - @osdlc/typed-git@0.5.3

## 0.5.0

### Minor Changes

- ac5f0d1: First public release. `@osdlc/typed-gh` is a typed GitHub client over the `gh` command line: it reads `gh` output into a total model, builds `gh` calls as plain data, and offers a synchronous and an awaitable client. It reads no token; sign-in is `gh`'s.
  
  - The typed model: `PullRequest`, `Review`, `Comment`, `CheckRun`, `Actor`, `Label` and `IssueRow`, with their enums. A field a query did not ask for takes its "not known" value. Check results fold onto one verdict.
  - `Gh`, a synchronous client, and `AsyncGh`, an awaitable client with the same methods. Queries return parsed values, or null when `gh` could not answer, and never throw. Mutations throw `CommandFailed`. `raw` and `rawChecked` run any `gh` call.
  - Pull requests: list, view, create, edit, comment, diff, review, update the branch, mark ready or draft, merge on a known head, and read review threads. `prViewSettled` asks again while GitHub computes the merge state.
  - Issues and labels: list and view issues, swap an issue's label, and list, create and edit labels.
  - `api`: a REST GET through `gh api` that never throws; failure is `ok: false`.
  - Setup checks: `installed`, `authenticated`, `authStatus` and `ready`.
  - Every call is also a verb: plain data (argv, a checked flag, optional stdin and a parser) that a caller runs on its own runner.
  - Parsers for repository and pull request URLs.
  - `issueCommentEdit` and `createReview`, with `CreateReviewOptions` and `ReviewComment`, are experimental (see the README's Stability section).
  - ESM with `.d.ts` types, for Node 22 or newer and Bun, on macOS and Linux. Licence `MIT OR Apache-2.0`.
  
  Changes since 0.4.1:
  
  - Breaking: four verbs are renamed. `labelCreate` is `createLabel`, `labelEdit` is `editLabel`, `reviewCreate` is `createReview`, and `version` is `installed`.
  - Breaking: these are no longer exported: `needsMergeStateRetry`, `parseActor`, `parseCheckRun` and `PullRequestJson`. The `asAsync` helper is gone too.
  - Breaking: the `command-seam` re-exports are removed: `runChecked`, `runCheckedAsync`, `spawnRunner` and `spawnRunnerAsync`. Import them from `@osdlc/command-seam`.
  - Changed: `createPr` returns the last URL line of `gh` output. It returns `''`, and does not throw, when `gh` printed no URL.
  - Changed: `issueCommentEdit` throws `RangeError` for a comment id that is not all digits. The async client rejects with it.
  - Fixed: a login that is only `[bot]` now reads as `null`.
  - Fixed: `api` with headers reads the last header block if `gh` prints more than one.

### Patch Changes

- Updated dependencies [ac5f0d1]
  - @osdlc/command-seam@0.8.0
  - @osdlc/typed-git@0.5.2

## History before the first public release

These versions were never published. They are rebuilt from the git history.
The first release on npm is 0.5.0, and its entry is added above this section
when it is released.

### [0.4.1] - 2026-10-16 (unpublished)

#### Added

- `prSetDraft(number, draft)`: mark a pull request ready for review, or convert it back to a draft.
- `issueCommentEdit(commentId, body)`: rewrite one conversation comment.
- `prMerge(number, { method, headSha })`: merge by squash, merge commit or rebase. GitHub refuses
  the merge when the head is no longer `headSha`. The branch is not deleted.
- `prReviewThreads(number)`: a pull request's review threads, each with resolved, outdated and
  last-author fields. It returns null when the threads cannot be read in full, for example when
  there are more than 100.
- Each of the four is a verb, a `Gh` method and an `AsyncGh` method.

### [0.4.0] - 2026-10-14 (unpublished)

#### Added

- `ApiResponse.error`: the runner's own message when `gh` never ran or was stopped, for example a
  failed start or a timeout.

#### Changed

- Breaking: `ApiResponse.stderr` holds the output of `gh` only. Read `error` for a runner failure.
- `AuthStatus.detail` falls back to the runner's error when `gh` printed nothing on stderr.

### [0.3.2] - 2026-10-11 (unpublished)

#### Added

- `prDiff(number)`: a pull request's unified diff as text.
- `Gh.createReview` and `AsyncGh.createReview`, with a matching verb: post a review of kind
  `COMMENT` with inline comments. They return the review's URL.
- `GhVerb.input`: text written to the child's stdin, for a verb whose payload is too large for argv.

#### Changed

- `prComment` returns the new comment's URL, or an empty string when `gh` printed none.

#### Fixed

- `prView` always asks for `number`. A field subset that left it out no longer reads as "no such
  pull request".

### [0.3.1] - 2026-10-10 (unpublished)

#### Added

- `AsyncGh`: an awaitable client with the same methods as `Gh`.
- `api(endpoint, opts)`: a REST GET through `gh api`. It never throws; failure is `ok: false`.
- `prBody`, `editPrBody`, `prComment` and `prUpdateBranch`, as verbs and as client methods.
- The async runner types and helpers are re-exported beside the sync ones.
- `Gh` and `AsyncGh` accept an explicit `runner: undefined`, the same as leaving it out.

### [0.3.0] - 2026-10-06 (unpublished)

#### Added

- `Gh.authStatus()`: login state and what `gh auth status` printed.

#### Changed

- Breaking: the `authStatus` verb returns `AuthStatus { ok, detail }` instead of a boolean. Read
  `.ok` for the old answer.

### [0.2.0] - 2026-10-01 (unpublished)

#### Changed

- Breaking: `openPrFor(branch, limit)` became `openPrFor(branch, { limit, fields })`. Pass the limit
  in the options object.

### [0.1.5] - 2026-09-27 (unpublished)

#### Added

- `id` on `Comment` and `Review`, and `url` on `CheckRun`.

### [0.1.4] - 2026-09-27 (unpublished)

#### Added

- Label and issue support: verbs and `Gh` methods to list, create and edit labels, to list and view
  issues, and `setIssueLabel` to swap an issue's label in one call. The `IssueRow` type.

#### Changed

- `Label` carries `color` and `description`.

### [0.1.3] - 2026-09-12 (unpublished)

#### Added

- `Gh.installed()` and `Gh.authenticated()`, to tell a missing `gh` from a signed-out one.

### [0.1.2] - 2026-09-10 (unpublished)

#### Added

- `prList({ repo })`: list the pull requests of a repository this machine has no checkout of.

### [0.1.1] - 2026-09-10 (unpublished)

#### Added

- `parsePrUrl` and the `PullRequestRef` type: read `{ owner, repo, number }` from a GitHub pull
  request URL.
- `isCrossRepository` on `PullRequest`.

### [0.1.0] - 2026-09-01 (unpublished)

#### Added

- The typed model: `PullRequest`, `Review`, `Comment`, `CheckRun`, `Actor` and `Label`. A field a
  query did not ask for takes its "not known" value.
- `prList`, `prView` and `editPr`, and `prViewSettled`, which asks again while GitHub is still
  computing the merge state.
- Check results folded onto one verdict: `pending`, `success`, `failure` or `neutral`.
  `ACTION_REQUIRED` counts as neutral.
- `normalizeAuthorLogin`, `parseOwnerRepo` and `PR_REF_FIELDS`.
- Pure argv builders and parsers, so a caller can drive them with its own runner.
